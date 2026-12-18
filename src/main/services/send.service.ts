import type { CenterContactRef } from '../../shared/online-crm';
import type { ResumeSendQueueRequest, ResumeSendQueueResult } from '../../shared/send-queue';
import { getCenterSendPort, resolveCenterSendContacts, type CenterSendContact } from './center-send.service';
import * as crypto from "crypto";
const nanoid = () => crypto.randomUUID().slice(0, 12);
import { getDb } from "../db";
import { contacts, type ContactRow } from "../db/schema/contacts";
import { companies } from "../db/schema/companies";
import { interactions } from "../db/schema/interactions";
import { inboxMessages } from "../db/schema/inbox";
import { emailAccounts } from "../db/schema/accounts";
import { eq, sql as dsql, desc, inArray, and, isNotNull } from "drizzle-orm";
import { okResult, failResult, type Result } from "../errors";
import { Log } from "../logger";
import { saveDatabase, getRawDb } from "../db";
import { sendQueue } from "../db/schema/send-queue";
// 选人器「已在任务」灰显用（getPickerStats）：只引 schema，不引 campaign.service（它反向依赖本文件）
import { sendCampaigns, sendCampaignTargets } from "../db/schema/send-campaign";
import { EVENTS } from "../events";
import { nudge as nudgeSuggestions } from "./suggestion-bus";
import { isCircuitOpen, CIRCUIT_TTL_MS } from "./sender-block.service";
import { loadConfig, DEFAULT_SCHEDULE } from "../config";
import { writeBodyForLastInsert } from "./inbox.service";
import { assembleEmail, type Lang, type ClientType, type Stage } from "./sentence-library";
import { reserveSendRateSlots } from "../core/send-rate-storage";
import { hasPersonalizationVariables } from "../../shared/template-variables";

function notifyCampaign(action: 'sent' | 'failed' | 'deferred', contactId: number, centerReference?: CenterContactRef, campaignId?: string): void {
  void import('./campaign.service').then(cm => {
    const notify = action === 'sent' ? cm.onCampaignSendSent : action === 'deferred' ? cm.onCampaignSendDeferred : cm.onCampaignSendFailed;
    if (typeof notify !== 'function') throw new Error(`campaign hook missing: ${action}`);
    notify(contactId, centerReference, campaignId);
  }).catch(error => Log.error('send.campaignHook', error instanceof Error ? error.stack ?? error.message ?? String(error) : String(error)));
}

async function canStartCampaignSmtp(item: SendItem): Promise<Result<void>> {
  if (!item.campaignId) return okResult(undefined);
  try {
    const campaign = await import('./campaign.service');
    return campaign.canSendCampaignItem(item);
  } catch (error) {
    Log.error('send.campaignGate', '发送前任务状态检查失败', error instanceof Error ? error.stack : String(error));
    return failResult('发送前任务状态无法确认，已停止本封发送');
  }
}


// ── 类型 ──

export interface SendItem {
  id: string; companyName: string; companyId: number;
  centerScope?: string;
  campaignId?: string;    // 归属开发任务（队列运行情况挂在任务卡片背后；旧模式入队不带）
  mode?: "live" | "test";
  recipients: Array<{ contactId: number; email: string; name: string; centerReference?: CenterContactRef }>;
  accountId: number;
  subject: string;   // 渲染后的主题（小，提前渲染）
  tplBody: string;   // 正文模板快照（含变量/随机词，发送时组装）
  contactVars: TemplateVars;  // 首联系人渲染变量
  tplName?: string;  // 该组采用的模板名（卡片展示；句库/即时/动态为来源标签）
  country?: string;  // 公司国家（卡片标签；company.country 优先，回落首联系人 country）
  language?: string; // 语言（卡片标签；取首联系人 language，与开发信语言一致）
  status: "pending" | "sending" | "sent" | "failed";
  error?: string; sentAt?: string;
  errorKind?: "smtp_fail" | "blocked"; // failed 子类：smtp_fail=发出被拒·真失败；blocked=熔断/中断·未发送（可重排，不计失败统计）
  seq?: number;  // 原始队列顺序（跨账号排序用）
  cc?: string;   // 抄送地址，逗号分隔。收件人仍走 BCC 互不可见，抄送方在 CC 里对客户可见
  sendMode?: "individual" | "bcc";  // individual=单独一封（收件人走 To，像人工手发）；缺省 bcc（互不可见）
  attachments?: Array<{ filename: string; contentType?: string; content: Buffer }>;
}

export interface InterruptedBatchStatus {
  batchId: string;
  startedAt: string;
  mode: "live" | "test";
  pendingGroups: number;
  pendingRecipients: number;
}

export interface SendTemplate {
  name?: string;  // 模板名（卡片展示用；即时撰写等场景可传来源标签）
  subject: string;  // 含 {{firstName}} {{company}} 变量
  body: string;
  category?: string; // 受众：direct / peer / general
  stage?: string;    // 阶段：initial / followup1 / followup2 / closing / reactivate
  language?: string; // EN / ES / PT
}

export interface TimeBucket {
  key: string; label: string; description: string;
  contacts: { id: number }[]; count: number;
}

export interface SendStatus {
  batchId: string | null; totalItems: number; sentCount: number; failedCount: number;
  isPaused: boolean; isRunning: boolean;
  currentItem: SendItem | null; delaySeconds: number;
  /** 本次等待的结束时刻（ISO）。delaySeconds 是固定总时长，前端离开页面后本地倒计时会丢，
   *  必须用绝对时间戳才能算出真实剩余；无等待时为 null。 */
  delayUntil: string | null;
  /** 等待原因：group=组间暂停（正常倒计时）；window=未到发送时段（前端应显示"未到发送时段"而非倒计时） */
  delayReason: "group" | "window" | "rate" | null;
  /** 暂停原因：user=用户手动暂停；sender_block=服务商反垃圾/限流拦截退信触发（队列页据此出横幅而非"等待恢复"） */
  pausedReason?: "user" | "sender_block" | null;
  campaigns: CampaignSendStatus[];
  accountStats: Array<{
    accountId: number; email: string; sent: number; failed: number; total: number;
    remaining?: { hourly: number; daily: number };
    isCircuitOpen: boolean;
  }>;
}

export interface CampaignSendStatus {
  campaignId: string;
  totalItems: number;
  sentCount: number;
  failedCount: number;
  isRunning: boolean;
  isPaused: boolean;
  currentCompany: string | null;
  delaySeconds: number;
  delayUntil: string | null;
  delayReason: "group" | "window" | "rate" | null;
}

const BUCKET_DEFS = [
  { key: "never", label: "从未发送", desc: "新联系人，无发送记录" },
  { key: "reached", label: "已触达", desc: "已发送，等待回复" },
  { key: "replied", label: "已收到", desc: "已收到对方来信，可跟进" },
  { key: "autoreply", label: "自动回复", desc: "收到 OOO，暂缓发送" },
  { key: "bounced", label: "退信", desc: "邮箱无效或退回" },
] as const;

// ── 引擎状态 ──

let state: SendStatus = {
  batchId: null, totalItems: 0, sentCount: 0, failedCount: 0,
  isPaused: false, isRunning: false, currentItem: null, delaySeconds: 0, delayUntil: null, delayReason: null,
  pausedReason: null, campaigns: [], accountStats: [],
};

const campaignRuntime = new Map<string, CampaignSendStatus>();

function syncCampaignRuntime(): void {
  state.campaigns = [...campaignRuntime.values()].map(item => ({ ...item }));
}

function campaignRuntimeFor(campaignId: string): CampaignSendStatus {
  const current = campaignRuntime.get(campaignId);
  if (current) return current;
  const created: CampaignSendStatus = {
    campaignId, totalItems: 0, sentCount: 0, failedCount: 0, isRunning: false, isPaused: false,
    currentCompany: null, delaySeconds: 0, delayUntil: null, delayReason: null,
  };
  campaignRuntime.set(campaignId, created);
  return created;
}

function patchCampaignRuntime(campaignId: string, patch: Partial<CampaignSendStatus>): void {
  campaignRuntime.set(campaignId, { ...campaignRuntimeFor(campaignId), ...patch });
  syncCampaignRuntime();
}

function refreshCampaignRuntime(campaignId: string): void {
  const items = activePlan.filter(item => item.campaignId === campaignId);
  const current = campaignRuntimeFor(campaignId);
  patchCampaignRuntime(campaignId, {
    totalItems: items.length,
    sentCount: items.filter(item => item.status === "sent").length,
    failedCount: items.filter(item => item.status === "failed").length,
    isRunning: state.isRunning && items.some(item => item.status === "pending" || item.status === "sending"),
    isPaused: state.isPaused,
    currentCompany: current.currentCompany,
  });
}

/** 可参与发信的账号：启用 + 熔断不在生效期（24h 自动过期）。
 *  旧口径只看 is_active=1 —— 熔断过的账号下一批照样被排进轮换，等于白熔断（规范 §5）。 */
function selectableAccounts(): Array<{ id: number; email: string }> {
  const rows = getDb().select({
    id: emailAccounts.id, email: emailAccounts.email,
    circuitOpenAt: emailAccounts.circuitOpenAt, circuitResetAfter: emailAccounts.circuitResetAfter,
  }).from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  return rows.filter(r => !isCircuitOpen(r));
}

/** 启用账号总数（用来区分「没配账号」与「账号全在熔断中」两种失败） */
function activeAccountCount(): number {
  return getDb().select({ id: emailAccounts.id }).from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all().length;
}

/** 熔断态变化对外播报（账号卡/队列页据此刷新；sender-block 服务触发时借用） */
export function pushCircuitChanged(payload: Record<string, unknown>): void {
  push(EVENTS.CIRCUIT_CHANGED, payload);
}

// ── 重启水合 ──

let stateHydrated = false;
function currentQueueMode(): "live" | "test" { return loadConfig().test.dryRun ? "test" : "live"; }

/** Startup repair: pending groups for deleted campaigns must never enter SMTP. Sent history stays intact. */
export function reconcileDeletedCampaignQueues(): number {
  try {
    const orphans = getDb().select({ id: sendQueue.id, batchId: sendQueue.batchId }).from(sendQueue)
      .where(and(
        inArray(sendQueue.status, ["pending", "sending"]),
        isNotNull(sendQueue.campaignId),
        dsql`${sendQueue.campaignId} NOT IN (SELECT id FROM send_campaigns)`,
      )).all();
    if (!orphans.length) return 0;
    getDb().update(sendQueue).set({ status: "failed", errorKind: "blocked", error: "所属发送任务已删除，未发送" })
      .where(inArray(sendQueue.id, orphans.map(row => row.id))).run();
    const clearedBatches = new Set<string>();
    for (const batchId of new Set(orphans.map(row => row.batchId))) {
      const pending = getDb().select({ id: sendQueue.id }).from(sendQueue)
        .where(and(eq(sendQueue.batchId, batchId), inArray(sendQueue.status, ["pending", "sending"]))).all().length;
      if (pending === 0) clearedBatches.add(batchId);
    }
    if (clearedBatches.size) {
      const config = loadConfig();
      const runningBatch = config.runningBatch && clearedBatches.has(config.runningBatch.batchId) ? null : config.runningBatch;
      const interruptedBatch = config.interruptedBatch && clearedBatches.has(config.interruptedBatch.batchId) ? null : config.interruptedBatch;
      if (runningBatch !== config.runningBatch || interruptedBatch !== config.interruptedBatch) {
        saveConfigFn({ ...config, runningBatch, interruptedBatch });
      }
    }
    Log.warn("send.reconcile", `清理已删除任务的遗留队列 ${orphans.length} 组`);
    return orphans.length;
  } catch (error) {
    // Tests and early startup can run before campaign tables exist; retry on the next hydrate.
    Log.warn("send.reconcile", `检查遗留队列失败: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/** 重启后从 send_queue 水合批次状态（一次性）。
 *  队列项本身有 getQueueItems 的 DB 兜底，但 进度/批次号/已发/失败 是纯内存 ——
 *  不水合的话重启后头部显示 0/0、无批次号，用户看到的就是「发送状态缓存掉了」，
 *  只能重新入队；而重新入队会整表清掉旧批次，数据才真的没了。 */
function hydrateStateFromDb(): void {
  if (stateHydrated || state.isRunning) return;
  stateHydrated = true;
  try {
    reconcileDeletedCampaignQueues();
    const rows = getDb().select({ status: sendQueue.status, batchId: sendQueue.batchId })
      .from(sendQueue).where(eq(sendQueue.mode, currentQueueMode())).orderBy(dsql`${sendQueue.createdAt} ASC`).all();
    if (!rows.length) return;
    let sent = 0, failed = 0;
    for (const r of rows) {
      if (r.status === "sent") sent++;
      else if (r.status === "failed") failed++;
    }
    const last = rows[rows.length - 1]!;
    state = { ...state, batchId: last.batchId, totalItems: rows.length, sentCount: sent, failedCount: failed, campaigns: [] };
    Log.info("send.hydrate", `重启水合批次 ${last.batchId.slice(0, 8)}：${sent} 已发 / ${failed} 失败 / ${rows.length - sent - failed} 待发`);
  } catch (err) {
    Log.warn("send.hydrate", `批次状态水合失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── 全局发信限额（持久化到 config，24h 计时不可丢失）──

function getQuota() {
  const cfg = loadConfig();
  return cfg.sendQuota || { dailyLimit: 0, firstSendAt: null, sentToday: 0 };
}

function saveQuota(q: { dailyLimit: number; firstSendAt: string | null; sentToday: number }) {
  const cfg = loadConfig();
  saveConfigFn({ ...cfg, sendQuota: q });
}

/** 保存 config 的函数引用（由 transport 注入，避免循环依赖） */
import type { RuntimeConfig } from "../config";
let saveConfigFn: (c: RuntimeConfig) => void = () => {};
export function setSaveConfigFn(fn: (c: RuntimeConfig) => void) { saveConfigFn = fn; }
export function getQuotaStatus(): ReturnType<typeof checkQuota> { return checkQuota(); }

// ── 批次运行中标志（持久化到 config）──
// 批次真实启动时写入、结束/取消时清除。退出/崩溃后残留时，启动阶段只提示用户恢复，
// 绝不自动外发。

function saveRunningBatch(batchId: string | null): void {
  try {
    const cfg = loadConfig();
    saveConfigFn({ ...cfg, runningBatch: batchId ? { batchId, startedAt: new Date().toISOString() } : null });
  } catch { /* 标志写失败退化为现状：重启后队列页手动开始 */ }
}

/** 认领上次中断的批次，清除一次性启动标记。调用方必须取得明确用户确认后才可恢复发送。 */
export function claimInterruptedBatch(): { batchId: string; startedAt: string } | null {
  reconcileDeletedCampaignQueues();
  const flag = loadConfig().runningBatch;
  if (!flag?.batchId) return null;
  try {
    const cfg = loadConfig();
    saveConfigFn({ ...cfg, runningBatch: null, interruptedBatch: flag });
  } catch { /* 下次启动仍会提示，不自动外发 */ }
  Log.info("send.interrupted", `检测到中断批次，等待用户确认恢复: ${flag.batchId.slice(0, 8)}`);
  return flag;
}

export function getInterruptedBatchStatus(): Result<InterruptedBatchStatus | null> {
  reconcileDeletedCampaignQueues();
  const interrupted = loadConfig().interruptedBatch;
  if (!interrupted?.batchId) return okResult(null);
  try {
    const rows = getDb().select({ recipients: sendQueue.recipients, mode: sendQueue.mode }).from(sendQueue)
      .where(and(eq(sendQueue.batchId, interrupted.batchId), eq(sendQueue.status, "pending"))).all();
    const modes = [...new Set(rows.map(row => row.mode === "test" ? "test" : "live"))];
    if (modes.length > 1) return failResult("中断批次混有测试和真实队列，请先核对发送中心");
    if (!rows.length) {
      try {
        const cfg = loadConfig();
        saveConfigFn({ ...cfg, interruptedBatch: null });
      } catch { /* stale flag cleanup is best-effort; next startup still sees no recoverable rows */ }
      Log.info("send.interrupted", `中断批次 ${interrupted.batchId.slice(0, 8)} 没有待恢复项，已清除提示`);
      return okResult(null);
    }
    const pendingRecipients = rows.reduce((total, row) => {
      try {
        const recipients = JSON.parse(row.recipients) as unknown[];
        return total + recipients.length;
      } catch { return total; }
    }, 0);
    return okResult({ ...interrupted, mode: modes[0] ?? currentQueueMode(), pendingGroups: rows.length, pendingRecipients });
  } catch (err) {
    Log.warn("send.interrupted", `读取中断批次失败: ${err instanceof Error ? err.message : String(err)}`);
    return failResult("读取中断批次失败");
  }
}

export function resumeInterruptedBatch(): Result<{ batchId: string; queued: number; queuedCount: number; dropped: number }> {
  reconcileDeletedCampaignQueues();
  const interrupted = loadConfig().interruptedBatch;
  if (!interrupted?.batchId) return failResult("没有等待恢复的中断批次");
  const summary = getInterruptedBatchStatus();
  if (!summary.success) return summary;
  if (!summary.data) return failResult("没有等待恢复的中断批次");
  if (summary.data.mode !== currentQueueMode()) {
    return failResult(`这是${summary.data.mode === "test" ? "测试" : "真实"}批次，请先把发送模式切回${summary.data.mode === "test" ? "测试" : "真实"}再恢复`);
  }
  const result = resumeQueue(interrupted.batchId);
  if (!result.success) return result;
  try {
    const cfg = loadConfig();
    saveConfigFn({ ...cfg, interruptedBatch: null });
  } catch (err) {
    Log.warn("send.interrupted", `恢复后清理中断标记失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  return result;
}

/** 检查全局日限额，24h 自动重置 */
function checkQuota(): { ok: boolean; remaining: number; reason?: string } {
  const quota = getQuota();
  if (quota.dailyLimit <= 0) return { ok: true, remaining: -1 }; // 0=不限

  const now = new Date();
  // 首次发送 → 开始计时
  if (!quota.firstSendAt) return { ok: true, remaining: quota.dailyLimit };

  const first = new Date(quota.firstSendAt);
  const elapsed = now.getTime() - first.getTime();
  const H24 = 24 * 3600 * 1000;

  // 超过24h → 重置
  if (elapsed >= H24) {
    const next = { dailyLimit: quota.dailyLimit, firstSendAt: null, sentToday: 0 };
    saveQuota(next);
    return { ok: true, remaining: quota.dailyLimit };
  }

  const remaining = quota.dailyLimit - quota.sentToday;
  if (remaining <= 0) {
    const resetAt = new Date(first.getTime() + H24);
    return { ok: false, remaining: 0, reason: `已达今日限额，${resetAt.toLocaleTimeString("zh-CN")} 重置` };
  }
  return { ok: true, remaining };
}

/** 记录发送（持久化）。按封数（收件人数）计，不是按组 — 一组 BCC 最多 20 封，按组计限额会超发 20 倍 */
function recordQuotaSend(count: number): void {
  const quota = getQuota();
  if (quota.dailyLimit <= 0) return;
  const now = new Date().toISOString();
  const next = {
    dailyLimit: quota.dailyLimit,
    firstSendAt: quota.firstSendAt || now,
    sentToday: (quota.sentToday || 0) + Math.max(1, count),
  };
  saveQuota(next);
}

let pushFn: ((c: string, d: unknown) => void) | null = null;
export function setPushFn(fn: (c: string, d: unknown) => void) { pushFn = fn; }
// 发送进度同时喂建议流热更新（debounce 在总线里，逐收件人推送不会导致逐次重算）
function push(c: string, d: unknown) { try { pushFn?.(c, d); } catch { /* */ } if (c === EVENTS.SEND_PROGRESS) nudgeSuggestions(); }

export interface SendConfirmation { messageId: string | null; accepted?: string[]; rejected?: string[] }
function acceptedRecipients(recipients: SendItem['recipients'], confirmation: SendConfirmation): SendItem['recipients'] {
  if (confirmation.accepted === undefined) return recipients; // Legacy mocks and verified non-SMTP providers confirm the full request.
  const accepted = new Set(confirmation.accepted.map(email => email.trim().toLowerCase()));
  return recipients.filter(recipient => accepted.has(recipient.email.trim().toLowerCase()));
}

function requeueRejectedRecipients(item: SendItem, rejected: SendItem['recipients'], accountId: number): void {
  if (!rejected.length) return;
  try {
    const account = getDb().select({ email: emailAccounts.email }).from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
    const retryId = nanoid();
    getDb().insert(sendQueue).values({
      id: retryId, batchId: state.batchId || "", campaignId: item.campaignId ?? null,
      mode: item.mode ?? currentQueueMode(),
      companyName: item.companyName, companyId: item.companyId,
      recipients: JSON.stringify(rejected), accountId, accountEmail: account?.email || null,
      subject: item.subject, tplBody: item.tplBody,
      contactVars: JSON.stringify({ ...item.contactVars, __centerScope: item.centerScope }),
      tplName: item.tplName || null, country: item.country || null, language: item.language || null,
      cc: item.cc || null, sendMode: item.sendMode || "bcc", status: "pending", createdAt: new Date().toISOString(),
    }).run();
    const retryItem: SendItem = { ...item, id: retryId, recipients: rejected, status: "pending", error: undefined, errorKind: undefined, sentAt: undefined, accountId };
    const bucket = queues.get(accountId) ?? [];
    bucket.push(retryItem);
    queues.set(accountId, bucket);
    state.totalItems += 1;
    const accountStat = state.accountStats.find(stat => stat.accountId === accountId);
    if (accountStat) accountStat.total += 1;
  } catch (error) {
    Log.error('send.partialRequeue', '部分收件人未接受且重新入队失败', error instanceof Error ? error.stack : String(error));
  }
}
let sendBccFn: ((item: SendItem & { body: string }) => Promise<Result<SendConfirmation>>) | null = null;
let sendNetworkAllowed: () => boolean = () => true;
export function setSendNetworkAllowed(reader: () => boolean): void { sendNetworkAllowed = reader; }
export function setSendBccFn(fn: (item: SendItem & { body: string }) => Promise<Result<SendConfirmation>>) { sendBccFn = fn; }

export interface SendTestInput {
  to: string;
  accountId: number;
  subject?: string;
  body?: string;
  contactId?: number;
  centerReference?: CenterContactRef;
}

function renderTestText(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(firstName|lastName|company|email)\}\}/g, (_match, key: string) => values[key] ?? "");
}

/** 测试或 CRM 快速发信：联系人查询和变量渲染属于发送用例，不能留在 IPC 层。 */
export async function sendTestMessage(input: SendTestInput): Promise<Result<SendConfirmation>> {
  if (!input.to.trim()) return failResult("收件人必填");
  if (!Number.isInteger(input.accountId) || input.accountId <= 0) return failResult("发件账号必填");
  if (!sendBccFn) return failResult("发送适配器未配置");
  if ((input.centerReference || input.contactId) && loadConfig().test.dryRun) {
    Log.info("send.dryRun", `CRM 快速发信 → ${input.to}：测试模式，跳过真实发送`);
    return okResult({ messageId: null });
  }

  let firstName = "Test", lastName = "User", name = "Test User", company = "ACME Corp", companyId = 0, contactId = 0;
  let center: CenterSendContact | undefined;
  if (input.centerReference) {
    const resolved = resolveCenterSendContacts([input.centerReference]);
    if (!resolved.success) return failResult(resolved.error);
    center = resolved.data[0]!;
    firstName = center.firstName || ''; lastName = center.lastName || '';
    name = [firstName, lastName].filter(Boolean).join(' ') || center.email;
    contactId = center.id; company = center.companyName; companyId = center.companyId || 0;
  } else if (input.contactId) {
    const contact = getDb().select().from(contacts).where(eq(contacts.id, input.contactId)).get();
    if (contact) {
      firstName = contact.firstName || firstName; lastName = contact.lastName || lastName;
      name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email;
      contactId = contact.id;
      if (contact.companyId) {
        const found = getDb().select().from(companies).where(eq(companies.id, contact.companyId)).get();
        if (found) { company = found.name; companyId = found.id; }
      }
    }
  }
  const values = { firstName, lastName, company, email: input.to };
  const item: SendItem & { body: string } = {
    id: nanoid(), companyName: company, companyId, centerScope: center?.centerScope, recipients: [{ contactId, email: input.to, name, centerReference: center?.centerReference }],
    accountId: input.accountId, subject: renderTestText(input.subject || "Test", values),
    body: renderTestText(input.body || "Test email from Prospector.", values), status: "sending", tplBody: "", contactVars: { email: input.to },
  };
  const port = getCenterSendPort();
  if (center) {
    if (!sendNetworkAllowed()) return failResult('中心暂时不可用，无法发送分配线索邮件。');
    if (!port) return failResult('中心联系人发送尚未就绪');
    const authority = await port.authorize(item);
    if (!authority.success) return failResult(authority.error);
    if (port !== getCenterSendPort() || !sendNetworkAllowed()) return failResult('账号状态已变化，请重新发送');
  }
  const result = await sendBccFn(item);
  if (result.success && center && port) {
    if (!acceptedRecipients(item.recipients, result.data).length) return failResult("收件人未被邮件服务器接受，未记录发送成功");
    try {
      const recorded = await port.record({ ...item, messageId: result.data.messageId, occurredAt: new Date().toISOString(), advanceSendStage: false });
      if (!recorded.success) { Log.error('send.centerReceipt', recorded.error); return failResult('邮件已提交，但记录未保存，请勿重复发送', recorded.error); }
    } catch (err) { Log.error('send.centerReceipt', String(err)); return failResult('邮件已提交，但记录未保存，请勿重复发送', err); }
  }
  return result;
}

// ── 可中断延迟 ──

let delayTimer: ReturnType<typeof setTimeout> | null = null;
let delayResolve: ((ok: boolean) => void) | null = null;
let delayStarted = 0;
let delayRemaining = 0;

/** SMTP 错误分类（P1-2）：瞬态错误可安全重试，其余按永久失败处理。
 *  瞬态 = 网络栈错误码（超时/连接重置/DNS 抖动）或服务端临时拒绝（421/450/451/452、灰名单、过载）。 */
export function classifySmtpError(msg: string): "transient" | "permanent" {
  const s = (msg || "").toLowerCase();
  if (/(etimedout|econnreset|econnrefused|eai_again|esocket|epipe|ehostunreach|enetunreach)/.test(s)) return "transient";
  if (/(temporar|try again|too many|busy|overload|greylist|graylist|unavailable|421|450|451|452)/.test(s)) return "transient";
  return "permanent";
}

function sleep(ms: number): Promise<boolean> {
  return new Promise(resolve => {
    delayRemaining = ms; delayStarted = Date.now();
    delayResolve = resolve;
    delayTimer = setTimeout(() => { delayResolve = null; delayTimer = null; delayRemaining = 0; resolve(true); }, ms);
  });
}

export function pauseDelay() {
  if (!delayTimer) return;
  clearTimeout(delayTimer); delayTimer = null;
  delayRemaining -= (Date.now() - delayStarted);
  if (delayRemaining < 0) delayRemaining = 0;
}

export function resumeDelay() {
  if (!delayResolve || delayRemaining <= 0) return;
  delayStarted = Date.now();
  delayTimer = setTimeout(() => { const r = delayResolve; delayResolve = null; delayTimer = null; delayRemaining = 0; r?.(true); }, delayRemaining);
}

// ── 时间桶计算 ──

export function getTimeBuckets(legacy = false): Result<TimeBucket[]> {
  const port = !legacy ? getCenterSendPort() : null;
  if (port) {
    const rows = port.contacts(); if (!rows.success) return failResult(rows.error);
    const stats = port.stats(); if (!stats.success) return failResult(stats.error);
    const never = new Set(stats.data.neverIds);
    return okResult(BUCKET_DEFS.map(b => {
      const selected = rows.data.filter(c => (c.status || (never.has(c.id) ? 'never' : 'reached')) === b.key);
      return { key: b.key, label: b.label, description: b.desc, contacts: selected.map(c => ({ id: c.id })), count: selected.length };
    }));
  }
  const db = getDb();
  const allContacts = db.select().from(contacts).all();

  // 有发送记录的人（判断"从未发送"用）
  const sentSet = new Set(
    db.select({ contactId: interactions.contactId })
      .from(interactions).where(eq(interactions.type, "sent"))
      .groupBy(interactions.contactId).all()
      .map(r => r.contactId)
  );

  const buckets = new Map<string, ContactRow[]>();
  BUCKET_DEFS.forEach(b => buckets.set(b.key, []));

  for (const c of allContacts) {
    const st = c.status || "";
    if (st === "bounced") { buckets.get("bounced")!.push(c); continue; }
    if (st === "autoreply") { buckets.get("autoreply")!.push(c); continue; }
    if (st === "replied") { buckets.get("replied")!.push(c); continue; }
    if (st === "reached") { buckets.get("reached")!.push(c); continue; }
    // 无 status → 从未发送
    if (!sentSet.has(c.id)) { buckets.get("never")!.push(c); continue; }
    // 其他情况（极少）→ 兜底到已触达
    buckets.get("reached")!.push(c);
  }

  return okResult(BUCKET_DEFS.map(b => ({
    key: b.key, label: b.label, description: b.desc,
    contacts: (buckets.get(b.key) || []).map(c => ({ id: c.id })), count: (buckets.get(b.key) || []).length,
  })));
}

// ── 阶段桶（按 contacts.stage 分组）──

const STAGE_BUCKET_DEFS = [
  // label 与 renderer 的 STAGE_META 保持一致（Cold/F1…），解释放 desc
  { key: "cold", label: "Cold", desc: "从未发送过邮件" },
  { key: "f1", label: "F1", desc: "已发第1封开发信" },
  { key: "f2", label: "F2", desc: "已发第2封跟进" },
  { key: "f3", label: "F3", desc: "已发第3封跟进" },
  { key: "f4", label: "F4", desc: "已发4封及以上" },
];

export function getStageBuckets(legacy = false): Result<TimeBucket[]> {
  const port = !legacy ? getCenterSendPort() : null;
  if (port) {
    const rows = port.contacts(); if (!rows.success) return failResult(rows.error);
    return okResult(STAGE_BUCKET_DEFS.map(b => {
      const selected = rows.data.filter(c => c.status !== 'reached' && (c.stage || 'cold') === b.key);
      return { key: b.key, label: b.label, description: b.desc, contacts: selected.map(c => ({ id: c.id })), count: selected.length };
    }));
  }
  const db = getDb();
  const allContacts = db.select().from(contacts).all();
  const buckets = new Map<string, ContactRow[]>();
  STAGE_BUCKET_DEFS.forEach(b => buckets.set(b.key, []));

  for (const c of allContacts) {
    if (c.status === "reached") continue; // 已触达不进发送阶段桶
    const stage = c.stage || "cold";
    if (buckets.has(stage)) buckets.get(stage)!.push(c);
    else buckets.get("cold")!.push(c);
  }

  return okResult(STAGE_BUCKET_DEFS.map(b => ({
    key: b.key, label: b.label, description: b.desc,
    contacts: (buckets.get(b.key) || []).map(c => ({ id: c.id })), count: (buckets.get(b.key) || []).length,
  })));
}

// ── 最后发送时间桶 ──

const SEND_TIME_BUCKET_DEFS = [
  { key: "today", label: "今天", desc: "过去24小时内发送" },
  { key: "1day", label: "1天", desc: "1天前发送" },
  { key: "2days", label: "2天", desc: "2天前发送" },
  { key: "3-5days", label: "3-5天", desc: "3-5天前发送" },
  { key: "6-10days", label: "6-10天", desc: "6-10天前发送" },
  { key: "older", label: "更早", desc: "超过10天前发送" },
];

export function getSendTimeBuckets(legacy = false): Result<TimeBucket[]> {
  const port = !legacy ? getCenterSendPort() : null;
  if (port) {
    const stats = port.stats(); if (!stats.success) return failResult(stats.error);
    return okResult(SEND_TIME_BUCKET_DEFS.map(b => {
      const selected = stats.data.lastSent.filter(c => c.label === b.label);
      return { key: b.key, label: b.label, description: b.desc, contacts: selected.map(c => ({ id: c.id })), count: selected.length };
    }));
  }
  const db = getDb();
  const allContacts = db.select().from(contacts).all();
  const now = Date.now();

  // 查每个联系人的最后一次发送时间
  const lastSent = new Map<number, number>();
  const sentRows = db.select({
    contactId: interactions.contactId,
    createdAt: interactions.createdAt,
  }).from(interactions)
    .where(eq(interactions.type, "sent"))
    .orderBy(desc(interactions.createdAt))
    .all();
  for (const r of sentRows) {
    if (!lastSent.has(r.contactId)) {
      lastSent.set(r.contactId, new Date(r.createdAt).getTime());
    }
  }

  const buckets = new Map<string, ContactRow[]>();
  SEND_TIME_BUCKET_DEFS.forEach(b => buckets.set(b.key, []));

  for (const c of allContacts) {
    if (c.status === "reached") continue; // 已触达不进最后发送时间桶
    const ts = lastSent.get(c.id);
    if (!ts) continue; // 无发送记录 → 不显示（按客户状态的已触达已覆盖）
    const days = (now - ts) / 86400000;
    if (days < 1) buckets.get("today")!.push(c);
    else if (days < 2) buckets.get("1day")!.push(c);
    else if (days < 3) buckets.get("2days")!.push(c);
    else if (days <= 5) buckets.get("3-5days")!.push(c);
    else if (days <= 10) buckets.get("6-10days")!.push(c);
    else buckets.get("older")!.push(c);
  }

  return okResult(SEND_TIME_BUCKET_DEFS.map(b => ({
    key: b.key, label: b.label, description: b.desc,
    contacts: (buckets.get(b.key) || []).map(c => ({ id: c.id })), count: (buckets.get(b.key) || []).length,
  })));
}

// ── 选人页轻量统计 ──
// 旧实现在 getTimeBuckets/getSendTimeBuckets 里全表读 contacts 再 JS 分桶，
// 而选人页实际只消费两个小结果：never 集合 + contactId→最近发送档位。
// 这里下推为两条聚合 SQL（8634 行库从 ~100ms 全表扫描降到 ~1ms 索引查询），
// 语义与两个桶函数严格对齐：never = 无 status 且无 sent 交互；
// 最近发送档排除 status='reached'（与 getSendTimeBuckets 的 continue 一致）。

export interface PickerStats {
  /** 从未发送的联系人 id（对齐 getTimeBuckets 的 never 桶） */
  neverIds: number[];
  /** 有发送记录且未触达的联系人：id → 最近发送档位标签（对齐 getSendTimeBuckets） */
  lastSent: Array<{ id: number; label: string }>;
  /** 已归属未完结任务（draft/running/paused 且触点 pending/queued）的联系人：选人器据此灰显「已在任务」 */
  inCampaign: Array<{ id: number; campaignName: string }>;
}

function lastSentBucketLabel(lastAt: string): string {
  const days = (Date.now() - new Date(lastAt).getTime()) / 86_400_000;
  if (days < 1) return "今天";
  if (days < 2) return "1天";
  if (days < 3) return "2天";
  if (days <= 5) return "3-5天";
  if (days <= 10) return "6-10天";
  return "更早";
}

export function getPickerStats(): Result<PickerStats> {
  const port = getCenterSendPort();
  if (port) return port.stats();
  const db = getDb();
  const neverRows = db.select({ id: contacts.id }).from(contacts)
    .where(dsql`(contacts.status IS NULL OR contacts.status = '') AND NOT EXISTS (
      SELECT 1 FROM interactions i WHERE i.contact_id = contacts.id AND i.type = 'sent'
    )`)
    .all();
  const lastRows = db.select({
    id: interactions.contactId,
    lastAt: dsql<string>`MAX(${interactions.createdAt})`,
  }).from(interactions)
    .innerJoin(contacts, dsql`contacts.id = interactions.contact_id`)
    .where(dsql`${interactions.type} = 'sent' AND (contacts.status IS NULL OR contacts.status != 'reached')`)
    .groupBy(interactions.contactId)
    .all();
  // 已在未完结任务里的人（规范 §3）：done/stopped 任务不算——那批人可以再开发；同一人只记一个任务名
  const campaignRows = db.select({
    id: sendCampaignTargets.contactId,
    name: sendCampaigns.name,
  }).from(sendCampaignTargets)
    .innerJoin(sendCampaigns, dsql`${sendCampaigns.id} = ${sendCampaignTargets.campaignId}`)
    .where(dsql`${sendCampaignTargets.status} IN ('pending','queued')
      AND ${sendCampaigns.status} IN ('draft','running','paused')`)
    .all();
  const inCampaignMap = new Map<number, string>();
  for (const r of campaignRows) if (!inCampaignMap.has(r.id)) inCampaignMap.set(r.id, r.name);
  return okResult({
    neverIds: neverRows.map(r => r.id),
    lastSent: lastRows.map(r => ({ id: r.id, label: lastSentBucketLabel(r.lastAt) })),
    inCampaign: [...inCampaignMap].map(([id, campaignName]) => ({ id, campaignName })),
  });
}

// ── 模板渲染（沿用旧 PE: {{firstName}} {{company}}，兼容 {{ contact.firstName }}）──

interface TemplateVars {
  firstName?: string | null;
  lastName?: string | null;
  company?: string;
  email: string;
  title?: string | null;
  phone?: string | null;
}

function renderTemplate(template: string, contact: TemplateVars): string {
  let out = template || "";
  const vars: Record<string, string> = {
    firstName: contact.firstName || "",
    lastName: contact.lastName || "",
    company: contact.company || "",
    email: contact.email,
    title: contact.title || "",
    phone: contact.phone || "",
  };

  for (const [key, val] of Object.entries(vars)) {
    // 函数替换：值里含 $& $' 等 replace 特殊序列时不能被解释（公司名/签名里的价格会被弄脏）
    out = out.replace(new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, "gi"), () => val);
    out = out.replace(new RegExp(`\\{\\{\\s*contact\\.${key}\\s*\\}\\}`, "gi"), () => val);
  }

  // 随机词/短语：{optionA|optionB|optionC} → 每次渲染随机选一个
  out = out.replace(/\{([^{}|]+\|[^{}]+)\}/g, (_match, choices: string) => {
    const opts = choices.split("|");
    return opts[Math.floor(Math.random() * opts.length)]!;
  });

  // 清理未替换的变量
  out = out.replace(/\{\{\s*[a-zA-Z_.]+\s*\}\}/g, "");
  return out;
}

export { renderTemplate };
export type { TemplateVars };

// ── 联系人 stage → 模板 stage 映射 ──
const STAGE_MAP: Record<string, string> = {
  cold: "initial", f1: "followup1", f2: "followup2", f3: "closing", f4: "reactivate",
};

// ── 联系人亲和发信账号（不换人发，用户拍板 v6.0）──
// 智能轮换建立在「对应联系人的历史发信账号」之上：谁发过的客户还由谁发；
// 只有从未发过的新联系人才进轮换池。已触达/已回复客户可入队（界面只做计数提示）。

/** 联系人 → 历史发信账号（interactions 里最近一封 type='sent' 的 account_id）。
 *  一条 GROUP BY 聚合拿全：SQLite 的 MAX() 裸列语义保证 account_id 取自 MAX(created_at) 所在行。 */
export function lastSentAccountMap(contactIds: number[]): Map<number, number> {
  const ids = [...new Set((contactIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  const m = new Map<number, number>();
  if (!ids.length) return m;
  try {
    const rows = getDb().select({
      contactId: interactions.contactId,
      accountId: interactions.accountId,
      lastAt: dsql<string | null>`MAX(${interactions.createdAt})`,
    }).from(interactions)
      .where(and(
        eq(interactions.type, "sent"),
        isNotNull(interactions.accountId),
        inArray(interactions.contactId, ids),
      ))
      .groupBy(interactions.contactId)
      .all();
    for (const r of rows) if (r.accountId != null) m.set(r.contactId, r.accountId);
  } catch (err) {
    Log.warn("send.affinity", `历史发信账号查询失败（按无历史处理）: ${err instanceof Error ? err.message : String(err)}`);
  }
  return m;
}

/** 启用但熔断中的账号 id 集合：亲和账号落在这里 = 临时不可用（24h 自动过期），缓发而非换人。 */
function circuitAccountIds(): Set<number> {
  const rows = getDb().select({
    id: emailAccounts.id,
    circuitOpenAt: emailAccounts.circuitOpenAt,
    circuitResetAfter: emailAccounts.circuitResetAfter,
  }).from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  return new Set(rows.filter(r => isCircuitOpen(r)).map(r => r.id));
}

/** 亲和判定（纯函数，可单测）：组内收件人同享唯一历史账号时保持该账号（不换人发）。
 *  - 历史账号在可选池 → 用它；
 *  - 历史账号启用但熔断中（且未限定账号池）→ 整组缓发（deferred，绝不静默换号）；
 *  - 历史账号已停用/不在任务限定的账号池 → 视为无历史，交由调用方轮换；
 *  - 收件人历史账号不一致或都无历史 → 轮换（BCC 一组只能一个发件人，混历史不硬凑）。 */
export function pickAffinityAccount(
  recipients: Array<{ contactId: number }>,
  affinity: Map<number, number>,
  activeIds: Set<number>,
  circuitIds: Set<number>,
  fixedPool: boolean,
): { accountId?: number; deferred: boolean } {
  const accs = new Set<number>();
  for (const r of recipients) {
    const a = affinity.get(r.contactId);
    if (a != null) accs.add(a);
  }
  if (accs.size !== 1) return { deferred: false };
  const a = [...accs][0]!;
  if (activeIds.has(a)) return { accountId: a, deferred: false };
  if (!fixedPool && circuitIds.has(a)) return { deferred: true };
  return { deferred: false };
}

/** 按亲和账号把同公司联系人分桶（构建 BCC 组前的切分）：历史账号不同的客户不能塞进同一组——
 *  一组 BCC 只有一个发件人，不换人发的唯一保证就是组内历史账号一致；无历史归 0 号桶（轮换）。 */
export function partitionByAffinity<T extends { id: number }>(sorted: T[], affinity: Map<number, number>): Array<{ affinity: number; rows: T[] }> {
  const buckets = new Map<number, T[]>();
  for (const c of sorted) {
    const a = affinity.get(c.id) ?? 0;
    if (!buckets.has(a)) buckets.set(a, []);
    buckets.get(a)!.push(c);
  }
  return [...buckets.entries()].map(([affinity, rows]) => ({ affinity, rows }));
}

/** 入队前过滤无效邮箱联系人：一个坏地址会让整组 BCC 被 SMTP 整批拒收（凑 3 组就熔断）。
 *  返回过滤后的联系人 + 剔除数（调用方记日志）。 */
function filterValidEmails(rows: ContactRow[]): { kept: ContactRow[]; removed: number } {
  const kept = rows.filter(c => isValidEmail(c.email || ""));
  return { kept, removed: rows.length - kept.length };
}

// ── 联系人 clientType → 模板 category 映射 ──
function mapClientType(ct: string): string {
  const v = (ct || "").toLowerCase();
  if (v === "direct") return "direct";
  if (v === "agent" || v === "peer") return "peer";
  return "general";
}

// ── 模板匹配：类型 → 阶段 → 通用 → 随机 ──
function pickTemplate(tpls: SendTemplate[], contact: ContactRow): SendTemplate {
  if (tpls.length === 1) return tpls[0]!;

  // 给每个模板打分：category 匹配 +2，stage 匹配 +1
  const targetCat = mapClientType(contact.clientType || "");
  const targetStage = STAGE_MAP[contact.stage || ""] || "initial";

  const scored = tpls.map(t => {
    let score = 0;
    const tCat = (t.category || "").toLowerCase();
    const tStage = (t.stage || "").toLowerCase();

    if (tCat === targetCat) score += 2;
    else if (tCat === "general" || !t.category) score += 0; // 兜底

    if (tStage === targetStage) score += 1;

    return { t, score };
  });

  // 取最高分
  scored.sort((a, b) => b.score - a.score);
  const bestScore = scored[0]!.score;
  const candidates = scored.filter(s => s.score === bestScore).map(s => s.t);

  return candidates[Math.floor(Math.random() * candidates.length)]!;
}

// ── 构建队列（按公司合并 BCC + 渲染模板，每组随机选模板）──

/** 解析本次发信的联系人 id 集合：contactIds 直选优先（新选人表格路径），否则按分桶 key 展开（兼容旧路径） */
function isCenterItem(item: Pick<SendItem, 'recipients' | 'centerScope'>): boolean {
  return Boolean(item.centerScope || item.recipients.some(r => r.centerReference));
}
function persistedScope(value: string | null): string | undefined {
  try { const data = JSON.parse(value || '{}'); return typeof data.__centerScope === 'string' ? data.__centerScope : undefined; }
  catch { return undefined; /* Legacy invalid template variables carry no scope. */ }
}
function resolveSelectedIds(bucketKeys: string[], contactIds?: number[]): Set<number> {
  if (contactIds && contactIds.length > 0) return new Set(contactIds);
  const ids = new Set<number>();
  for (const br of [getTimeBuckets(true), getStageBuckets(true), getSendTimeBuckets(true)]) {
    if (!br.success) continue;
    for (const b of br.data) {
      if (bucketKeys.includes(b.key)) for (const c of b.contacts) ids.add(c.id);
    }
  }
  return ids;
}

export function buildQueue(bucketKeys: string[], templates?: SendTemplate[], contactIds?: number[], centerRefs?: CenterContactRef[]): Result<SendItem[]> {
  // 三个维度（状态/阶段/发送时间）收集选中联系人 id —— 桶查询只返回 id，避免传输完整联系人；contactIds 直选时跳过桶展开
  const centerRows = centerRefs !== undefined ? resolveCenterSendContacts(centerRefs) : undefined;
  if (centerRows && !centerRows.success) return failResult(centerRows.error);
  const selectedIds = centerRows?.success ? new Set(centerRows.data.map(c => c.id)) : resolveSelectedIds(bucketKeys, contactIds);
  if (selectedIds.size === 0) return failResult("没有选中的联系人");

  // 用 id 一次查完整联系人（供模板渲染）。已触达/已回复照常入队（界面计数提示，不在此拦截）
  const selectedRows = centerRows?.success ? centerRows.data : getDb().select().from(contacts).where(inArray(contacts.id, [...selectedIds])).all();
  const affinity = centerRows ? getCenterSendPort()!.lastAccounts([...selectedIds]) : lastSentAccountMap([...selectedIds]);
  const { kept: validRows, removed: badEmails } = filterValidEmails(selectedRows);
  if (badEmails > 0) Log.warn("send.filter", `buildQueue 剔除 ${badEmails} 个无效邮箱联系人`);
  const valid = new Map(validRows.map(c => [c.id, c]));

  const companyGroups = new Map<string, ContactRow[]>();
  for (const c of valid.values()) {
    const k = `c_${c.companyId || 0}_${(c as Partial<CenterSendContact>).centerScope || "legacy"}`;
    if (!companyGroups.has(k)) companyGroups.set(k, []);
    companyGroups.get(k)!.push(c);
  }

  // 查公司名（用于 {{company}} 变量）+ 公司国家（卡片标签）
  const companyMap = new Map<number, string>();
  const companyCountryMap = new Map<number, string>();
  if (valid.size > 0) {
    const companyRows = centerRows?.success ? centerRows.data.map(c => ({ id: c.companyId || 0, name: c.companyName, country: c.country })) : getDb().select().from(companies).all();
    for (const comp of companyRows) {
      companyMap.set(comp.id, comp.name);
      if (comp.country) companyCountryMap.set(comp.id, comp.country);
    }
  }

  const userTpls = (templates?.filter(t => t?.subject && t?.body) || []);
  if (userTpls.length === 0) return failResult("请先选择至少一个邮件模板");

  // 预分配账号（供预览展示）：亲和组=历史发信账号（须在可用池内），新客户组=轮换；
  // 正式发送时 startQueue 同一套判据复核（熔断亲和组届时缓发）
  const activeIds = selectableAccounts().map(a => a.id);
  const activeSet = new Set(activeIds);

  const groupSize = Math.max(1, loadConfig().schedule?.groupSize || 20);
  const items: SendItem[] = [];

  // 公司按人数降序（多的先发）、同人数按公司名 A-Z；公司内联系人按姓名 A-Z
  const sortedCompanies = [...companyGroups.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const nameA = companyMap.get(a[1][0]?.companyId || 0) || "";
    const nameB = companyMap.get(b[1][0]?.companyId || 0) || "";
    return nameA.localeCompare(nameB);
  });

  for (const [, group] of sortedCompanies) {
    const sorted = [...group].sort((a, b) => {
      const nameA = [a.firstName, a.lastName].filter(Boolean).join(" ").toLowerCase();
      const nameB = [b.firstName, b.lastName].filter(Boolean).join(" ").toLowerCase();
      return nameA.localeCompare(nameB);
    });

    // 亲和分桶（不换人发）：历史账号不同的联系人各自成组；同一亲和桶内再按 groupSize 拆组
    for (const bucket of partitionByAffinity(sorted, affinity)) {
      const first = bucket.rows[0]!;
      const companyName = first.companyId ? (companyMap.get(first.companyId) || "") : "";
      const t = pickTemplate(userTpls, first);
      const contactVars: TemplateVars = {
        firstName: first.firstName, lastName: first.lastName,
        company: companyName, email: first.email,
        title: first.title, phone: first.phone,
      };
      const subj = renderTemplate(t.subject, contactVars);

      // 同亲和桶超 groupSize 拆多组（BCC 每组上限 N 人）
      for (let s = 0; s < bucket.rows.length; s += groupSize) {
        const chunk = bucket.rows.slice(s, s + groupSize);
        const aid = bucket.affinity > 0 && activeSet.has(bucket.affinity)
          ? bucket.affinity
          : (activeIds.length > 0 ? rotateAccountId(items.length, activeIds) : 0); // 新客户逐组轮换；亲和账号不可用同走轮换（startQueue 复核）

        items.push({
          id: nanoid(), companyName: companyName || `#${first.companyId || "N/A"}`,
          companyId: first.companyId || 0, centerScope: (first as Partial<CenterSendContact>).centerScope,
          recipients: chunk.map(c => ({ contactId: c.id, centerReference: (c as Partial<CenterSendContact>).centerReference, email: c.email, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email })),
          subject: subj, tplBody: t.body, contactVars, tplName: t.name,
          country: companyCountryMap.get(first.companyId || 0) || first.country || undefined,
          language: first.language || undefined,
          accountId: aid, status: "pending",
        });
      }
    }
  }
  return okResult(items);
}

/** 联系人语言 → 邮件语言（只认 EN/ES/PT，其余一律 EN）。导出给运价更新等需要按语言分组的链路复用。 */
export function normalizeLang(l: string | null | undefined): Lang {
  const v = (l || "EN").toUpperCase();
  return v === "ES" || v === "PT" ? v : "EN";
}

const VALID_STAGES: Stage[] = ["initial", "followup1", "followup2", "closing", "reactivate"];

/** 句库预览：按语言/客户类型/阶段组装一封（{{company}} 用占位词替换展示） */
export function previewSentence(lang: string, clientType: string, stage: string): Result<{ subject: string; body: string }> {
  const s: Stage = (VALID_STAGES as string[]).includes(stage) ? (stage as Stage) : "initial";
  const l = normalizeLang(lang);
  const ct = mapClientType(clientType) as ClientType;
  const r = assembleEmail({
    lang: l,
    clientType: ct,
    stage: s,
    includeCompany: true,
    subjectOverride: loadConfig().sentenceSubjects?.[`${ct}.${l}`] || undefined,
  });
  r.body = r.body.replace(/\{\{\s*company\s*\}\}/gi, "your company");
  return okResult(r);
}

/** 自适应模式：无模板时用组件句库组装（按公司 BCC 分组，每组随机组装） */
export function buildAdaptiveQueue(bucketKeys: string[], contactIds?: number[], centerRefs?: CenterContactRef[]): Result<SendItem[]> {
  const centerRows = centerRefs !== undefined ? resolveCenterSendContacts(centerRefs) : undefined;
  if (centerRows && !centerRows.success) return failResult(centerRows.error);
  const selectedIds = centerRows?.success ? new Set(centerRows.data.map(c => c.id)) : resolveSelectedIds(bucketKeys, contactIds);
  if (selectedIds.size === 0) return failResult("没有选中的联系人");

  // 已触达/已回复照常入队（资格闸已解除，界面只做计数提示）
  const selectedRows = centerRows?.success ? centerRows.data : getDb().select().from(contacts).where(inArray(contacts.id, [...selectedIds])).all();
  const affinity = centerRows ? getCenterSendPort()!.lastAccounts([...selectedIds]) : lastSentAccountMap([...selectedIds]);
  const { kept: validRows, removed: badEmails } = filterValidEmails(selectedRows);
  if (badEmails > 0) Log.warn("send.filter", `buildAdaptiveQueue 剔除 ${badEmails} 个无效邮箱联系人`);

  const companyGroups = new Map<string, ContactRow[]>();
  for (const c of validRows) {
    const k = `c_${c.companyId || 0}_${(c as Partial<CenterSendContact>).centerScope || "legacy"}`;
    if (!companyGroups.has(k)) companyGroups.set(k, []);
    companyGroups.get(k)!.push(c);
  }

  const companyMap = new Map<number, string>();
  const companyCountryMap = new Map<number, string>();
  for (const comp of (centerRows?.success ? centerRows.data.map(c => ({ id: c.companyId || 0, name: c.companyName, country: c.country })) : getDb().select().from(companies).all())) {
    companyMap.set(comp.id, comp.name);
    if (comp.country) companyCountryMap.set(comp.id, comp.country);
  }

  const activeIds = selectableAccounts().map(a => a.id);
  const activeSet = new Set(activeIds);
  const groupSize = Math.max(1, loadConfig().schedule?.groupSize || 20);
  const items: SendItem[] = [];

  // 公司按人数降序、同人数按公司名 A-Z；公司内联系人按姓名 A-Z
  const sortedCompanies = [...companyGroups.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const nameA = companyMap.get(a[1][0]?.companyId || 0) || "";
    const nameB = companyMap.get(b[1][0]?.companyId || 0) || "";
    return nameA.localeCompare(nameB);
  });

  for (const [, group] of sortedCompanies) {
    const sorted = [...group].sort((a, b) => {
      const nameA = [a.firstName, a.lastName].filter(Boolean).join(" ").toLowerCase();
      const nameB = [b.firstName, b.lastName].filter(Boolean).join(" ").toLowerCase();
      return nameA.localeCompare(nameB);
    });

    // 亲和分桶（不换人发）：历史账号不同的联系人各自成组，桶内按语言/类型/阶段组装
    for (const bucket of partitionByAffinity(sorted, affinity)) {
      const first = bucket.rows[0]!;
      const companyName = first.companyId ? (companyMap.get(first.companyId) || "") : "";
      const l = normalizeLang(first.language);
      const ct = mapClientType(first.clientType || "") as ClientType;
      const assembled = assembleEmail({
        lang: l,
        clientType: ct,
        stage: (STAGE_MAP[first.stage || ""] || "initial") as Stage,
        includeCompany: !!companyName,
        subjectOverride: loadConfig().sentenceSubjects?.[`${ct}.${l}`] || undefined,
      });

      for (let s = 0; s < bucket.rows.length; s += groupSize) {
        const chunk = bucket.rows.slice(s, s + groupSize);
        items.push({
          id: nanoid(), companyName: companyName || `#${first.companyId || "N/A"}`,
          companyId: first.companyId || 0, centerScope: (first as Partial<CenterSendContact>).centerScope,
          recipients: chunk.map(c => ({ contactId: c.id, centerReference: (c as Partial<CenterSendContact>).centerReference, email: c.email, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email })),
          subject: assembled.subject, tplBody: assembled.body,
          contactVars: { firstName: first.firstName, lastName: first.lastName, company: companyName, email: first.email, title: first.title, phone: first.phone },
          tplName: `预设句库·${l}·${ct}`,
          country: companyCountryMap.get(first.companyId || 0) || first.country || undefined,
          language: l,
          accountId: bucket.affinity > 0 && activeSet.has(bucket.affinity)
            ? bucket.affinity
            : (activeIds.length > 0 ? rotateAccountId(items.length, activeIds) : 0),
          status: "pending",
        });
      }
    }
  }
  return okResult(items);
}

// ── 多账号并行发送 ──

/** 按剩余额度（封=收件人数）裁剪队列：整组保留或整组丢弃，不拆 BCC 组。
 *  budget=-1 表示不限。返回保留的组、保留的收件人数、丢弃组数。纯函数，可单测。 */
export function trimByBudget<T extends { recipients: Array<{ email: string }> }>(
  items: T[],
  budget: number,
): { kept: T[]; keptCount: number; dropped: number } {
  if (budget < 0) return { kept: items, keptCount: items.reduce((s, it) => s + it.recipients.length, 0), dropped: 0 };
  const kept: T[] = [];
  let used = 0;
  for (const it of items) {
    const n = it.recipients.length;
    if (used + n > budget) break; // 按顺序整组保留；超预算的组（含后续）整组丢弃
    kept.push(it);
    used += n;
  }
  return { kept, keptCount: used, dropped: items.length - kept.length };
}

/** 收件人邮箱格式校验（与 send.ipc CC 校验同一条规则）：一个坏地址会让整组被 SMTP 拒收 */
export function isValidEmail(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

/** 新客户账号轮换：第 i 组取 accountIds[i % n] — 只作用于「无历史发信账号」的新联系人组，
 *  历史客户走亲和（pickAffinityAccount），不换人发。纯函数，可单测。 */
export function rotateAccountId(index: number, accountIds: number[]): number {
  return accountIds[((index % accountIds.length) + accountIds.length) % accountIds.length]!;
}

/** 按公司交错打乱队列（保持账号轮换不变的前提下避免同公司连发）：
 *  将组按 companyId 分桶，每轮从「非上一家公司」中选**剩余组数最多**的一家出一组
 *  （平局随机打破）—— 贪心最大剩余优先可证明：只要某公司组数 ≤ 其余公司总和+1，
 *  同公司两组必不相邻；超过时连发不可避免（数学下界），但间隔仍被最大化摊开。
 *  随机性体现在平局打破与各组入桶顺序，原队列的公司排序被打散。纯函数，可单测。 */
export function interleaveCompanies<T extends { companyId: number }>(items: T[]): T[] {
  if (items.length <= 2) return [...items];
  const buckets = new Map<number, T[]>();
  for (const it of items) {
    const k = it.companyId || 0;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k)!.push(it);
  }
  const out: T[] = [];
  let lastKey: number | null = null;
  while (out.length < items.length) {
    // 候选 = 还有剩余且非上一家的公司；全空（只剩上一家）才允许连发
    let cands = [...buckets.entries()].filter(([k, v]) => v.length > 0 && k !== lastKey);
    if (cands.length === 0) cands = [...buckets.entries()].filter(([, v]) => v.length > 0);
    if (cands.length === 0) break;
    // 剩余最多者优先；平局随机
    const maxN = Math.max(...cands.map(([, v]) => v.length));
    const top = cands.filter(([, v]) => v.length === maxN);
    const pick = top[Math.floor(Math.random() * top.length)]!;
    out.push(pick[1].pop()!);
    lastKey = pick[0];
  }
  return out;
}

/** 发送阶段推进：真实发送成功后 cold→f1→f2→f3→f4（f4 封顶不再进）。
 *  空值/未知值视为 cold，推进到 f1。纯函数，可单测。 */
export function nextStage(stage: string | null | undefined): string {
  const ORDER = ["cold", "f1", "f2", "f3", "f4"];
  const i = ORDER.indexOf((stage || "cold").toLowerCase());
  const cur = i < 0 ? 0 : i; // 未知值视为 cold
  return ORDER[Math.min(cur + 1, ORDER.length - 1)]!;
}

let queues: Map<number, SendItem[]> = new Map();
let abortFlag = false; // 串行模型：单一批次中断标志（旧 per-account abortFlags map 已废弃）

// ── 并发协调（多流引擎，见 docs 引擎改造）────────────────────────────
// 单线程 async 交错：Map 读写天然原子，无真并发竞态；要协调的是「跨流共享约束」：
// ① 账号并发上限：同一时刻一个账号最多被 MAX_ACTIVE_TASKS_PER_ACCOUNT 条任务流排发。
//    （粒度取「组」而非「任务」：一个任务流连续发 N 组也只算 1 个在发单元更宽松；
//     组粒度更严更安全，且与「第 11 个任务的这一组顺延/等号」语义一致。）
// ② 运行中追加（append）：多任务同批次并行 —— campaign 扫描器在引擎忙时不再整批拒绝，
//    而是把新任务的组合进当前批次，分桶后各自一条流并行跑。
const MAX_ACTIVE_TASKS_PER_ACCOUNT = 10;
const accountLoad = new Map<number, number>();          // accountId → 当前排发中的组数
const pendingAppends: SendItem[] = [];                  // 运行中追加的组（下轮合并进 plan）

/** 账号并发闸：任务驱动的组先等号（该账号排发已满不硬塞）；非任务驱动（手动直发）不参与上限。 */
async function acquireAccount(accountId: number, campaignId?: string): Promise<void> {
  if (!campaignId) return;
  while (state.isRunning && !abortFlag) {
    const cur = accountLoad.get(accountId) ?? 0;
    if (cur < MAX_ACTIVE_TASKS_PER_ACCOUNT) {
      accountLoad.set(accountId, cur + 1);
      return;
    }
    await sleep(500); // 等号：该账号排发单元已满
  }
}
function releaseAccount(accountId: number): void {
  const cur = (accountLoad.get(accountId) ?? 1) - 1;
  if (cur <= 0) accountLoad.delete(accountId);
  else accountLoad.set(accountId, cur);
}
/** 运行中追加：把新任务组并入当前批次（不清旧队、复用 batchId），下轮合并进 plan。 */
function appendToBatch(items: SendItem[]): void {
  for (const it of items) pendingAppends.push(it);
}

/** 公共发送入口：配额守卫 → 账号分配 → 限额裁剪 → 持久化 → 启动发送循环。
 *  autoStart=false 时只入队落库、不发一封（对齐旧 PE 两步式：加入队列 → 队列页手动开始）。
 *  opts.accountIds：限定轮换池只在这批账号内（发信任务的「指定账号」策略）——只缩小，不越过熔断闸。
 *  账号分配（不换人发，用户拍板 v6.0）：历史发信账号可用的组沿用原账号；熔断中的组缓发
 *  （不入本批、deferredContactIds 回传调用方顺延）；只有无历史的新组才进轮换池。
 *  返回 { batchId, queued(组), queuedCount(封), dropped(组), deferredContactIds(缓发联系人) }。 */
export async function startQueue(items: SendItem[], autoStart = true, opts?: { accountIds?: number[]; append?: boolean }): Promise<Result<{ batchId: string; queued: number; queuedCount: number; dropped: number; droppedContactIds: number[]; deferredContactIds: number[] }>> {
  if (!sendNetworkAllowed() && items.some(isCenterItem)) return failResult('中心暂时不可用，无法创建分配线索发送队列。');
  if (state.isRunning && !opts?.append) return failResult("已有发送任务运行中");
  if (items.length === 0) return failResult("没有待发送项");
  const queueMode: "live" | "test" = loadConfig().test.dryRun ? "test" : "live";
  items = items.map(item => ({ ...item, mode: item.mode ?? queueMode }));

  const accounts = opts?.accountIds?.length
    ? selectableAccounts().filter(a => opts.accountIds!.includes(a.id))
    : selectableAccounts();
  if (accounts.length === 0) {
    if (opts?.accountIds?.length) return failResult("任务指定的发信账号当前都不可用（未启用或熔断中）——暂停任务或到设置页处理账号");
    return failResult(activeAccountCount() > 0
      ? "所有启用账号都在发信熔断中（服务商反垃圾/限流拦截或连续失败）——到设置页账号卡点「解除熔断」，或等 24 小时自动过期"
      : "没有可用的发件账号");
  }

  // ① 配额守卫放最前 — 失败时什么都不动（后置会把 state 污染成永远 isRunning 的幽灵批次）
  const qCheck = checkQuota();
  if (!qCheck.ok) return failResult(qCheck.reason || "已达全局发信限额");

  // ── 运行中追加（多任务同批次并行）：引擎忙时不再整批拒绝，新任务组合进当前批次 ──
  // 亲和分配/轮换照常（不换人发纪律不变）；DB 追加行（不清旧队）；主调度每轮合并 pendingAppends 并开新流。
  if (state.isRunning && opts?.append) {
    const affinity = lastSentAccountMap(items.filter(it => !isCenterItem(it)).flatMap(it => it.recipients.map(r => r.contactId)));
    const activeIds = new Set(accounts.map(a => a.id));
    const circuitIds = circuitAccountIds();
    const fixedPool = (opts?.accountIds?.length ?? 0) > 0;
    const runItems: SendItem[] = [];
    for (const it of items) {
      const p = pickAffinityAccount(it.recipients, isCenterItem(it) ? (getCenterSendPort()?.lastAccounts(it.recipients.map(r => r.contactId)) ?? new Map()) : affinity, activeIds, circuitIds, fixedPool);
      if (p.deferred) continue; // 亲和缓发：不追加（任务侧触点回退会处理）
      runItems.push(p.accountId ? { ...it, accountId: p.accountId } : { ...it, accountId: 0 });
    }
    if (runItems.length === 0) return okResult({ batchId: state.batchId ?? "", queued: 0, queuedCount: 0, dropped: 0, droppedContactIds: [], deferredContactIds: [] });
    const rotIds = [...activeIds];
    const ordered: Array<SendItem & { seq: number }> = [];
    let rot = 0;
    for (const it of interleaveCompanies(runItems)) {
      const aid = it.accountId > 0 ? it.accountId : (rotIds.length > 0 ? rotateAccountId(rot++, rotIds) : 0);
      ordered.push({ ...it, accountId: aid, seq: 0 }); // seq 由主调度合并时重排
    }
    for (const it of ordered) {
      if (!queues.has(it.accountId)) queues.set(it.accountId, []);
      queues.get(it.accountId)!.push(it);
      pendingAppends.push(it);
    }
    try {
      const now = new Date().toISOString();
      const rows: any[] = [];
      const campaignIds = [...new Set(ordered.map(it => it.campaignId).filter((id): id is string => !!id))];
      const campaignModes = new Map(campaignIds.length
        ? getDb().select({ id: sendCampaigns.id, mode: sendCampaigns.mode }).from(sendCampaigns).where(inArray(sendCampaigns.id, campaignIds)).all().map(row => [row.id, row.mode])
        : []);
      for (const it of ordered) {
        const acctEmail = accounts.find(a => a.id === it.accountId)?.email || "";
        rows.push({
          id: it.id, batchId: state.batchId, campaignId: it.campaignId ?? null,
          mode: it.mode ?? (it.campaignId ? campaignModes.get(it.campaignId) : undefined) ?? queueMode,
          companyName: it.companyName, companyId: it.companyId,
          recipients: JSON.stringify(it.recipients),
          accountId: it.accountId, accountEmail: acctEmail,
          subject: it.subject, tplBody: it.tplBody, contactVars: JSON.stringify({ ...it.contactVars, __centerScope: it.centerScope }),
          tplName: it.tplName || null,
          country: it.country || null, language: it.language || null,
          cc: it.cc || null,
          sendMode: it.sendMode || "bcc",
          status: "pending", createdAt: now,
        });
      }
      getDb().insert(sendQueue).values(rows).run();
      // Drizzle/sql.js can retain the column default in synthetic tests; persist the task mode explicitly.
      for (const row of rows) {
        const mode = row.mode ?? queueMode;
        getDb().update(sendQueue).set({ mode }).where(eq(sendQueue.id, row.id)).run();
      }
      saveDatabase();
    } catch (err) {
      Log.warn("send.queuePersist", `追加队列表失败: ${err instanceof Error ? err.message : String(err)}`);
    }
    // 统计补全：新增账号补 accountStats；totalItems 含追加组（进度条分母一致）
    for (const it of ordered) {
      let st = state.accountStats.find(x => x.accountId === it.accountId);
      if (!st) {
        st = { accountId: it.accountId, email: accounts.find(a => a.id === it.accountId)?.email || "", sent: 0, failed: 0, total: 0, isCircuitOpen: false };
        state.accountStats.push(st);
      }
      st.total++;
    }
    state.totalItems += ordered.length;
    Log.info("send.append", `追加 ${ordered.length} 组到运行中批次 ${state.batchId}`);
    return okResult({ batchId: state.batchId ?? "", queued: ordered.length, queuedCount: ordered.reduce((s, it) => s + it.recipients.length, 0), dropped: 0, droppedContactIds: [], deferredContactIds: [] });
  }

  const batchId = nanoid();

  // ② 亲和分配（不换人发）：历史账号熔断中的组缓发——不入本批、不占配额，
  //    deferredContactIds 回传（任务扫描器据此顺延次日）。指定账号池（fixed 策略）内不缓发：
  //    池外亲和账号视同无历史，交由轮换。
  const affinity = lastSentAccountMap(items.filter(it => !isCenterItem(it)).flatMap(it => it.recipients.map(r => r.contactId)));
  const activeIds = new Set(accounts.map(a => a.id));
  const circuitIds = circuitAccountIds();
  const fixedPool = (opts?.accountIds?.length ?? 0) > 0;
  const deferredContactIds = new Set<number>();
  const runItems: SendItem[] = [];
  for (const it of items) {
    const p = pickAffinityAccount(it.recipients, isCenterItem(it) ? (getCenterSendPort()?.lastAccounts(it.recipients.map(r => r.contactId)) ?? new Map()) : affinity, activeIds, circuitIds, fixedPool);
    if (p.deferred) {
      for (const r of it.recipients) deferredContactIds.add(r.contactId);
      continue;
    }
    // 亲和组沿用历史账号；非亲和组清零 → 交错后按新顺序轮换（丢弃预分配，保相邻新组不同号）
    runItems.push(p.accountId ? { ...it, accountId: p.accountId } : { ...it, accountId: 0 });
  }
  if (deferredContactIds.size > 0) {
    Log.info("send.affinity", `亲和缓发: ${deferredContactIds.size} 位联系人的历史发信账号熔断中，本批不入队（不换人发）`);
  }
  if (runItems.length === 0) {
    return okResult({ batchId, queued: 0, queuedCount: 0, dropped: 0, droppedContactIds: [], deferredContactIds: [...deferredContactIds] });
  }

  // ③ 公司交错 + 新组轮换：交错只管发送顺序（同公司相邻组被拉开）；
  //    亲和组已带历史账号（同上判据），无历史的新组按序轮换 — 相邻新组不同号不变量保持。
  const previousQueue = queues;
  const previousState = state;
  const previousHydrated = stateHydrated;
  const previousAbort = abortFlag;
  queues = new Map();
  abortFlag = false;
  const rotIds = [...activeIds];
  const shuffled = interleaveCompanies(runItems);
  const ordered: Array<SendItem & { seq: number }> = [];
  let rot = 0;
  for (const it of shuffled) {
    const aid = it.accountId > 0
      ? it.accountId
      : (rotIds.length > 0 ? rotateAccountId(rot++, rotIds) : 0); // 新客户逐组轮换（亲和组已被上方沿用）
    ordered.push({ ...it, accountId: aid, seq: ordered.length });
  }
  const rotLoad = new Map<number, number>();
  for (const it of ordered) rotLoad.set(it.accountId, (rotLoad.get(it.accountId) ?? 0) + 1);
  Log.info("send.alloc", `亲和优先+新组轮换: ${rotIds.length} 账号 → ` + [...rotLoad.entries()].map(([id, n]) => `#${id}:${n}组`).join(" ") + (deferredContactIds.size ? `，缓发 ${deferredContactIds.size} 人` : ""));

  // ④ 限额裁剪（按封数，整组保留）— 在写 state 之前，totalItems 才与实际发送数一致，进度条才能到 100%
  const { kept, keptCount, dropped } = trimByBudget(ordered, qCheck.remaining);
  const keptIds = new Set(kept.map(item => item.id));
  const droppedContactIds = ordered.filter(item => !keptIds.has(item.id)).flatMap(item => item.recipients.map(recipient => recipient.contactId));
  if (dropped > 0) Log.warn("send.quota", `限额裁剪: ${items.length} 组/${items.reduce((s, it) => s + it.recipients.length, 0)} 封 → ${kept.length} 组/${keptCount} 封`);
  for (const it of kept) {
    if (!queues.has(it.accountId)) queues.set(it.accountId, []);
    queues.get(it.accountId)!.push(it);
  }

  // ⑤ 写 state — 基于裁剪后的数据
  stateHydrated = true;   // 新批次接管状态后，重启水合不得再回头覆盖
  state = {
    batchId, totalItems: kept.length, sentCount: 0, failedCount: 0,
    isPaused: false, isRunning: autoStart, currentItem: null, delaySeconds: 0, delayUntil: null, delayReason: null,
    pausedReason: null, campaigns: [],
    accountStats: accounts.map(a => {
      const total = queues.get(a.id)?.length || 0;
      return { accountId: a.id, email: a.email, sent: 0, failed: 0, total, isCircuitOpen: false };
    }),
  };

  try {
    const now = new Date().toISOString();
    const rows: any[] = [];
    for (const [aid, q] of queues) {
      const acctEmail = accounts.find(a => a.id === aid)?.email || "";
      for (const item of q) {
        rows.push({
          id: item.id, batchId, campaignId: item.campaignId ?? null,
          mode: item.mode ?? queueMode,
          companyName: item.companyName, companyId: item.companyId,
          recipients: JSON.stringify(item.recipients),
          accountId: aid, accountEmail: acctEmail,
          subject: item.subject, tplBody: item.tplBody, contactVars: JSON.stringify({ ...item.contactVars, __centerScope: item.centerScope }),
          tplName: item.tplName || null,
          country: item.country || null, language: item.language || null,
          cc: item.cc || null,
          sendMode: item.sendMode || "bcc",
          status: "pending", createdAt: now,
        });
      }
    }
    // 清旧队 + 写新队同生共死：不包事务时若插入中途失败，旧批次已被 DELETE、新批次残缺，
    // 重启后既回不来也续不上（「队列丢失」的放大器）
    getRawDb().transaction(() => {
      getDb().delete(sendQueue).where(eq(sendQueue.mode, queueMode)).run();
      for (let i = 0; i < rows.length; i += 200) {
        getDb().insert(sendQueue).values(rows.slice(i, i + 200)).run();
      }
    })();
    saveDatabase();
  } catch (err) {
    queues = previousQueue;
    state = previousState;
    stateHydrated = previousHydrated;
    abortFlag = previousAbort;
    Log.error("send.queuePersist", `写入发送队列表失败: ${err instanceof Error ? err.message : String(err)}`);
    return failResult("发送队列保存失败，未启动发送，请检查本地存储后重试", err);
  }
  saveRunningBatch(null);   // 持久化成功后才清旧批次标志；两步式入队不会在重启后自动启动。

  if (!autoStart) {
    Log.info("send.enqueue", `批次 ${batchId}: ${kept.length} 组已入队，等待用户在队列页手动开始`);
    return okResult({ batchId, queued: kept.length, queuedCount: keptCount, dropped, droppedContactIds, deferredContactIds: [...deferredContactIds] });
  }

  Log.info("send.start", `批次 ${batchId}: ${kept.length} 组, ${accounts.length} 账号（全局串行）`);
  saveRunningBatch(batchId);   // 运行中标志落盘：退出/崩溃后启动可自动续跑
  void runBatchLoop();
  return okResult({ batchId, queued: kept.length, queuedCount: keptCount, dropped, droppedContactIds, deferredContactIds: [...deferredContactIds] });
}

/** 入队结果：batchId + 入队规模 + 配额裁剪掉的组数（前端据此提示） */
export interface EnqueueResult {
  batchId: string;
  queued: number;      // 实际入队组数
  queuedCount: number; // 实际入队封数（收件人数）
  dropped: number;     // 因限额被整组丢弃的组数
  deferredContactIds: number[]; // 亲和缓发（历史发信账号熔断中，本批未入队）的联系人
}

export async function startSend(bucketKeys: string[], templates?: SendTemplate[], autoStart = true, contactIds?: number[], centerRefs?: CenterContactRef[]): Promise<Result<EnqueueResult>> {
  Log.debug("send.start", `buckets=${bucketKeys.join(",")} templates=${templates?.length || 0} autoStart=${autoStart} directIds=${contactIds?.length || 0}`);
  const qr = templates && templates.length > 0 ? buildQueue(bucketKeys, templates, contactIds, centerRefs) : buildAdaptiveQueue(bucketKeys, contactIds, centerRefs);
  if (!qr.success) return failResult(qr.error);
  return startQueue(qr.data, autoStart);
}

/** 动态更新：按选中的客户跟进联系人 + 手动内容组装队列。
 *  sendMode="individual"（v6.1 用户拍板）：每个联系人单独一封，收件人走 To —— 像人工手发；
 *  缺省 bcc：同公司亲和桶合并一封，收件人走 BCC 互不可见。 */
export function buildDynamicQueue(contactIds: number[], subject: string, body: string, cc?: string, sendMode?: "individual" | "bcc", centerRefs?: CenterContactRef[]): Result<SendItem[]> {
  const centerRows = centerRefs !== undefined ? resolveCenterSendContacts(centerRefs) : undefined;
  if (centerRows && !centerRows.success) return failResult(centerRows.error);
  const rows = centerRows?.success ? centerRows.data : getDb().select().from(contacts).where(inArray(contacts.id, contactIds)).all();
  if (rows.length === 0) return failResult("没有选中的联系人");

  // 过滤无效邮箱（一个坏地址整组被拒收）
  const { kept: validRows, removed: badEmails } = filterValidEmails(rows);
  if (badEmails > 0) Log.warn("send.filter", `buildDynamicQueue 剔除 ${badEmails} 个无效邮箱联系人`);
  if (validRows.length === 0) return failResult("所选联系人均无有效邮箱");
  if (sendMode !== "individual" && hasPersonalizationVariables(subject, body)) {
    return failResult("合并一封（BCC）使用共享内容，不支持个性化变量；请删除变量或改用单独发送");
  }

  const companyGroups = new Map<string, ContactRow[]>();
  for (const c of validRows) {
    const k = `c_${c.companyId || 0}_${(c as Partial<CenterSendContact>).centerScope || "legacy"}`;
    if (!companyGroups.has(k)) companyGroups.set(k, []);
    companyGroups.get(k)!.push(c);
  }

  const companyMap = new Map<number, string>();
  const companyCountryMap = new Map<number, string>();
  for (const comp of (centerRows?.success ? centerRows.data.map(c => ({ id: c.companyId || 0, name: c.companyName, country: c.country })) : getDb().select().from(companies).all())) {
    companyMap.set(comp.id, comp.name);
    if (comp.country) companyCountryMap.set(comp.id, comp.country);
  }

  const affinity = centerRows ? getCenterSendPort()!.lastAccounts(validRows.map(c => c.id)) : lastSentAccountMap(validRows.map(c => c.id));
  const activeSet = new Set(selectableAccounts().map(a => a.id));
  const groupSize = Math.max(1, loadConfig().schedule?.groupSize || 20);
  const items: SendItem[] = [];

  const sortedCompanies = [...companyGroups.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length;
    const nameA = companyMap.get(a[1][0]?.companyId || 0) || "";
    const nameB = companyMap.get(b[1][0]?.companyId || 0) || "";
    return nameA.localeCompare(nameB);
  });

  for (const [, group] of sortedCompanies) {
    const sorted = [...group].sort((a, b) => {
      const nameA = [a.firstName, a.lastName].filter(Boolean).join(" ").toLowerCase();
      const nameB = [b.firstName, b.lastName].filter(Boolean).join(" ").toLowerCase();
      return nameA.localeCompare(nameB);
    });

    // 单发模式（v6.1）：每个联系人单独一封，各自渲染变量；账号亲和复核在 startQueue 同一套判据
    if (sendMode === "individual") {
      for (const c of sorted) {
        const companyName = c.companyId ? (companyMap.get(c.companyId) || "") : "";
        const vars: TemplateVars = {
          firstName: c.firstName, lastName: c.lastName, company: companyName,
          email: c.email, title: c.title, phone: c.phone,
        };
        items.push({
          id: nanoid(), companyName: companyName || `#${c.companyId || "N/A"}`,
          companyId: c.companyId || 0, centerScope: (c as Partial<CenterSendContact>).centerScope,
          recipients: [{ contactId: c.id, centerReference: (c as Partial<CenterSendContact>).centerReference, email: c.email, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email }],
          subject: renderTemplate(subject, vars), tplBody: body,
          contactVars: vars, tplName: "动态更新",
          country: companyCountryMap.get(c.companyId || 0) || c.country || undefined,
          language: c.language || undefined,
          accountId: affinity.get(c.id) ?? 0, status: "pending", // 0 = 无亲和/不可用，startQueue 复核（熔断缓发）
          ...(cc ? { cc } : {}), sendMode: "individual",
        });
      }
      continue;
    }

    // 亲和分桶（不换人发）：历史账号不同的联系人各自成组，BCC 组内历史账号必须一致；
    // 桶账号不可用（停用/熔断）时不硬标 — startQueue 同套判据复核（熔断的组会被缓发）
    for (const bucket of partitionByAffinity(sorted, affinity)) {
      const first = bucket.rows[0]!;
      const companyName = first.companyId ? (companyMap.get(first.companyId) || "") : "";
      // 动态发信 subject 也要按联系人变量渲染（模板模式在 buildQueue 已渲染；
      // 此处曾漏渲染 → 生产会把「跟进 {{company}}」原样发出去，沙箱演练 S5 捕获）
      const dynVars: TemplateVars = {
        firstName: first.firstName, lastName: first.lastName, company: companyName,
        email: first.email, title: first.title, phone: first.phone,
      };
      const subj = renderTemplate(subject, dynVars);
      // 桶内历史账号一致（partitionByAffinity 保证）；账号不可用（停用/熔断）时置 0，
      // startQueue 同套判据复核 — 熔断亲和组会被缓发，停用组进新客轮换
      const aid = bucket.affinity > 0 && activeSet.has(bucket.affinity) ? bucket.affinity : 0;

      for (let s = 0; s < bucket.rows.length; s += groupSize) {
        const chunk = bucket.rows.slice(s, s + groupSize);
        items.push({
          id: nanoid(), companyName: companyName || `#${first.companyId || "N/A"}`,
          companyId: first.companyId || 0, centerScope: (first as Partial<CenterSendContact>).centerScope,
          recipients: chunk.map(c => ({ contactId: c.id, centerReference: (c as Partial<CenterSendContact>).centerReference, email: c.email, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email })),
          subject: subj, tplBody: body,
          contactVars: dynVars,
          tplName: "动态更新",
          country: companyCountryMap.get(first.companyId || 0) || first.country || undefined,
          language: first.language || undefined,
          accountId: aid, status: "pending", // 0 = 无亲和，startQueue 会进新客轮换池
          ...(cc ? { cc } : {}),
        });
      }
    }
  }
  return okResult(items);
}

export async function startDynamicSend(contactIds: number[], subject: string, body: string, autoStart = true, cc?: string, sendMode?: "individual" | "bcc", centerRefs?: CenterContactRef[]): Promise<Result<EnqueueResult>> {
  const qr = buildDynamicQueue(contactIds, subject, body, cc, sendMode, centerRefs);
  if (!qr.success) return failResult(qr.error);
  return startQueue(qr.data, autoStart);
}

function randBetween(min: number, max: number): number {
  if (max <= min) return min * 1000;
  return (Math.floor(Math.random() * (max - min + 1)) + min) * 1000;
}

// ── 多流发送引擎（并发改造）──────────────────────────────────────
// 单调度器按 seq 顺序逐组发送 → 改为「按任务(campaign)分桶，桶间并行」：
//  - 桶内仍串行（组间暂停、同公司错开、同账号连发顺序照旧）；
//  - 桶间并行（每个任务一条自己的执行流，互不阻塞对方的组间暂停/倒计时）；
//  - 账号并发闸：同一时刻一个账号最多被 MAX_ACTIVE_TASKS_PER_ACCOUNT 条流排发，超出等号不硬塞；
//  - 运行中追加：campaign 扫描器引擎忙时不再整批拒绝，新任务组合进当前批次。
// 竞态说明：Node 单线程 + async 交错，Map/布尔共享状态读写天然原子；
// 真正的协调点是「跨流共享约束」（账号上限/熔断/时段/限额），统一走模块级协调器。
let loopGen = 0; // 循环代数：每次 runBatchLoop 占用新一代，旧循环在下一个 await 点感知后代别不符 → 静默退出（不碰 state）
let activePlan: Array<SendItem & { seq: number }> = []; // 当前批次全部组（含运行中追加）
const activeStreams = new Set<Promise<void>>();           // 活跃执行流
const spawnedIds = new Set<string>();                   // 已开流的组 id（防重复分桶）
const failsByAccount = new Map<number, number>();       // 多流共享：账号连败计数（单线程原子）
const sendAttempts = new Map<string, number>();         // 多流共享：每组瞬态重试次数

/** 按任务(campaign)分桶；手动直发（无 campaignId）归单桶 "__manual__"。 */
function groupByCampaign(items: Array<SendItem & { seq: number }>): Map<string, Array<SendItem & { seq: number }>> {
  const buckets = new Map<string, Array<SendItem & { seq: number }>>();
  for (const it of items) {
    const key = it.campaignId ?? "__manual__";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(it);
  }
  return buckets;
}

async function runBatchLoop(): Promise<void> {
  const myGen = ++loopGen; // 覆盖「取消→立刻恢复」竞态：旧循环可能还在 SMTP 发送中/睡眠中，唤醒后让位
  try {
  // 新批次：清空模块级批次态（连败计数/瞬态重试/防重复分桶标记跨批次残留会污染判定）
  failsByAccount.clear();
  sendAttempts.clear();
  spawnedIds.clear();
  campaignRuntime.clear();
  syncCampaignRuntime();
  const sched = loadConfig().schedule || DEFAULT_SCHEDULE;
  const acctEmails = new Map(getDb().select().from(emailAccounts).all().map(a => [a.id, a.email]));

  /**
   * 账号熔断：把该账号剩余 pending 组摘除（其他账号继续发 — 多流模型无需中断整批）。
   * 摘除的组标 failed + errorKind='blocked'（熔断·未发送），与真·发出去被拒（smtp_fail）区分：
   *  - 不推进 stage、不标退信、不止损（它们根本没发出去）；
   *  - 不计入 failedCount（避免「失败数」虚增，口径与「未发送」语义一致）；
   *  - 触点侧当场回 pending（复用 onCampaignSendFailed），不等 24h 僵尸对账，下一轮扫描自动重排。
   *  不换人发（用户拍板 v6.0 纪律）：熔断账号的组不静默改派其他账号，等账号恢复由任务重建；
   *  仅当无任何健康账号时，剩余组整批标 blocked 等人处理。
   *  跨流摘除：遍历 activePlan 全部组（发送中组 status 已置 'sending'，不会误伤）。
   */
  const tripAccount = (aid: number) => {
    const s = state.accountStats.find(x => x.accountId === aid);
    if (s) s.isCircuitOpen = true;
    Log.warn("send.circuit", `账号 ${aid} 熔断`);
    const touched = new Set<number>(); // 受影响联系人（触点回 pending）
    for (const it of activePlan) {
      if (it.accountId !== aid || it.status !== "pending") continue;
      it.status = "failed"; it.errorKind = "blocked";
      it.error = `账号 ${acctEmails.get(aid) || aid} 熔断，本组未发送（账号恢复后由任务扫描自动重排）`;
      for (const rc of it.recipients) {
        if (isCenterItem(it)) {
          if (it.campaignId) notifyCampaign('failed', rc.contactId, rc.centerReference, it.campaignId);
        } else touched.add(rc.contactId);
      }
      try { getDb().update(sendQueue).set({ status: "failed", error: it.error, errorKind: "blocked" }).where(eq(sendQueue.id, it.id)).run(); } catch { /* */ }
    }
    // 无任何健康账号（全熔断/停用）：剩余组不再硬跑逐个判死，整批标 blocked 等人处理
    if (selectableAccounts().length === 0) {
      for (const it of activePlan) {
        if (it.status !== "pending") continue;
        it.status = "failed"; it.errorKind = "blocked";
        it.error = "无可用发信账号（全部熔断/停用），本组未发送";
        for (const rc of it.recipients) {
          if (isCenterItem(it)) {
            if (it.campaignId) notifyCampaign('failed', rc.contactId, rc.centerReference, it.campaignId);
          } else touched.add(rc.contactId);
        }
        try { getDb().update(sendQueue).set({ status: "failed", error: it.error, errorKind: "blocked" }).where(eq(sendQueue.id, it.id)).run(); } catch { /* */ }
      }
    }
    // 触点当场回 pending（不等 24h 僵尸对账）：熔断路径此前不调 onCampaignSendFailed，
    // 触点卡 queued 要等 24h 才对账回来——这是「熔断误伤」的第二个缺口。
    if (touched.size > 0) {
      for (const cid of touched) notifyCampaign('failed', cid);
    }
    push(EVENTS.CIRCUIT_CHANGED, { accountId: aid, email: acctEmails.get(aid), batchId: state.batchId });
  };

  /** 一条任务流：桶内串行（组间暂停/同公司错开/连败计数照旧），桶间并行。 */
  const runStream = async (items: Array<SendItem & { seq: number }>): Promise<void> => {
  for (let i = 0; i < items.length; i++) {
    while (state.isPaused && state.isRunning) await sleep(1000);
    if (loopGen !== myGen) return; // 已被新批次接管，静默让位
    if (!state.isRunning || abortFlag) return;

    const item = items[i]!;
    if (item.status !== "pending") continue; // 已被熔断标记的组直接跳过
    const accountId = item.accountId;

    // 账号并发闸：该账号排发单元已满（≥MAX_ACTIVE_TASKS_PER_ACCOUNT）则等号，不硬塞。
    // 非任务驱动（手动直发，无 campaignId）不参与上限 —— 同步放行，不经过 await，
    // 否则 dryRun 无 await 场景被微任务挂起，同步调用方（resumeQueue）拿不到最终态。
    if (item.campaignId) {
      await acquireAccount(accountId, item.campaignId);
      if (loopGen !== myGen || !state.isRunning || abortFlag) { releaseAccount(accountId); return; }
    }

    if (isCenterItem(item) && !sendNetworkAllowed()) {
      // 已在运行的队列遇到中心断线时只保留中心线索待发；新发送和恢复由离线通道白名单阻断。
      await sleep(1000);
      if (item.campaignId) releaseAccount(accountId);
      i--; // Keep the item pending until an explicit online resume.
      continue;
    }

    try {
      item.status = "sending"; // 内存标记：tripAccount 只摘 pending，发送中组不被跨流误伤
      state.currentItem = { ...item, status: "sending" };
      if (item.campaignId) patchCampaignRuntime(item.campaignId, {
        isRunning: true, isPaused: state.isPaused, currentCompany: item.companyName,
        delaySeconds: 0, delayUntil: null, delayReason: null,
      });
      push(EVENTS.SEND_PROGRESS, state);

      // The batch mode is frozen at enqueue time. Re-reading the mutable
      // setting here can turn a test batch into real SMTP mid-run, or mark
      // live mail sent without sending it when the switch changes the other way.
      const dryRun = (item.mode ?? currentQueueMode()) === "test";
      const reservation = reserveSendRateSlots({
        itemKey: `item:${item.id}`,
        accountId,
        recipientEmails: item.recipients.map(recipient => recipient.email),
        campaignId: item.campaignId,
        mode: dryRun ? 'test' : 'live',
      });
      const waitMs = Math.max(0, reservation.notBeforeMs - Date.now());
      if (waitMs > 0) {
        state.delaySeconds = Math.ceil(waitMs / 1000);
        state.delayUntil = new Date(reservation.notBeforeMs).toISOString();
        state.delayReason = 'rate';
        if (item.campaignId) patchCampaignRuntime(item.campaignId, {
          delaySeconds: state.delaySeconds, delayUntil: state.delayUntil, delayReason: 'rate',
        });
        push(EVENTS.SEND_PROGRESS, state);
        const allowed = await sleep(waitMs);
        if (loopGen !== myGen || !allowed) return;
        state.delaySeconds = 0;
        state.delayUntil = null;
        state.delayReason = null;
        if (item.campaignId) patchCampaignRuntime(item.campaignId, { delaySeconds: 0, delayUntil: null, delayReason: null });
      }

      if (dryRun) {
        // 测试模式与真实发送共用速率/抖动等待，只跳过真实 SMTP。
        item.status = "sent"; item.sentAt = new Date().toISOString(); state.sentCount++; failsByAccount.set(accountId, 0);
        try { getDb().update(sendQueue).set({ status: "sent", sentAt: item.sentAt }).where(eq(sendQueue.id, item.id)).run(); } catch { /* */ }
        for (const rc of item.recipients) {
          if (item.campaignId) notifyCampaign('sent', rc.contactId, rc.centerReference, item.campaignId);
        }
        const s = state.accountStats.find(x => x.accountId === accountId);
        if (s) s.sent++;
        Log.info("send.dryRun", `${item.companyName}: 测试模式，跳过真实发送`);
      } else if (sendBccFn) {
        // 发送前按模板现场组装正文（随机词每组重新随机）
        const body = renderTemplate(item.tplBody, item.contactVars);
        const sendItem = { ...item, body };
        const center = isCenterItem(item);
        const sendingDb = getDb();
        const port = getCenterSendPort();
        if (item.campaignId && sendNetworkAllowed() && port?.assertActiveDevice) {
          const device = await port.assertActiveDevice();
          if (!device.success || port !== getCenterSendPort() || loopGen !== myGen) {
            item.status = 'failed'; item.errorKind = 'blocked'; item.error = device.success ? '账号或设备已变化，批量发送已暂停' : device.error;
            sendingDb.update(sendQueue).set({ status: 'failed', errorKind: 'blocked', error: item.error }).where(eq(sendQueue.id, item.id)).run();
            if (loopGen === myGen) { saveDatabase(); pauseSend(); }
            continue;
          }
        }
        if (center) {
          let authority: Result<void>;
          try { authority = port ? await port.authorize(item) : failResult('中心联系人发送尚未就绪'); }
          catch (err) { authority = failResult(String(err)); }
          if (!authority.success || port !== getCenterSendPort() || !sendNetworkAllowed() || loopGen !== myGen) {
            item.status = 'failed'; item.errorKind = 'blocked'; item.error = authority.success ? '账号状态已变化，发送已暂停' : authority.error;
            sendingDb.update(sendQueue).set({ status: 'failed', errorKind: 'blocked', error: item.error }).where(eq(sendQueue.id, item.id)).run();
            if (loopGen === myGen) { saveDatabase(); pauseSend(); } continue;
          }
        }
        const campaignGate = await canStartCampaignSmtp(item);
        if (!campaignGate.success || loopGen !== myGen) {
          item.status = 'failed'; item.errorKind = 'blocked'; item.error = campaignGate.success ? '账号状态已变化，发送已暂停' : campaignGate.error;
          sendingDb.update(sendQueue).set({ status: 'failed', errorKind: 'blocked', error: item.error }).where(eq(sendQueue.id, item.id)).run();
          const action = !campaignGate.success && /暂停|结束/.test(campaignGate.error) ? 'deferred' : 'failed';
          for (const recipient of item.recipients) notifyCampaign(action, recipient.contactId, recipient.centerReference, item.campaignId);
          if (loopGen === myGen) saveDatabase();
          continue;
        }
        // Durable in-flight marker must precede SMTP; a crash cannot imply safe retry.
        sendingDb.update(sendQueue).set({ status: 'sending' }).where(eq(sendQueue.id, item.id)).run();
        saveDatabase();
        let r: Result<SendConfirmation>;
        try { r = await sendBccFn(sendItem); }
        catch (err) { r = failResult(err instanceof Error ? err.message : String(err)); }
        const confirmedRecipients = r.success ? acceptedRecipients(item.recipients, r.data) : [];
        const rejectedRecipients = r.success
          ? item.recipients.filter(recipient => !confirmedRecipients.some(accepted => accepted.email.toLowerCase() === recipient.email.toLowerCase()))
          : [];
        if (center) {
          if (r.success && confirmedRecipients.length) {
            const partialAcceptance = confirmedRecipients.length !== item.recipients.length;
            if (partialAcceptance) item.error = '仅 ' + confirmedRecipients.length + '/' + item.recipients.length + ' 位收件人被服务器接受；未接受者已重新入队';
            item.recipients = confirmedRecipients;
            item.status = 'sent'; item.sentAt = new Date().toISOString(); if (loopGen === myGen) state.sentCount++;
            try {
              sendingDb.update(sendQueue).set({ status: 'sent', sentAt: item.sentAt, error: item.error, recipients: JSON.stringify(confirmedRecipients) }).where(eq(sendQueue.id, item.id)).run();
              if (loopGen === myGen) { saveDatabase(); recordQuotaSend(confirmedRecipients.length); }
            } catch (err) { Log.error('send.centerQueueReceipt', String(err)); /* The captured port must still receive the accepted proof. */ }
            let synced: Result<void>;
            try { synced = await port!.record({ ...sendItem, recipients: confirmedRecipients, messageId: r.data.messageId, occurredAt: item.sentAt, advanceSendStage: true }); }
            catch (err) { synced = failResult(String(err)); }
            if (!synced.success) {
              item.error = '邮件已发出，记录待同步';
              sendingDb.update(sendQueue).set({ error: item.error }).where(eq(sendQueue.id, item.id)).run();
              Log.error('send.centerReceipt', synced.error); if (loopGen === myGen) { saveDatabase(); pauseSend(); }
            }
            for (const rc of (loopGen === myGen ? confirmedRecipients : [])) {
              if (item.campaignId) notifyCampaign('sent', rc.contactId, rc.centerReference, item.campaignId);
            }
            requeueRejectedRecipients(item, rejectedRecipients, accountId);
            const account = loopGen === myGen ? state.accountStats.find(x => x.accountId === accountId) : undefined; if (account) account.sent++;
          } else {
            item.status = 'failed'; item.errorKind = 'blocked'; item.error = '发送结果未确认，请核实后重新安排';
            sendingDb.update(sendQueue).set({ status: 'failed', errorKind: 'blocked', error: item.error }).where(eq(sendQueue.id, item.id)).run();
            Log.error('send.centerUnknown', r.success ? 'SMTP未接受任何目标收件人' : r.error); if (loopGen === myGen) { saveDatabase(); pauseSend(); }
          }
          if (loopGen !== myGen) return;
        } else if (r.success && confirmedRecipients.length) {
          const messageId = r.data?.messageId || null;
          if (rejectedRecipients.length) item.error = `仅 ${confirmedRecipients.length}/${item.recipients.length} 位收件人被服务器接受；未接受者已重新入队`;
          item.recipients = confirmedRecipients;
          item.status = "sent"; item.sentAt = new Date().toISOString(); state.sentCount++; failsByAccount.set(accountId, 0);
          // P1-2: 成功即清零持久化熔断计数。sender_block 熔断不由 SMTP 成功解（只有一键解除/24h 过期），
          // 连原因与过期时刻一起清的是 smtp_fail 那条账
          try {
            const cur = getDb().select({ circuitReason: emailAccounts.circuitReason })
              .from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
            getDb().update(emailAccounts)
              .set({
                consecutiveFails: 0,
                ...(cur?.circuitReason === "sender_block"
                  ? {} : { circuitOpenAt: null, circuitResetAfter: null, circuitReason: null }),
              })
              .where(eq(emailAccounts.id, accountId)).run();
          } catch { /* */ }
          recordQuotaSend(confirmedRecipients.length);
          let stageAdvanced = 0; // 本组阶段推进人数（日志可观测）
          try { getDb().update(sendQueue).set({ status: "sent", sentAt: item.sentAt, error: item.error, recipients: JSON.stringify(confirmedRecipients) }).where(eq(sendQueue.id, item.id)).run(); } catch { /* */ }
          const now = new Date().toISOString();
          for (const rc of confirmedRecipients) {
            try {
              getDb().insert(interactions).values({ contactId: rc.contactId, type: "sent", direction: "outbound", channel: "email", subject: item.subject, bodyPreview: body.slice(0, 200), accountId, createdAt: now }).run();
              // 收件箱「已发送」:SMTP 发信不进 IMAP Sent 文件夹,直接落 inbox_messages 让前端可见并关联联系人
              getDb().insert(inboxMessages).values({
                accountId, messageId,
                fromEmail: rc.email, fromName: rc.name,
                subject: item.subject, bodyPreview: body.slice(0, 500),
                classification: "sent", matchedContactId: rc.contactId,
                isRead: 1, receivedAt: now,
              }).run();
              await writeBodyForLastInsert(body); // 正文落盘文件
              // v4.4: 发送阶段推进 — SMTP 确认成功后才推进（cold→f1→…→f4 封顶），失败/阻隔不动 stage
              try {
                const cRow = getDb().select({ stage: contacts.stage }).from(contacts).where(eq(contacts.id, rc.contactId)).get();
                if (cRow) {
                  const ns = nextStage(cRow.stage);
                  if (ns !== (cRow.stage || "cold")) {
                    getDb().update(contacts).set({ stage: ns, updatedAt: now }).where(eq(contacts.id, rc.contactId)).run();
                    stageAdvanced++;
                  }
                }
              } catch { /* 推进失败不影响发送记录 */ }
              // 智能发信任务推进（docs/smart-send-spec.md §3.1）：真实发出 → 任务触点记一轮、排下一轮。
              // 惰性 import 防循环依赖（campaign.service 引本服务的 buildDynamicQueue/类型）。
              notifyCampaign('sent', rc.contactId);
              // v4.0: 发信不再自动标已触达 — reached 只能用户手动设置/改标签触发
            } catch (err) {
              Log.error("send.record", rc.email, err instanceof Error ? err.stack : undefined);
            }
          }
          requeueRejectedRecipients(item, rejectedRecipients, accountId);
          // P0-2: 每组即时落盘 —— 30s 窗口内崩溃会重发已触达客户，74ms/组的写盘成本可接受
          saveDatabase();
          if (stageAdvanced > 0) Log.info("send.stage", `${item.companyName}: ${stageAdvanced}/${item.recipients.length} 人阶段已推进`);
          const s = state.accountStats.find(x => x.accountId === accountId);
          if (s) s.sent++;
        } else {
          // P1-2: 瞬态错误有界重试（≤2 次，间隔 5s）——重试期间不计熔断、不落 failed
          const sendError = r.success ? "SMTP未接受任何目标收件人" : r.error;
          const attempt = (sendAttempts.get(item.id) ?? 0) + 1;
          sendAttempts.set(item.id, attempt);
          if (classifySmtpError(sendError || "") === "transient" && attempt <= 2) {
            Log.warn("send.retry", `${item.companyName}: 瞬态错误，第 ${attempt}/2 次重试（${(sendError || "").slice(0, 120)}）`);
            state.currentItem = null;
            state.delaySeconds = 5;
            state.delayUntil = new Date(Date.now() + 5000).toISOString();
            state.delayReason = "group";
            if (item.campaignId) patchCampaignRuntime(item.campaignId, {
              currentCompany: null, delaySeconds: 5, delayUntil: state.delayUntil, delayReason: 'group',
            });
            push(EVENTS.SEND_PROGRESS, state);
            const ok = await sleep(5000);
            if (loopGen !== myGen) return; // 已被新批次接管
            state.delaySeconds = 0; state.delayUntil = null; state.delayReason = null;
            if (item.campaignId) patchCampaignRuntime(item.campaignId, { delaySeconds: 0, delayUntil: null, delayReason: null });
            if (!ok) return;
            item.status = "pending"; // 重试轮重新可发（发送前置了 'sending'，不恢复会被 status!=='pending' 跳过）
            i--; // 同组重试
            continue;
          }
          item.status = "failed"; item.errorKind = "smtp_fail"; item.error = sendError; state.failedCount++;
          try { getDb().update(sendQueue).set({ status: "failed", error: sendError, errorKind: "smtp_fail" }).where(eq(sendQueue.id, item.id)).run(); } catch { /* */ }
          // 智能发信任务失败回退（docs/smart-send-spec.md §3.2）：重试耗尽的目标回 pending 明天再试，不无声丢触点
          for (const rc of item.recipients) notifyCampaign('failed', rc.contactId);
          saveDatabase(); // P0-2: 失败态同样即时落盘，崩溃恢复不会重发已判定失败的组
          const s = state.accountStats.find(x => x.accountId === accountId);
          if (s) s.failed++;
          const n = (failsByAccount.get(accountId) ?? 0) + 1;
          failsByAccount.set(accountId, n);
          // P1-2: 熔断计数持久化（重启后熔断状态可见）。
          // 单次 SMTP 失败不许顺手清掉 sender_block 熔断——那是服务商拦截驱动的另一条账，
          // 只有「一键解除」或 24h 过期能解（规范 §4/§6）。
          try {
            const cur = getDb().select({ circuitReason: emailAccounts.circuitReason })
              .from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
            const opened = new Date();
            const patch = n >= 3
              ? {
                consecutiveFails: n, circuitOpenAt: opened.toISOString(),
                circuitResetAfter: new Date(opened.getTime() + CIRCUIT_TTL_MS).toISOString(), circuitReason: "smtp_fail",
              }
              : { consecutiveFails: n, ...(cur?.circuitReason === "sender_block" ? {} : { circuitOpenAt: null, circuitResetAfter: null, circuitReason: null }) };
            getDb().update(emailAccounts).set(patch).where(eq(emailAccounts.id, accountId)).run();
          } catch { /* 统计失败不影响发送 */ }
          if (n >= 3) tripAccount(accountId); // 连续失败阈值：跨流摘除该账号剩余 pending 组
        }
      } else {
        item.status = "failed"; item.errorKind = "blocked"; item.error = "发送器未配置";
      }

      state.currentItem = null;
      if (item.campaignId) {
        patchCampaignRuntime(item.campaignId, { currentCompany: null, isPaused: state.isPaused });
        refreshCampaignRuntime(item.campaignId);
      }
      push(EVENTS.SEND_PROGRESS, state);

      if (i < items.length - 1 && state.isRunning && !state.isPaused) {
        // 组间暂停 — 桶内生效（任务流内部串行；其他任务流不受本流暂停影响）
        const ms = randBetween(sched.groupDelayMinSeconds, sched.groupDelayMaxSeconds);
        state.delaySeconds = Math.floor(ms / 1000);
        state.delayUntil = new Date(Date.now() + ms).toISOString();
        state.delayReason = "group";
        if (item.campaignId) patchCampaignRuntime(item.campaignId, {
          delaySeconds: state.delaySeconds, delayUntil: state.delayUntil, delayReason: 'group',
        });
        push(EVENTS.SEND_PROGRESS, state);
        const ok = await sleep(ms);
        if (loopGen !== myGen) return; // 已被新批次接管：delayUntil 归新循环，别去清它
        state.delaySeconds = 0;
        state.delayUntil = null;
        state.delayReason = null;
        if (item.campaignId) patchCampaignRuntime(item.campaignId, { delaySeconds: 0, delayUntil: null, delayReason: null });
        if (!ok) return;
      }
    } finally {
      releaseAccount(accountId); // 账号并发闸释放（组级）
    }
  }
  const campaignId = items[0]?.campaignId;
  if (campaignId) refreshCampaignRuntime(campaignId);
  }; // runStream 结束

  /** 为新组开一条执行流（失败由流内自兜，不冒泡）。 */
  const spawnStream = (items: Array<SendItem & { seq: number }>): void => {
    const campaignId = items[0]?.campaignId;
    if (campaignId) patchCampaignRuntime(campaignId, {
      totalItems: items.length, isRunning: true, isPaused: state.isPaused,
      currentCompany: null, delaySeconds: 0, delayUntil: null, delayReason: null,
    });
    const p = runStream(items).finally(() => { activeStreams.delete(p); });
    activeStreams.add(p);
    void p;
  };

  // 启动快照：queues 全部组 + 运行中追加。保持原引用（流内 status 更新必须对 queues/getQueueItems 可见），
  // 按 seq 排序（跨账号交错序，原单流语义）。
  activePlan = ([...queues.values()].flat() as Array<SendItem & { seq: number }>)
    .concat(pendingAppends.splice(0) as Array<SendItem & { seq: number }>)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  pendingAppends.length = 0;
  const fresh = activePlan.filter(it => !spawnedIds.has(it.id));
  for (const it of fresh) spawnedIds.add(it.id);
  for (const bucket of groupByCampaign(fresh).values()) spawnStream(bucket);

  // 主调度：等待活跃流收敛；每轮先合并运行中追加（appendToBatch 开新流）再检查流是否清空。
  // 完成判定用「组状态同步更新」（流内同步置 sent/failed，不依赖微任务清理 activeStreams）：
  // dryRun 无 await 场景下流主体同步跑完，主调度首轮即收敛 → 同步调用方（resumeQueue 等）拿得到最终态。
  while (loopGen === myGen && state.isRunning && !abortFlag) {
    if (pendingAppends.length > 0) {
      const appends = pendingAppends.splice(0) as Array<SendItem & { seq: number }>;
      appends.forEach((it, idx) => { it.seq = activePlan.length + idx; });
      activePlan.push(...appends);
      const fr = appends.filter(it => !spawnedIds.has(it.id));
      for (const it of fr) spawnedIds.add(it.id);
      for (const bucket of groupByCampaign(fr).values()) spawnStream(bucket);
      if (fr.length > 0) continue; // 新流刚开，立即进入等待（避免空转一轮）
    }
    if (activePlan.every(x => x.status === "sent" || x.status === "failed")) break;
    if (activeStreams.size === 0) break; // 防御：无活跃流但有未完成组（理论不可达）
    await Promise.race([...activeStreams].map(p => p.then(() => undefined)));
  }

  // 收尾：所有流收敛后判定批次完成
  if (loopGen !== myGen) return; // 已被新批次接管，本轮收尾作废
  const allDone = activePlan.every(x => x.status !== "pending");
  if (allDone) {
    state.isRunning = false;
    for (const runtime of campaignRuntime.values()) runtime.isRunning = false;
    syncCampaignRuntime();
    saveRunningBatch(null);   // 批次跑完：清运行中标志，重启不再触发自动续跑
    spawnedIds.clear();       // 多流批次收敛：清防重复分桶标记，下一批次重新计算
    activePlan = [];
    Log.info("send.done", `${state.sentCount}/${state.totalItems}`);
    push(EVENTS.SEND_PROGRESS, state);
  }
  } catch (err: unknown) {
    // 兜底：循环意外抛错若不管，会让 isRunning 永远卡 true、批次静默死亡（表现为"倒计时结束后不再发送"）
    Log.error("send.loop", err instanceof Error ? (err.stack || err.message) : String(err));
    if (loopGen === myGen) {
      state.isRunning = false; state.isPaused = false;
      state.currentItem = null; state.delaySeconds = 0; state.delayUntil = null; state.delayReason = null;
      push(EVENTS.SEND_PROGRESS, state);
    }
  }
}


/** 暂停发送。reason=user（默认，用户手动点暂停）| sender_block（服务商拦截退信触发，队列页据此出横幅）。 */
export function pauseSend(reason: "user" | "sender_block" = "user"): Result<void> {
  state.isPaused = true;
  state.pausedReason = reason;
  for (const runtime of campaignRuntime.values()) runtime.isPaused = true;
  syncCampaignRuntime();
  pauseDelay();
  if (reason === "sender_block") push(EVENTS.SEND_PROGRESS, state);
  return okResult(undefined);
}
export function resumeSend(): Result<void> {
  state.isPaused = false; state.pausedReason = null;
  for (const runtime of campaignRuntime.values()) runtime.isPaused = false;
  syncCampaignRuntime(); resumeDelay(); return okResult(undefined);
}

/** 账号熔断态在批次内的真实上报（sender_block 触发时把该账号的卡标红，不让它继续显示"绿着"） */
export function markAccountCircuitOpen(accountId: number): void {
  const s = state.accountStats.find(x => x.accountId === accountId);
  if (s) s.isCircuitOpen = true;
  push(EVENTS.SEND_PROGRESS, state);
}

/** 取消当前批次：中断串行调度循环，队列丢弃（已发送的仍保留 interactions 记录） */
export function cancelSend(): Result<void> {
  if (!state.isRunning) return okResult(undefined);
  state.isRunning = false;
  state.pausedReason = null;
  for (const runtime of campaignRuntime.values()) runtime.isRunning = false;
  syncCampaignRuntime();
  abortFlag = true;
  saveRunningBatch(null);   // 用户主动取消：清运行中标志，重启不得自动续跑被取消的批次
  if (delayTimer) { clearTimeout(delayTimer); delayTimer = null; }
  if (delayResolve) { const r = delayResolve; delayResolve = null; delayRemaining = 0; r(false); }
  Log.info("send.cancel", `批次 ${state.batchId || "?"} 已取消`);
  push(EVENTS.SEND_PROGRESS, state);
  return okResult(undefined);
}

/** Stop one campaign without disturbing other campaigns sharing the same global engine batch. */
export function cancelCampaignQueue(campaignId: string, error = "任务已终止，未发送"): Result<{ cancelled: number }> {
  if (!campaignId) return failResult("缺少任务 id");
  const db = getDb();
  const rows = db.select({ id: sendQueue.id }).from(sendQueue)
    .where(and(eq(sendQueue.campaignId, campaignId), inArray(sendQueue.status, ["pending", "sending"]))).all();
  if (rows.length) {
    db.update(sendQueue).set({ status: "failed", errorKind: "blocked", error })
      .where(inArray(sendQueue.id, rows.map(row => row.id))).run();
  }
  for (const [accountId, items] of queues) {
    queues.set(accountId, items.filter(item => {
      if (item.campaignId !== campaignId || (item.status !== "pending" && item.status !== "sending")) return true;
      item.status = "failed"; item.errorKind = "blocked"; item.error = error;
      return false;
    }));
  }
  for (let index = pendingAppends.length - 1; index >= 0; index--) {
    if (pendingAppends[index]!.campaignId === campaignId) pendingAppends.splice(index, 1);
  }
  for (const item of activePlan) {
    if (item.campaignId === campaignId && (item.status === "pending" || item.status === "sending")) {
      item.status = "failed"; item.errorKind = "blocked"; item.error = error;
    }
  }
  const runtime = campaignRuntime.get(campaignId);
  if (runtime) patchCampaignRuntime(campaignId, {
    isRunning: false, currentCompany: null, delaySeconds: 0, delayUntil: null, delayReason: null,
  });
  refreshCampaignRuntime(campaignId);
  const remaining = db.select({ id: sendQueue.id }).from(sendQueue)
    .where(and(eq(sendQueue.mode, currentQueueMode()), inArray(sendQueue.status, ["pending", "sending"]))).all().length;
  if (remaining === 0) cancelSend();
  else push(EVENTS.SEND_PROGRESS, state);
  Log.info("send.cancelCampaign", `任务 ${campaignId} 队列已取消 ${rows.length} 组；剩余 ${remaining} 组`);
  return okResult({ cancelled: rows.length });
}
/** 预览模板渲染效果（用第一个联系人；签名随账号，预览不含） */
export function previewTemplate(template: SendTemplate): Result<{ subject: string; body: string }> {
  const first = getDb().select().from(contacts).limit(1).get();
  if (!first) return failResult("没有联系人可预览");
  return okResult({
    subject: renderTemplate(template.subject, first),
    body: renderTemplate(template.body, first),
  });
}

export function getSendStatus(): Result<SendStatus> { hydrateStateFromDb(); return okResult({ ...state }); }

/** 返回所有队列项（展示用精简投影），内存优先 → DB 兜底（重启后恢复）。
 *  刻意剔除 tplBody/contactVars：正文模板每组数 KB，队列页不显示它 ——
 *  123 组全量每 3s 走一遍 IPC 会让队列页进卡、滚动掉帧（发送用的正文引擎内部自持，不走这里）。 */
export function getQueueItems(): Result<Array<Omit<SendItem, "tplBody" | "contactVars"> & { accountEmail?: string }>> {
  // 内存优先
  let items: Array<Omit<SendItem, "tplBody" | "contactVars"> & { accountEmail?: string }> = [];
  const accounts = getDb().select().from(emailAccounts).all();
  const emailMap = new Map(accounts.map(a => [a.id, a.email]));
  for (const [aid, q] of queues) {
    for (const item of q) {
      if ((item.mode ?? "live") !== currentQueueMode()) continue;
      items.push({
        id: item.id, companyName: item.companyName, companyId: item.companyId,
        recipients: item.recipients, accountId: item.accountId,
        subject: item.subject, tplName: item.tplName,
        country: item.country, language: item.language,
        status: item.status, error: item.error, sentAt: item.sentAt,
        seq: item.seq, cc: item.cc, sendMode: item.sendMode, centerScope: item.centerScope, campaignId: item.campaignId, errorKind: item.errorKind,
        accountEmail: emailMap.get(aid) || `#${aid}`,
      });
    }
  }
  // 按原始队列顺序排序（跨账号交错，与发送顺序一致）
  items.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (items.length > 0) return okResult(items);

  // DB 兜底（重启后）
  try {
    const rows = getDb().select().from(sendQueue).where(eq(sendQueue.mode, currentQueueMode())).orderBy(
      // ponytail: raw order by — created_at 字符串可排序
      dsql`${sendQueue.createdAt} ASC`
    ).all();
    // 修正：sending → pending（进程已死，不可能还在发送中）
    for (const r of rows) {
      if (r.status === "sending") {
        const center = persistedScope(r.contactVars) || (() => { try { return JSON.parse(r.recipients).some((rc: SendItem['recipients'][number]) => rc.centerReference); } catch { return false; } })();
        const patch = center ? { status: 'failed', errorKind: 'blocked', error: '发送结果未确认，请核实后重新安排' } : { status: 'pending' };
        getDb().update(sendQueue).set(patch).where(eq(sendQueue.id, r.id)).run();
        Object.assign(r, patch); saveDatabase();
      }
    }
    items = rows.map(r => ({
      id: r.id, companyName: r.companyName || "", companyId: r.companyId || 0, centerScope: persistedScope(r.contactVars), campaignId: r.campaignId || undefined, errorKind: (r.errorKind as SendItem["errorKind"]) || undefined,
      recipients: (() => { try { return JSON.parse(r.recipients); } catch { return []; } })(),
      accountId: r.accountId, accountEmail: r.accountEmail || emailMap.get(r.accountId) || "",
      subject: r.subject || "",
      tplName: r.tplName || undefined,
      country: r.country || undefined, language: r.language || undefined,
      status: r.status === "sending" ? "pending" : (r.status as SendItem["status"]),
      error: r.error || undefined, sentAt: r.sentAt || undefined,
      cc: r.cc || undefined,
      sendMode: (r.sendMode as "individual" | "bcc") || "bcc",
    }));
    return okResult(items);
  } catch (err) {
    Log.warn("send.getQueue", `从 DB 读取队列失败: ${err instanceof Error ? err.message : String(err)}`);
    return okResult([]);
  }
}

/** 恢复中断的批次 — 从 DB 加载 pending 项，重建内存队列（与 startQueue 共享配额纪律） */
export function resumeQueue(request?: string | ResumeSendQueueRequest): Result<ResumeSendQueueResult> {
  if (state.isRunning) return failResult("已有发送任务运行中");

  try {
    const requestedBatchId = typeof request === "string" ? request : request?.batchId?.trim();
    const requestedCampaignId = typeof request === "object" ? request?.campaignId?.trim() : undefined;
    const scopeFilters = [eq(sendQueue.mode, currentQueueMode())];
    if (requestedBatchId) scopeFilters.push(eq(sendQueue.batchId, requestedBatchId));
    if (requestedCampaignId) scopeFilters.push(eq(sendQueue.campaignId, requestedCampaignId));
    const rows = getDb().select().from(sendQueue)
      .where(and(eq(sendQueue.status, "pending"), ...scopeFilters))
      .orderBy(dsql`${sendQueue.createdAt} ASC`)
      .all();

    if (rows.length === 0) return failResult("没有待恢复的发送项");

    const accounts = selectableAccounts();
    if (accounts.length === 0) return failResult(activeAccountCount() > 0
      ? "所有启用账号都在发信熔断中（服务商反垃圾/限流拦截或连续失败）——到设置页账号卡点「解除熔断」，或等 24 小时自动过期"
      : "没有可用的发件账号");

    // 配额守卫 — 与 startQueue 同一条门（否则中断批次次日恢复会直接突破当日限额）
    const qCheck = checkQuota();
    if (!qCheck.ok) return failResult(qCheck.reason || "已达全局发信限额");

    const resumedBatchId = rows[0]!.batchId || nanoid();

    const items: SendItem[] = [];
    for (const r of rows) {
      const recipients = (() => { try { return JSON.parse(r.recipients); } catch { return []; } })();
      const contactVars = (() => { try { return JSON.parse(r.contactVars || "{}"); } catch { return {}; } })();
      items.push({
        id: r.id, companyName: r.companyName || "", companyId: r.companyId || 0, centerScope: persistedScope(r.contactVars), campaignId: r.campaignId || undefined, errorKind: (r.errorKind as SendItem["errorKind"]) || undefined,
        recipients, accountId: r.accountId,
        subject: r.subject || "", tplBody: r.tplBody || "", contactVars,
        tplName: r.tplName || undefined,
        country: r.country || undefined, language: r.language || undefined,
        status: "pending",
        error: r.error || undefined, sentAt: r.sentAt || undefined,
        cc: r.cc || undefined,   // 恢复队列时必须带回，否则用户点「开始发送」抄送就没了
        sendMode: (r.sendMode as "individual" | "bcc") || "bcc",  // 同上：单发/合并语义随行恢复，不能丢
      });
    }

    // 排序重建（不换人发）：落库行已带入队时定下的账号 — 账号仍在可用池的组原样恢复
    // （亲和关系随行保留）；账号熔断中的组跳过本轮回（保持 pending，解除后可再恢复）；
    // 只有账号已停用/删除的组才改派轮换池。公司交错仍管发送顺序（防"账号1连发完→账号2"）。
    const shuffled = interleaveCompanies(items);
    const rotIds = accounts.map(a => a.id);
    const poolIds = new Set(rotIds);
    const fusedIds = circuitAccountIds();
    const rebuilt: Array<SendItem & { seq: number }> = [];
    let rot = 0;
    let fusedSkipped = 0;
    for (const it of shuffled) {
      if (poolIds.has(it.accountId)) { rebuilt.push({ ...it, seq: rebuilt.length }); continue; }
      if (fusedIds.has(it.accountId)) { fusedSkipped++; continue; } // 不换人发：熔断组挂起待下轮
      rebuilt.push({ ...it, accountId: rotIds.length > 0 ? rotateAccountId(rot++, rotIds) : it.accountId, seq: rebuilt.length });
    }
    if (fusedSkipped > 0) Log.info("send.affinity", `恢复批次: ${fusedSkipped} 组的历史发信账号熔断中，本轮挂起（不换人发）`);
    if (rebuilt.length === 0) {
      return failResult("待恢复的组都在熔断账号上（不换人发，不改派）——到设置页解除熔断后再恢复");
    }

    // 限额裁剪（按封数，整组保留，createdAt 顺序）
    const { kept, keptCount, dropped } = trimByBudget(rebuilt, qCheck.remaining);
    if (dropped > 0) {
      Log.warn("send.quota", `恢复批次裁剪: ${rebuilt.length} 组 → ${kept.length} 组`);
      const keptIds = new Set(kept.map(k => k.id));
      for (const it of rebuilt) {
        if (!keptIds.has(it.id)) {
          it.status = "failed"; it.error = "已达今日限额，本组未恢复";
          try { getDb().update(sendQueue).set({ status: "failed", error: it.error }).where(eq(sendQueue.id, it.id)).run(); } catch { /* */ }
        }
      }
    }

    queues = new Map();
    abortFlag = false;
    for (const it of kept) {
      if (!queues.has(it.accountId)) queues.set(it.accountId, []);
      queues.get(it.accountId)!.push(it);
    }

    const totalItems = rows.length;
    const scopedRows = getDb().select().from(sendQueue).where(and(...scopeFilters)).all();
    const sentCount = scopedRows.filter(row => row.status === "sent").length;
    const failedCount = scopedRows.filter(row => row.status === "failed").length;

    stateHydrated = true;   // 恢复的批次接管状态后，重启水合不得再回头覆盖
    state = {
      batchId: resumedBatchId, totalItems: totalItems + sentCount + failedCount,
      sentCount, failedCount,
      isPaused: false, isRunning: true, currentItem: null, delaySeconds: 0, delayUntil: null, delayReason: null,
      pausedReason: null, campaigns: [],
      accountStats: accounts.map(a => {
        const total = queues.get(a.id)?.length || 0;
        return { accountId: a.id, email: a.email, sent: 0, failed: 0, total, isCircuitOpen: false };
      }),
    };

    Log.info("send.resume", `恢复批次 ${resumedBatchId}: ${kept.length} 待发送, ${sentCount} 已完成`);
    saveRunningBatch(resumedBatchId);   // 恢复续跑同样视为"运行中"：再次退出/崩溃后仍可自动续跑
    void runBatchLoop();
    return okResult({ batchId: resumedBatchId, queued: kept.length, queuedCount: keptCount, dropped });
  } catch (err) {
    Log.error("send.resumeQueue", err instanceof Error ? err.message : String(err));
    return failResult("恢复队列失败: " + (err instanceof Error ? err.message : String(err)));
  }
}

export function cleanupSendEngine() {
  loopGen++; // Account shutdown invalidates old asynchronous callbacks.
  state.isRunning = false; abortFlag = true;
  if (delayTimer) clearTimeout(delayTimer); Log.info("send.cleanup", "引擎已清理");
}
