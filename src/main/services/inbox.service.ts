import { htmlToText } from "../core/html-text";
import { INBOX_FETCH_PHASES, INBOX_LIST_LIMITS, INBOX_SYNC_PHASES, normalizeInboxSubject, type InboxConversationState, type InboxConversationStateBatchRequest, type InboxConversationStateBatchResult, type InboxFetchPhase, type InboxFolderConfirmRequest, type InboxFolderSuggestionRequest, type InboxHistoryRequest, type InboxLabel, type InboxLabelDeleteRequest, type InboxLabelSaveRequest, type InboxListPage, type InboxListRequest, type InboxMessageLabelsRequest, type InboxMessagesLabelsBatchRequest, type InboxMessagesPinBatchRequest, type InboxPinMessageRequest, type InboxReadStateRequest, type InboxSummary, type InboxSummaryCount, type InboxSummaryRequest, type InboxSyncAccountState, type InboxSyncSnapshot, type InboxTaskRef, type InboxTodoBatchRequest, type InboxTodoBatchResult, type InboxTodoState, type InboxTodoStateRequest, type InboxTodoStateResult } from "../../shared/inbox";
import { INBOX_FOLDER, INBOX_HISTORY_MONTHS_DEFAULT, INBOX_HISTORY_MONTHS_MAX, INBOX_HISTORY_MONTHS_MIN, INBOX_INITIAL_HISTORY_DAYS } from "../core/inbox-fetch";
import { getDb } from "../db";
import { inboxMessages, inboxBounceMatches, inboxLabels, inboxMessageLabels, type InboxMessageRow, type InsertInboxMessageRow } from "../db/schema/inbox";
import { emailAccounts } from "../db/schema/accounts";
import { contacts, type ContactRow } from "../db/schema/contacts";
import { companies } from "../db/schema/companies";
import { interactions } from "../db/schema/interactions";
import { crmStages, crmRelations } from "../db/schema/crm";
import { and, eq, gt, inArray, lt, or, desc, sql, type SQL } from "drizzle-orm";
import { okResult, failResult, type Result } from "../errors";
import { Log } from "../logger";
import { EVENTS } from "../events";
import { saveDatabase, getRawDb } from "../db";
import { updateContactStatus, markAsBounced, deleteContactCascade, removeCompanyIfOrphan } from "./contact.service";
import { nudge as nudgeSuggestions } from "./suggestion-bus";
import { wakeAssistant } from "./assistant-bus";
import { enrichMatchedMail } from "./enrichment.service";
import { indexEmailBody } from "./search.service";
// 发信受阻熔断（规范 docs/sender-block-circuit-spec.md）：本模块只做「改道」，窗口计数与熔断落在服务里
// （sender-block.service 不静态引本模块，无环）
import { detectSenderBlockSignal, recordSenderBlock } from "./sender-block.service";
import * as path from "path";
import * as fs from "fs";
import { DB_PATH, loadConfig, DEFAULT_INBOX_RETENTION_MB, MIN_INBOX_RETENTION_MB, MAX_INBOX_RETENTION_MB } from "../config";
import { readMailboxSnapshot, readMailboxSnapshots, latestMailboxId, MAILBOX_RECONCILE_MAX, type MailboxSnapshotQuery } from '../adapters/inbox-center-contact.adapter';
import { matchCenterMailboxMessage, type InboxCenterContactPort, type CenterMailboxMatchOptions } from './inbox-center-contact.service';
import { centerContactDisplayStatus } from '../../shared/online-crm';
import { latestInboxClassificationChange, recordInboxClassificationChange, replayInboxClassificationChanges } from './inbox-classification.service';
import { listInboxAnalysisViews } from './inbox-analysis.service';
import { listInboxQuoteCards } from '../core/inquiry-quote-storage';
import { hasMailBodyDecodingDamage } from '../../shared/mail-body-quality';

const PENDING_SEEN_BATCH = 300;
const ANALYSIS_BODY_PREFIX_BYTES = 1_000_000;
const BODY_TEXT_LIMIT_CHARS = 500_000;
const INBOX_READ_STATE_BATCH_MAX = 5000;
const INBOX_FOLDER_COLORS = ['#2563eb', '#0f766e', '#9a6700', '#c2413b', '#7c3aed', '#475569'] as const;
const EMAIL_ADDRESS_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

let inboxCenterContactPort: InboxCenterContactPort | null = null;
/** Center references use their own port and never enter the legacy SQLite contact FK columns. */
export function setInboxCenterContactPort(port: InboxCenterContactPort | null): void { inboxCenterContactPort = port; }
/** Resolve the center contact/message key needed to complete a mail-created follow-up task. */
export function getInboxTaskRef(messageId: number): Result<InboxTaskRef> {
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return failResult('邮件 ID 无效');
  const port = inboxCenterContactPort;
  const context = port?.context();
  if (!port?.getLinks || !context) return failResult('中心联系人匹配尚未就绪');
  const links = port.getLinks(context, messageId);
  const link = links.find(item => item.role === 'primary' || item.role === 'bounce') ?? links[0];
  if (!link?.customerId || !Number.isSafeInteger(link.contactId) || link.contactId <= 0 || !link.messageKey) {
    return failResult('这封邮件还没有匹配到中心联系人');
  }
  const row = getRawDb().prepare(`SELECT m.subject AS subject,a.next_action AS nextAction
    FROM inbox_messages m LEFT JOIN inbox_mail_analyses a ON a.message_id=m.id WHERE m.id=?`)
    .get(messageId) as { subject?: string | null; nextAction?: string | null } | undefined;
  const subject = String(row?.subject ?? '').trim();
  const title = (String(row?.nextAction ?? '').trim() || `处理邮件：${subject || '客户邮件'}`).slice(0, 500);
  return okResult({
    customerId: link.customerId,
    contactId: link.contactId,
    messageKey: link.messageKey,
    messageKeys: [...new Set(links.map(item => item.messageKey).filter((value): value is string => typeof value === 'string' && value.length > 0))],
    threadKey: normalizeInboxSubject(subject),
    title,
  });
}
export function latestInboundMessageIdForEmail(email: string): number | null {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;
  try {
    const row = getRawDb().prepare(`SELECT id FROM inbox_messages
      WHERE lower(from_email)=? AND classification<>'sent' ORDER BY received_at DESC,id DESC LIMIT 1`).get(normalized) as { id?: number } | undefined;
    return Number.isSafeInteger(row?.id) && Number(row?.id) > 0 ? Number(row?.id) : null;
  } catch {
    return null;
  }
}
export async function replayInboxCenterClassificationChanges(): Promise<Result<void>> {
  return inboxCenterContactPort ? replayInboxClassificationChanges(inboxCenterContactPort) : okResult(undefined);
}
export function isInboxCenterContactConfigured(): boolean { return inboxCenterContactPort !== null; }
export function inboxCenterScope(): string | null {
  const context = inboxCenterContactPort?.context();
  return context ? JSON.stringify([context.baseUrl, context.userId]) : null;
}
export async function listInboxCenterMatchContacts() {
  const port = inboxCenterContactPort;
  if (!port) return null;
  const context = port.context();
  if (!context) return failResult('当前账号无法读取中心联系人');
  if (!port.contacts) return failResult('中心联系人匹配接口未配置');
  try {
    const rows = await port.contacts(context);
    const current = port.context();
    if (current?.userId !== context.userId || current.baseUrl !== context.baseUrl) return failResult('账号已切换');
    return okResult(rows.map(row => ({
      id: row.contactId, email: row.email || '', companyName: row.companyName,
      centerReference: { contactId: row.contactId, customerId: row.customerId },
      contactVersion: row.contactVersion, canDelete: row.canDelete, status: centerContactDisplayStatus(row), tags: JSON.stringify(row.relationshipStage?row.relationshipStage==='cold'?[]:[row.relationshipStage]:row.tags),
    })));
  } catch (error) {
    Log.error('inbox.centerMatch', '中心联系人匹配列表读取失败', error instanceof Error ? error.stack : undefined);
    return failResult(error instanceof Error ? error.message : String(error));
  }
}
export async function syncInboxCenterMessage(id: number, options: CenterMailboxMatchOptions = {}): Promise<Result<{ matched: number; classification: string }>> {
  const port = inboxCenterContactPort;
  if (!port) return okResult({ matched: 0, classification: 'other' });
  const context = port.context();
  if (!context) return failResult('当前账号无法建立中心邮件关联');
  try {
    const source = readMailboxSnapshot(id);
    if (!source) return failResult('邮件不存在');
    const manualChange = latestInboxClassificationChange(port, id);
    const result = await matchCenterMailboxMessage(port, source, {
      isSenderBlock: text => !!detectSenderBlockSignal(text), ...options,
      ...(manualChange ? { classify: undefined, associationOnly: true } : {}),
    });
    const current = port.context();
    if (current?.userId !== context?.userId || current?.baseUrl !== context?.baseUrl) return failResult('账号已切换，邮件关联已停止');
    if (!result.success) Log.warn('inbox.centerMatch', `中心邮件关联未完成 id=${id}: ${result.error}`);
    else if (result.data.matched > 0 && result.data.classification !== source.classification
      && latestInboxClassificationChange(port, id) === manualChange
      && getDb().select({ classification: inboxMessages.classification }).from(inboxMessages).where(eq(inboxMessages.id, id)).get()?.classification === source.classification) {
      getDb().update(inboxMessages).set({ classification: result.data.classification }).where(eq(inboxMessages.id, id)).run();
      saveDatabase();
    }
    if (result.success) {
      const latest = getDb().select({ classification: inboxMessages.classification }).from(inboxMessages).where(eq(inboxMessages.id, id)).get();
      if (latest?.classification) return okResult({ ...result.data, classification: latest.classification });
    }
    return result;
  } catch (error) {
    Log.error('inbox.centerMatch', `中心邮件关联失败 id=${id}`, error instanceof Error ? error.stack : undefined);
    return failResult(error instanceof Error ? error.message : String(error));
  }
}
/** Bounded cursor: import/startup may continue pages, failures retain the last successful position. */
export async function reconcileInboxCenterContacts(input: MailboxSnapshotQuery = {}): Promise<Result<{ processed: number; nextAfterId: number; hasMore: boolean }>> {
  if (input.afterId !== undefined && (!Number.isSafeInteger(input.afterId) || input.afterId < 0)) return failResult('无效的邮件补挂游标');
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > MAILBOX_RECONCILE_MAX)) return failResult('无效的邮件补挂数量');
  if (input.accountId !== undefined && (!Number.isSafeInteger(input.accountId) || input.accountId <= 0)) return failResult('无效的邮箱账号');
  if (!inboxCenterContactPort) return okResult({ processed: 0, nextAfterId: input.afterId ?? 0, hasMore: false });
  if (!inboxCenterContactPort.context()) return failResult('当前账号无法补挂中心邮件');
  try {
    const page = readMailboxSnapshots(input);
    let processed = 0;
    for (const row of page.items) {
      const text = row.classification === 'bounce' ? readLocalBodyHtml(row.id) || row.bodyPreview || '' : undefined;
      const result = await syncInboxCenterMessage(row.id, { bounceText: text, classify });
      if (!result.success) return failResult(result.error);
      processed++;
    }
    return okResult({ processed, nextAfterId: page.nextAfterId, hasMore: page.hasMore });
  } catch (error) {
    Log.error('inbox.centerReconcile', '中心历史邮件补挂失败', error instanceof Error ? error.stack : undefined);
    return failResult(error instanceof Error ? error.message : String(error));
  }
}

let inboxNetworkAllowed: () => boolean = () => true;
/** Main-process identity/connectivity authority; defaults preserve standalone service tests. */
export function setInboxNetworkAllowed(reader: () => boolean): void { inboxNetworkAllowed = reader; }

// ── 已删除集持久化（防重取，参照旧 PE inbox-deleted.json）──

const deletedFilePath = () => path.join(path.dirname(DB_PATH), "inbox-deleted.json");
const MAX_DELETED_KEYS = 2000;

// 内存缓存：isDeleted 在拉取循环里逐封调用，若每次读盘+JSON.parse 整个文件会卡（量一大几千次 IO）
let _deletedCache: Set<string> | null = null;
let _deletedCachePath = '';

function _readDeleted(): Set<string> {
  const file=deletedFilePath();
  if(_deletedCachePath!==file){_deletedCache=null;_deletedCachePath=file;}
  if (_deletedCache) return _deletedCache;
  try {
    if (fs.existsSync(file)) {
      _deletedCache = new Set(JSON.parse(fs.readFileSync(file, "utf-8")));
    }
  } catch { /* 文件损坏 → 空集 */ }
  if (!_deletedCache) _deletedCache = new Set();
  return _deletedCache;
}

function _writeDeleted(set: Set<string>): void {
  const file=deletedFilePath();
  _deletedCache = set;
  _deletedCachePath = file;
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...set].slice(-MAX_DELETED_KEYS)));
  } catch (error) { Log.error('inbox.deleted', '已删除邮件索引保存失败', error instanceof Error ? error.stack : undefined); }
}

/** 检查指定 key 是否已被删除 */
export function isDeleted(key: string): boolean {
  return _readDeleted().has(key);
}

// ── 分类关键词（移植自旧 PE inbox-service.js）──

// ponytail: 关键词从旧 PE inbox-keywords.json 同步，覆盖 25+ 语言
const KEYWORDS = {
  auto_reply: [
    "automatic reply","auto-reply","auto reply","out of office","out of the office",
    "vacation","vacaciones","feriado","holiday notice","ooo -","[ooo]","ausente",
    "ausência","fuera de la oficina","fora do escritório","respuesta automática",
    "resposta automática","away from office","no estaré","estare ausente","estoy fuera",
    "licença maternidade","maternity leave","acceso limitado","automaattinen vastaus",
    "自動返信","자동 응답","부재중","автоответ","вне офиса","отпуск",
    "otomatik yanıt","ofis dışında","izinli","رد تلقائي","خارج المكتب","إجازة",
    "trả lời tự động","vắng mặt","nghỉ phép","ไม่อยู่ที่ทำงาน","ตอบกลับอัตโนมัติ",
    "स्वचालित उत्तर","कार्यालय से बाहर","balasan otomatis","di luar kantor",
    "abwesenheitsnotiz","abwesend","urlaub","réponse automatique",
    "automatische antwort","automatisch antwoord","risposta automatica",
    "assenza","fuori sede","en vacances","estou de férias","estaré de vuelta",
    "自动回复","休假",
  ],
  bounce_subject: [
    "undelivered","returned mail","delivery failure","mail delivery failed",
    "returned to sender","message could not be delivered","delivery status notification",
    "failure notice","mail system","address rejected","user unknown","mailbox full",
    "not found","does not exist","non remis","nicht zugestellt","no se pudo entregar",
    "退信","退回","退件","系统退信","投递失败","发送失败",
    "undeliverable","permanent failure","message undelivered",
    "warning: message","delayed delivery","delivery incomplete","rejected mail",
  ],
  bounce_senders: [
    "mailer-daemon","postmaster","mail delivery subsystem","mailadmin@","mailer@",
  ],
  bounce_body: [
    "address rejected","user unknown","mailbox not found","no such user",
    "invalid recipient","mailbox unavailable","does not like recipient",
    "not accepting mail","unrouteable address","recipient rejected","status: 5",
    "over quota","mailbox exceeded","message blocked","smtp error",
    "delivery failed permanently","unable to deliver","recipient unknown",
    "couldn't be delivered","couldn't deliver to","weren't found at",
    "unknown to address","the following recipients","action required",
    "recipients weren't found",
  ],
  bounce_left: [
    "no longer","has left","left the company","no longer with",
    "is no longer at","no longer works","不再该公司","已离职","no longer employed",
  ],
  reply_prefix: ["re:","resp:","rv:","ref:","回复:","答复:","转发:","fw:","fwd:"],
  inquiry: [
    "solicitud","consulta","cotización","cotizacion","información","info.",
    "request for quote","rfq","presupuesto","orçamento","budget request",
    "shipping quote","freight quote","logistics inquiry","cargo quote","transport quote",
  ],
} as const;

// ── 分类方法 ──

export type { InboxMessageRow } from "../db/schema/inbox";
export type Classification = "replied" | "bounce" | "autoreply" | "other" | "sent";

/** 退信判定所需的「投递报告结构证据」：正文必须真长得像 NDR，避免误伤正常商务邮件 */
const NDR_MARKERS = [
  "reporting-mta", "final-recipient", "diagnostic-code", "original-recipient",
  "delivery to the following recipient", "failed to deliver", "delivery has failed",
  "以下收件人", "投递失败", "退信", "无法送达",
];
/** SMTP 协议码：`smtp; 550`、`status: 5.1.1`、`550 5.1.1` 这类明确形态 */
const SMTP_CODE_RE = /(smtp;\s*5\d{2}|status:\s*5\d{2}[\d.\-]*|\b5\d{2}\s+[2345]\.\d\.\d)/i;

/** 我方邮箱域名（同事/公司内部往来绝不判退信）。60 秒缓存，逐封分类不重复查库。 */
let _internalDomains: string[] | null = null;
let _internalAt = 0;
export function internalDomains(): string[] {
  if (_internalDomains && Date.now() - _internalAt < 60_000) return _internalDomains;
  _internalAt = Date.now();
  try {
    const rows = getDb().select({ email: emailAccounts.email }).from(emailAccounts).all();
    _internalDomains = [...new Set(rows
      .map(r => (r.email.split("@")[1] || "").trim().toLowerCase())
      .filter(d => d.includes(".")))];
  } catch { _internalDomains = []; }
  return _internalDomains;
}

export function classify(
  subject: string | null, from: string | null, bodyText: string | null,
  hasContactMatch = false, isCcOnly = false,
): Classification {
  const s = (subject || "").toLowerCase();
  const f = (from || "").toLowerCase();
  const b = (bodyText || "").toLowerCase().slice(0, 500);

  const domain = f.split("@")[1] || "";
  if (domain && internalDomains().includes(domain)) {
    // 我方域名来信（同事转发的报价、内部系统通知）：不判退信也不判自动回复
    if (KEYWORDS.reply_prefix.some(k => s.startsWith(k))) return "replied";
    return hasContactMatch ? "replied" : "other";
  }

  // 0. 自动回复优先（可能也带 Re:）
  if (KEYWORDS.auto_reply.some(k => s.includes(k) || b.includes(k))) return "autoreply";

  // 1. 退信检测——要硬证据。曾有 `/\b5\d{2}\b/` 这种裸数字规则：运价「545 / 580 /
  //    5 天免箱期」直接被判定退信，还据此建议用户「对方邮箱失效，改电话联系同事」。
  //    现在必须满足：主题命中退信短语 / 发件人是退信机器 / 有 SMTP 协议码 /
  //    （正文命中退信词 且 有 NDR 结构字段）。
  const strongSubject = KEYWORDS.bounce_subject.some(k => s.includes(k));
  const daemonSender = KEYWORDS.bounce_senders.some(k => f.includes(k));
  const protocolCode = SMTP_CODE_RE.test(b);
  const bodyWithStructure =
    (KEYWORDS.bounce_body.some(k => b.includes(k)) || KEYWORDS.bounce_left.some(k => b.includes(k)))
    && NDR_MARKERS.some(k => b.includes(k));
  if (strongSubject || daemonSender || protocolCode || bodyWithStructure) return "bounce";

  // 2. 仅被抄送 → 不算回复（不触发联系人状态「已回复」）
  if (isCcOnly) return "other";

  // 3. 回复
  if (KEYWORDS.reply_prefix.some(k => s.startsWith(k))) return "replied";
  if (KEYWORDS.inquiry.some(k => s.includes(k) || b.includes(k))) return "replied";

  // 4. 匹配到已知联系人 → 升级为 replied
  if (hasContactMatch) return "replied";

  return "other";
}

// ── 联系人匹配 ──

export function matchContact(email: string): ContactRow | null {
  const needle = (email || "").toLowerCase().trim();
  if (!needle) return null;
  const row = getDb().select().from(contacts)
    .where(sql`lower(${contacts.email}) = ${needle}`)
    .get();
  return row || null;
}

export function matchExternalContact(email: string): ContactRow | null {
  const domain = (email || '').trim().toLowerCase().split('@')[1] || '';
  return domain && internalDomains().includes(domain) ? null : matchContact(email);
}

/** 匹配一组邮箱到联系人，返回逗号分隔的联系人 id（去重）。用于 to/cc 关联多个联系人。 */
export function matchContactIds(emails: string[], externalOnly = false): string {
  const ids = new Set<number>();
  for (const e of emails) {
    const c = externalOnly ? matchExternalContact(e) : matchContact(e);
    if (c) ids.add(c.id);
  }
  return [...ids].join(",");
}

// 存量邮件即时回填已抽到 inbox-link.ts（contact.service 也要调，放这里会与
// inbox.service ↔ contact.service 现有依赖成环）。

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

/** 系统地址关键词 — 退信里必然出现但绝不是被退联系人 */
const SYS_ADDR_KEYWORDS = ["no-reply", "noreply", "mailer-daemon", "postmaster", "mailadmin", "mailsupport", "aliyun.com"];

/** 我方发信域名 — 退信正文里大量出现（原信头被引用），不排除会捞错 */
function myDomains(): string[] {
  return getDb().select({ email: emailAccounts.email }).from(emailAccounts).all()
    .map(a => (a.email || "").toLowerCase().split("@")[1] || "")
    .filter(Boolean);
}

/** 从退信原文提取**全部**「被退」联系人 id（去重、上限 50）。规范 docs/bounce-multi-match-spec.md §2。
 *  优先级链每层有任一命中即收：① DSN 标准头（RFC 3464——群发退信会列多个失败收件人，
 *  X-Failed-Recipients 可一行逗号多址或多行重复）→ ② 正文自然语言模式全收 → ③ 全文兜底。
 *  传完整 raw source 效果最好（DSN 段在里面）；只有 HTML 正文时自动降级走后两级。 */
export function extractBouncedContacts(text: string): number[] {
  const excl = [...SYS_ADDR_KEYWORDS, ...myDomains()];
  const seen = new Set<number>();
  const picked: number[] = [];
  const pick = (addr: string | undefined | null): void => {
    if (!addr || picked.length >= 50) return;
    const e = addr.toLowerCase().trim().replace(/[;,<>'")\]]/g, "");
    if (!e.includes("@") || excl.some(d => e.includes(d))) return;
    const c = matchContact(e);
    if (!c || seen.has(c.id)) return;
    seen.add(c.id);
    picked.push(c.id);
  };

  // ① DSN 标准头：整行捕获后按逗号/分号拆址（一行多址很常见）
  for (const m of text.matchAll(/(?:X-Failed-Recipients|Final-Recipient|Original-Recipient):\s*(?:rfc822;)?([^\r\n]+)/gi)) {
    for (const addr of (m[1] || "").split(/[,;]/)) pick(addr);
  }
  if (picked.length) return picked;

  // ② 正文模式 — 没有 DSN 段时，退信服务用自然语言写明被退地址。
  // 每条模式捕获「地址所在的一整段」再用邮箱正则展开（群发退信常把多个失败地址写在同一句里）
  const flat = text.replace(/\s+/g, " ");
  const pickSegment = (seg: string | undefined): void => {
    for (const em of (seg || "").match(EMAIL_RE) || []) pick(em);
  };
  for (const re of [
    /could not be delivered to\s+([^\r\n]{0,400})/gi,
    /following recipients?[^:]*:\s*([^\r\n]{0,400})/gi,
    /<(\S+@\S+)>[^<]{0,60}?(?:failed|rejected|bounced|undeliverable)/gi,
    /收(?:件|信)人?\s*(?:邮件)?地址[：:]\s*([^\r\n]{0,200})/g,
    /(?:无法(?:送达|投递)|退信|拒收)\s*[^\r\n]{0,60}?((?:[\w.+-]+@[\w.-]+\.\w+)(?:[，,、;；\s]+[\w.+-]+@[\w.-]+\.\w+)*)/g,
  ]) {
    for (const m of flat.matchAll(re)) pickSegment(m[1]);
  }
  if (picked.length) return picked;

  // ③ 兜底：全文扫邮箱，排除系统/我方域名后收所有能匹配到联系人的
  for (const em of text.match(EMAIL_RE) || []) pick(em);
  return picked;
}

/** 兼容旧单值语义：第一个被退人（写 inbox_messages.matched_contact_id 单列用） */
export function extractBouncedContact(text: string): number | null {
  return extractBouncedContacts(text)[0] ?? null;
}

/** ── 发信受阻通知改道（规范 docs/sender-block-circuit-spec.md §2/§4）──
 *  服务商把我们的内容/发信频率拦下（反垃圾/限流/信誉黑名单）时，SMTP 那一步是成功的，
 *  发送引擎的失败计数永远不沾（实测两账号 consecutive_fails=0、circuit_open_at=null，而 30 分钟内 8 封同族通知）。
 *  这里把这类通知从「收件人硬退信」链路里摘出来：记到发信账号头上（累计到阈值熔断 + 暂停整批），
 *  联系人状态、退信事件、发信任务止损一概不动。命中判据返回 true。
 *  幂等：同一封通知（messageId）被抓取到、被点开正文多次只记一次。 */
function routeSenderBlockNotice(
  accountId: number, messageId: string | null, receivedAt: string | null | undefined, text: string | null | undefined,
): boolean {
  const signal = detectSenderBlockSignal(text);
  if (!signal) return false;
  try {
    const r = recordSenderBlock({ accountId, messageId, occurredAt: receivedAt ?? null, signal });
    if (r.tripped) {
      Log.warn("inbox.senderBlock", `${r.email}: 30 分钟内 ${r.windowCount} 封服务商拦截通知 → 已熔断该账号并暂停整批发信`);
    } else if (r.counted) {
      Log.info("inbox.senderBlock", `${r.email}: 记 1 封发信受阻通知（${signal.code}），30 分钟累计 ${r.windowCount} 封`);
    }
  } catch (err) {
    Log.error("inbox.senderBlock", `记录发信受阻通知失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  return true;
}

/** ── 退信匹配写链（规范 §3）：一次调用干齐"这封退信 ↔ 这些被退人"的全部副作用 ──
 *  幂等写关联表 → 单列空则补第一个（兼容旧读取）→ 每个新加入者标记退信 + 补一条 bounced 事件。
 *  返回本次新增的联系人 id（旧链只处理一个人，全员在这一步一次覆盖）。不 saveDatabase，由调用方统一落盘。 */
export function recordBounceMatches(msgId: number, cids: number[]): number[] {
  const uniq = [...new Set(cids)].filter(x => Number.isInteger(x) && x > 0);
  if (!uniq.length) return [];
  const db = getDb();
  const msg = db.select().from(inboxMessages).where(eq(inboxMessages.id, msgId)).get();
  if (!msg) return [];
  const already = new Set(db.select({ contactId: inboxBounceMatches.contactId }).from(inboxBounceMatches)
    .where(eq(inboxBounceMatches.messageId, msgId)).all().map(r => r.contactId));
  const fresh = uniq.filter(cid => !already.has(cid));
  for (const cid of fresh) db.insert(inboxBounceMatches).values({ messageId: msgId, contactId: cid }).run();
  if (msg.matchedContactId == null) {
    db.update(inboxMessages).set({ matchedContactId: uniq[0] }).where(eq(inboxMessages.id, msgId)).run();
  }
  for (const cid of fresh) {
    markAsBounced(cid);
    db.insert(interactions).values({
      contactId: cid, type: "bounced", direction: "inbound",
      subject: msg.subject, bodyPreview: (msg.bodyPreview || "").slice(0, 500),
      messageId: msg.messageId, accountId: msg.accountId, createdAt: msg.receivedAt,
    }).run();
  }
  return fresh;
}

// ── 抓取器状态 ──

const SEEN_UIDS = new Set<string>();
let fetchInterval: ReturnType<typeof setInterval> | null = null;
/** 同一账号的抓取必须跨调用互斥：IDLE、定时和手动抓取可能同时触发。 */
const fetchingAccountIds = new Set<number>();

/** IMAP fetch 函数，由 transport 层注入 */
let imapFetchFn: ((accountId: number) => Promise<Result<InboxMessageRow[]>>) | null = null;
export function setImapFetchFn(fn: (accountId: number) => Promise<Result<InboxMessageRow[]>>) {
  imapFetchFn = fn;
}

// 正文懒加载：按 messageId 单封拉取（由 transport 注入，避免 service 依赖 imapflow）
export interface BodyFallback { id?: number; subject?: string | null; receivedAt?: string | null; fromEmail?: string | null }
export interface BodyFetchOptions { prefetch?: boolean }
type ImapFetchBodyFn = (accountId: number, messageId: string | null, classification?: string | null, fallback?: BodyFallback, options?: BodyFetchOptions) => Promise<Result<string>>;
let imapFetchBodyFn: ImapFetchBodyFn | null = null;
export function setImapFetchBodyFn(fn: ImapFetchBodyFn) {
  imapFetchBodyFn = fn;
}
let inboxBodyRecoveredFn: ((messageId: number) => void) | null = null;
export function setInboxBodyRecoveredFn(fn: (messageId: number) => void) { inboxBodyRecoveredFn = fn; }

/** 推送事件的回调 */
let pushFn: ((channel: string, data: unknown) => void) | null = null;
export function setInboxPushFn(fn: (channel: string, data: unknown) => void) {
  pushFn = fn;
}

let afterFetchAnalysis: (() => void) | null = null;
export function setInboxAfterFetchAnalysis(fn: (() => void) | null) {
  afterFetchAnalysis = fn;
}

function pushFetchProgress(
  account: { id: number; email: string },
  phase: InboxFetchPhase,
  values: { scanned?: number; total?: number; newCount?: number; remaining?: number; processedCount?: number; requiredCount?: number; currentSubject?: string | null; message?: string } = {},
): void {
  try {
    pushFn?.(EVENTS.INBOX_FETCH_PROGRESS, {
      accountId: account.id,
      email: account.email,
      phase,
      scanned: values.scanned ?? 0,
      total: values.total ?? 0,
      newCount: values.newCount ?? 0,
      remaining: values.remaining ?? 0,
      processedCount: values.processedCount,
      requiredCount: values.requiredCount,
      currentSubject: values.currentSubject,
      message: values.message,
    });
  } catch { /* 进度推送失败不影响抓取 */ }
}

interface PostFetchAdapters {
  isPop3Port: (port: number) => boolean;
  backfillBounceDeep: (accountId: number) => Promise<number>;
  detectSent: (accountId: number) => Promise<number>;
}

let postFetchAdapters: PostFetchAdapters | null = null;
const POST_FETCH_MIN_INTERVAL_MS = 10 * 60_000;
let postFetchInFlight: Promise<void> | null = null;
let postFetchCompletedAt = 0;

/** 由 transport 注入协议层操作，避免收件箱服务反向依赖 IMAP/POP3 实现。 */
export function setPostFetchAdapters(adapters: PostFetchAdapters): void {
  postFetchAdapters = adapters;
  postFetchInFlight = null;
  postFetchCompletedAt = 0;
}

interface SyncStateRow {
  accountId: number;
  folder: string;
  phase: string;
  windowFromAt: string | null;
  windowToAt: string | null;
  cursorUid: number | null;
  targetCount: number;
  scannedCount: number;
  newCount: number;
  matchedCount: number;
  remainingCount: number;
  firstCompletedAt: string | null;
  lastIncrementalAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface InboxSyncWindow {
  phase: 'initial' | 'history' | 'incremental';
  windowFromAt: string | null;
  windowToAt: string | null;
  cursorUid: number | null;
  scannedBefore: number;
  newBefore: number;
  targetCount: number;
}

function monthsBefore(value: Date, months: number): Date {
  const next = new Date(value);
  next.setUTCMonth(next.getUTCMonth() - months);
  return next;
}

function syncState(accountId: number, folder: string = INBOX_FOLDER.inbox): SyncStateRow | undefined {
  return getRawDb().prepare(`SELECT account_id AS accountId,folder,phase,window_from_at AS windowFromAt,
    window_to_at AS windowToAt,cursor_uid AS cursorUid,target_count AS targetCount,scanned_count AS scannedCount,
    new_count AS newCount,matched_count AS matchedCount,remaining_count AS remainingCount,
    first_completed_at AS firstCompletedAt,last_incremental_at AS lastIncrementalAt,last_error AS lastError,
    updated_at AS updatedAt FROM email_sync_state WHERE account_id=? AND folder=?`).get(accountId, folder) as SyncStateRow | undefined;
}

function writeSyncState(accountId: number, folder: string, values: Partial<SyncStateRow>): void {
  const current = syncState(accountId, folder);
  const next = {
    phase: values.phase ?? current?.phase ?? INBOX_SYNC_PHASES.IDLE,
    windowFromAt: values.windowFromAt === undefined ? current?.windowFromAt ?? null : values.windowFromAt,
    windowToAt: values.windowToAt === undefined ? current?.windowToAt ?? null : values.windowToAt,
    cursorUid: values.cursorUid === undefined ? current?.cursorUid ?? null : values.cursorUid,
    targetCount: values.targetCount ?? current?.targetCount ?? 0,
    scannedCount: values.scannedCount ?? current?.scannedCount ?? 0,
    newCount: values.newCount ?? current?.newCount ?? 0,
    matchedCount: values.matchedCount ?? current?.matchedCount ?? 0,
    remainingCount: values.remainingCount ?? current?.remainingCount ?? 0,
    firstCompletedAt: values.firstCompletedAt === undefined ? current?.firstCompletedAt ?? null : values.firstCompletedAt,
    lastIncrementalAt: values.lastIncrementalAt === undefined ? current?.lastIncrementalAt ?? null : values.lastIncrementalAt,
    lastError: values.lastError === undefined ? current?.lastError ?? null : values.lastError,
  };
  getRawDb().prepare(`INSERT INTO email_sync_state(account_id,folder,phase,window_from_at,window_to_at,cursor_uid,
    target_count,scanned_count,new_count,matched_count,remaining_count,first_completed_at,last_incremental_at,last_error,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,folder) DO UPDATE SET phase=excluded.phase,
    window_from_at=excluded.window_from_at,window_to_at=excluded.window_to_at,cursor_uid=excluded.cursor_uid,
    target_count=excluded.target_count,scanned_count=excluded.scanned_count,new_count=excluded.new_count,
    matched_count=excluded.matched_count,remaining_count=excluded.remaining_count,first_completed_at=excluded.first_completed_at,
    last_incremental_at=excluded.last_incremental_at,last_error=excluded.last_error,updated_at=excluded.updated_at`).run(
    accountId, folder, next.phase, next.windowFromAt, next.windowToAt, next.cursorUid, next.targetCount, next.scannedCount,
    next.newCount, next.matchedCount, next.remainingCount, next.firstCompletedAt, next.lastIncrementalAt, next.lastError, new Date().toISOString(),
  );
  saveDatabase();
}

export function inboxSyncWindow(accountId: number): InboxSyncWindow {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).get();
  if (!account?.imapHost) return { phase: 'incremental', windowFromAt: null, windowToAt: null, cursorUid: null, scannedBefore: 0, newBefore: 0, targetCount: 0 };
  let row = syncState(accountId);
  if (!row) {
    const now = new Date();
    const from = new Date(now.getTime() - INBOX_INITIAL_HISTORY_DAYS * 86400_000);
    writeSyncState(accountId, INBOX_FOLDER.inbox, { phase: INBOX_SYNC_PHASES.INITIAL, windowFromAt: from.toISOString(), windowToAt: now.toISOString(), cursorUid: null, targetCount: 0, scannedCount: 0, newCount: 0, matchedCount: 0, remainingCount: 0, lastError: null });
    row = syncState(accountId);
  }
  if (!row) return { phase: 'incremental', windowFromAt: null, windowToAt: null, cursorUid: null, scannedBefore: 0, newBefore: 0, targetCount: 0 };
  const phase = row.phase === INBOX_SYNC_PHASES.INITIAL ? 'initial' : row.phase === INBOX_SYNC_PHASES.HISTORY ? 'history' : 'incremental';
  return { phase, windowFromAt: row.windowFromAt, windowToAt: row.windowToAt, cursorUid: row.cursorUid, scannedBefore: row.scannedCount, newBefore: row.newCount, targetCount: row.targetCount };
}

export function beginInboxSyncBatch(accountId: number, targetCount: number, remainingCount: number): void {
  const row = syncState(accountId);
  if (!row || (row.phase !== INBOX_SYNC_PHASES.INITIAL && row.phase !== INBOX_SYNC_PHASES.HISTORY)) return;
  writeSyncState(accountId, INBOX_FOLDER.inbox, { targetCount: Math.max(row.targetCount, targetCount), remainingCount, lastError: null });
}

export function finishInboxSyncBatch(accountId: number, input: { cursorUid: number | null; scanned: number; newCount: number; remaining: number }): void {
  const row = syncState(accountId);
  if (!row) return;
  const now = new Date().toISOString();
  const done = input.remaining === 0;
  writeSyncState(accountId, INBOX_FOLDER.inbox, {
    cursorUid: input.cursorUid,
    scannedCount: row.scannedCount + input.scanned,
    newCount: row.newCount + input.newCount,
    remainingCount: input.remaining,
    phase: done ? INBOX_SYNC_PHASES.READY : row.phase,
    firstCompletedAt: done && !row.firstCompletedAt ? now : row.firstCompletedAt,
    lastIncrementalAt: row.phase === INBOX_SYNC_PHASES.READY ? now : row.lastIncrementalAt,
    lastError: null,
  });
}

export function addInboxSyncMatches(accountId: number, count: number): void {
  if (count <= 0) return;
  const row = syncState(accountId);
  if (!row) return;
  writeSyncState(accountId, INBOX_FOLDER.inbox, { matchedCount: row.matchedCount + count });
}

export function failInboxSync(accountId: number, message: string): void {
  const row = syncState(accountId);
  if (!row) return;
  writeSyncState(accountId, INBOX_FOLDER.inbox, { lastError: message.slice(0, 500) });
}

export function completeIncrementalSync(accountId: number): void {
  const row = syncState(accountId);
  if (!row || row.phase !== INBOX_SYNC_PHASES.READY) return;
  writeSyncState(accountId, INBOX_FOLDER.inbox, { lastIncrementalAt: new Date().toISOString(), lastError: null });
}

export function inboxSyncSnapshot(): InboxSyncSnapshot {
  const accounts = getDb().select().from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  const rows: InboxSyncAccountState[] = accounts.map(account => {
    const row = syncState(account.id);
    const hasImap = !!account.imapHost;
    const phase = !hasImap ? INBOX_SYNC_PHASES.UNCONFIGURED : row?.lastError ? INBOX_SYNC_PHASES.FAILED : (row?.phase as InboxSyncAccountState['phase'] | undefined) ?? INBOX_SYNC_PHASES.IDLE;
    return {
      accountId: account.id, email: account.email, hasImap, phase,
      windowFromAt: row?.windowFromAt ?? null, windowToAt: row?.windowToAt ?? null,
      targetCount: row?.targetCount ?? 0, scannedCount: row?.scannedCount ?? 0,
      newCount: row?.newCount ?? 0, matchedCount: row?.matchedCount ?? 0,
      remainingCount: row?.remainingCount ?? 0, firstCompletedAt: row?.firstCompletedAt ?? null,
      lastIncrementalAt: row?.lastIncrementalAt ?? null, lastError: row?.lastError ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  });
  return {
    accounts: rows,
    initializing: rows.some(row => row.phase === INBOX_SYNC_PHASES.INITIAL || row.phase === INBOX_SYNC_PHASES.HISTORY),
    failed: rows.some(row => row.phase === INBOX_SYNC_PHASES.FAILED),
  };
}

export async function refreshInboxHistory(input: InboxHistoryRequest = {}): Promise<Result<InboxMessageRow[]>> {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return failResult('历史同步请求无效');
  const months = input.months ?? INBOX_HISTORY_MONTHS_DEFAULT;
  if (!Number.isSafeInteger(months) || months < INBOX_HISTORY_MONTHS_MIN || months > INBOX_HISTORY_MONTHS_MAX) return failResult('历史同步月份无效');
  if (input.accountId !== undefined && (!Number.isSafeInteger(input.accountId) || input.accountId < 1)) return failResult('邮箱账号无效');
  const accounts = getDb().select().from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all()
    .filter(account => !!account.imapHost && (input.accountId === undefined || account.id === input.accountId));
  if (!accounts.length) return failResult('没有可同步历史邮件的收信账号');
  let requested = false;
  for (const account of accounts) {
    if (!syncState(account.id)) inboxSyncWindow(account.id);
    const row = syncState(account.id);
    if (!row?.firstCompletedAt) continue;
    const to = new Date(row.windowFromAt ?? row.windowToAt ?? new Date().toISOString());
    const from = monthsBefore(to, months);
    writeSyncState(account.id, INBOX_FOLDER.inbox, {
      phase: INBOX_SYNC_PHASES.HISTORY, windowFromAt: from.toISOString(), windowToAt: to.toISOString(),
      cursorUid: null, targetCount: 0, scannedCount: 0, newCount: 0, matchedCount: 0,
      remainingCount: 0, lastError: null,
    });
    requested = true;
  }
  if (!requested) return failResult('请先完成最近邮件首次同步');
  return refreshInbox(input.accountId);
}

async function continuePendingInboxSync(accountId?: number): Promise<void> {
  while (inboxNetworkAllowed()) {
    const pending = inboxSyncSnapshot().accounts.filter(account =>
      account.hasImap
      && !account.lastError
      && account.remainingCount > 0
      && (account.phase === INBOX_SYNC_PHASES.INITIAL || account.phase === INBOX_SYNC_PHASES.HISTORY)
      && (accountId === undefined || account.accountId === accountId),
    );
    if (pending.length === 0) return;

    let progressed = false;
    for (const account of pending) {
      if (!inboxNetworkAllowed()) return;
      await fetchInbox(account.accountId);
      const next = inboxSyncSnapshot().accounts.find(item => item.accountId === account.accountId);
      if (!next || next.lastError) continue;
      if (next.scannedCount > account.scannedCount || next.remainingCount !== account.remainingCount) progressed = true;
    }
    if (!progressed) return;
  }
}

// ── 抓取 ──

export async function fetchInbox(accountId?: number, excludeIds?: number[]): Promise<Result<InboxMessageRow[]>> {
  if (!inboxNetworkAllowed()) return failResult('当前离线，无法刷新邮件。');
  Log.debug("inbox.fetch", `accountId=${accountId}`);

  if (!imapFetchFn) {
    return failResult("IMAP 抓取函数未配置");
  }

  // 默认抓取所有活跃账号（excludeIds = 本轮失败退避中的账号，见 startAutoFetch）
  let accounts = accountId
    ? getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).all()
    : getDb().select().from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  if (accountId && accounts.length && !accounts[0]!.imapHost) return failResult("该账号未配置收信服务器");
  // 仅发信账号不参与后台抓取，不能把有意留空的 IMAP 当作连接失败。
  if (!accountId) accounts = accounts.filter(a => !!a.imapHost);
  if (!accountId && excludeIds?.length) accounts = accounts.filter(a => !excludeIds.includes(a.id));
  if (!accounts.length) return okResult([]);

  for (const account of accounts) {
    pushFetchProgress(account, INBOX_FETCH_PHASES.CONNECTING, { message: "正在连接收件服务器" });
  }

  const allNew: InboxMessageRow[] = [];

  // ponytail: 并行抓取所有账号；单账号异常也收敛为失败结果（保证健康度能对上账号）
  const results = await Promise.allSettled(
    accounts.map(async acc => {
      if (fetchingAccountIds.has(acc.id)) return { account: acc, result: okResult([]) };
      fetchingAccountIds.add(acc.id);
      try {
        return { account: acc, result: await imapFetchFn!(acc.id) };
      } catch (err: unknown) {
        return { account: acc, result: failResult(err instanceof Error ? err.message : String(err)) };
      } finally {
        fetchingAccountIds.delete(acc.id);
      }
    })
  );

  // 收信健康度：逐账号落库（fetch_fail_count / last_fetch_error），本轮结束统一推送
  const health: Array<{ accountId: number; email: string; ok: boolean; error?: string }> = [];
  const now = new Date().toISOString();
  const db = getDb();

  for (const r of results) {
    if (r.status === "rejected") { Log.warn("inbox.fetch", "账号抓取异常"); continue; }
    const { account, result } = r.value;
    if (!result.success) {
      pushFetchProgress(account, INBOX_FETCH_PHASES.FAILED, { message: result.error || "抓取失败" });
      failInboxSync(account.id, result.error || '抓取失败');
      db.update(emailAccounts)
        .set({ fetchFailCount: sql`${emailAccounts.fetchFailCount} + 1`, lastFetchError: (result.error || "抓取失败").slice(0, 300), lastFetchAt: now })
        .where(eq(emailAccounts.id, account.id)).run();
      health.push({ accountId: account.id, email: account.email, ok: false, error: result.error });
      Log.warn("inbox.fetch", `账号 ${account.email} 抓取失败: ${result.error}`);
      continue;
    }
    db.update(emailAccounts)
      .set({ fetchFailCount: 0, lastFetchError: null, lastFetchAt: now })
      .where(eq(emailAccounts.id, account.id)).run();
    health.push({ accountId: account.id, email: account.email, ok: true });
    pushFetchProgress(account, INBOX_FETCH_PHASES.PROCESSING, { message: "正在去重、分类并保存邮件" });

    // The protocol already persisted these inbox rows. Center matching uses persisted metadata, independently of local IDs.
    if (inboxCenterContactPort) for (const mail of result.data) {
      const stored = mail.id > 0 ? readMailboxSnapshot(mail.id) : mail.messageId
        ? db.select({ id: inboxMessages.id }).from(inboxMessages).where(and(eq(inboxMessages.accountId, account.id), eq(inboxMessages.messageId, mail.messageId))).get()
        : undefined;
      if (stored) {
        const linked = await syncInboxCenterMessage(stored.id, { classify });
        if (linked.success) {
          mail.classification = linked.data.classification;
          addInboxSyncMatches(account.id, linked.data.matched);
        }
      }
    }
    completeIncrementalSync(account.id);

    // 去重 UID
    const newItems = result.data.filter(m => !SEEN_UIDS.has(m.messageId || ""));
    for (const item of newItems) {
      if (item.messageId) SEEN_UIDS.add(item.messageId);
    }
    allNew.push(...newItems);

    if (newItems.length > 0) {
      Log.info("inbox.fetch", `${account.email}: ${newItems.length} 封新邮件`);
      for (const m of newItems) {
        // 服务商反垃圾/限流拦截通知（如阿里云 ESO_LOCAL_SPAM）：这笔账记在发信账号头上，
        // 不是收件人邮箱坏了 —— 跳过标联系人、写退信事件、任务止损（规范 docs/sender-block-circuit-spec.md）
        if (m.classification === "bounce" && routeSenderBlockNotice(m.accountId, m.messageId, m.receivedAt, m.bodyPreview)) continue;
        if (m.myRole !== "cc" && (m.classification === "bounce" || m.classification === "replied" || m.classification === "autoreply")) {
          const cid = m.matchedContactId ?? (matchExternalContact(m.fromEmail)?.id || null);
          if (cid) {
            const typeMap: Record<string, string> = { bounce: "bounced", replied: "replied", autoreply: "autoreply" };
            const type = typeMap[m.classification] || m.classification;
            // 防重修复（实测 bug）：同 contact_id+message_id+type 的事件只写一次。
            // 原实现每次抓取到同一封退信/回复都直插一条 interactions —— 收件箱行靠 messageId 去重
            // 只有一行，但事件表重复膨胀（如 Daniela 同一封退信被写了 27 条一模一样的「已退信」）。
            const dup = m.messageId
              ? getDb().select({ id: interactions.id }).from(interactions).where(and(
                  eq(interactions.contactId, cid),
                  eq(interactions.messageId, m.messageId),
                  eq(interactions.type, type),
                )).get()
              : undefined;
            if (!dup) {
              getDb().insert(interactions).values({
                contactId: cid,
                type,
                direction: "inbound",
                subject: m.subject,
                bodyPreview: m.bodyPreview,
                messageId: m.messageId,
                accountId: m.accountId,
                createdAt: m.receivedAt,
              }).run();
            }
            // 更新联系人状态
            if (m.classification === "bounce") markAsBounced(cid);
            else updateContactStatus(cid, m.classification);
              // 发信任务止损联动（docs/smart-send-spec.md §3.3）：回复/自动回复/退订/bounce 都止损。
              // 惰性 import 防循环依赖；失败绝不影响收信主流程。
              try {
                const kind = m.classification === "bounce" ? "bounce"
                  : m.classification === "autoreply" ? "autoreply" : "replied";
                void import("./campaign.service")
                  .then(cm => cm.onContactSignal(cid, kind))
                  .catch(error => Log.error("campaign.stoploss", "收信止损联动失败", error instanceof Error ? error.stack : String(error)));
              } catch { /* 止损联动失败不影响收信 */ }
            }
          }
        }
      saveDatabase();
    }
    pushFetchProgress(account, INBOX_FETCH_PHASES.PROCESSING, {
      newCount: newItems.length,
      message: `本轮已保存 ${newItems.length} 封新邮件`,
    });
    pushFetchProgress(account, INBOX_FETCH_PHASES.COMPLETE, {
      newCount: newItems.length,
      message: "邮件拉取完成",
    });
  }

  // 收信健康度落库并推送（前端设置页状态列 / 账号列表据此点亮异常）
  if (health.length > 0) {
    saveDatabase();
    try { pushFn?.(EVENTS.INBOX_HEALTH, health); } catch { /* 静默 */ }
  }
  const failures = health.filter(item => !item.ok);
  if (accounts.length > 0 && failures.length === accounts.length) {
    return failResult(
      failures.length === 1
        ? failures[0]!.error || '收信失败'
        : `${failures.length} 个邮箱收信失败：${failures.map(item => `${item.email} ${item.error || '收信失败'}`).join('；')}`,
    );
  }

  // 推送新邮件通知（含详细分类数目）
  if (allNew.length > 0 && pushFn) {
    try {
      const byClass: Record<string, number> = {};
      for (const m of allNew) {
        const c = m.classification || "other";
        byClass[c] = (byClass[c] || 0) + 1;
      }
      pushFn("inbox:newMail", { count: allNew.length, byClass });
    } catch { /* 静默 */ }
    wakeAssistant('inbox-new-mail');
  }

  // 每次抓取后自动清理超限旧邮件
  if (allNew.length > 0) {
    try { cleanupInbox(); } catch { /* */ }
    setImmediate(() => {
      try {
      for (const mail of allNew) {
        const stored = mail.id > 0 ? mail : mail.messageId
          ? getDb().select({ id: inboxMessages.id }).from(inboxMessages)
            .where(and(eq(inboxMessages.accountId, mail.accountId), eq(inboxMessages.messageId, mail.messageId))).get()
          : undefined;
        const html = stored ? readLocalBodyHtml(stored.id) : null;
        if (stored && html) enrichAndNotify(stored.id, boundedBodyText(html));
      }
      } catch (error) {
        Log.error("inbox.enrichment", "抓取后签名回填失败", error instanceof Error ? error.stack : undefined);
      }
    });
    void prefetchRecentBodies();
  }

  try { afterFetchAnalysis?.(); }
  catch (error) { Log.warn('inbox.analysis', `抓取后分析入队失败: ${error instanceof Error ? error.message : String(error)}`); }
  return okResult(allNew);
}

/** 用户手动抓取：抓取完成后异步补齐退信关联、正文缓存和 Sent 文件夹。 */
export async function refreshInbox(accountId?: number): Promise<Result<InboxMessageRow[]>> {
  if (!inboxNetworkAllowed()) return failResult('当前离线，无法刷新邮件。');
  const accounts = accountId
    ? getDb().select().from(emailAccounts).where(eq(emailAccounts.id, accountId)).all()
    : getDb().select().from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  const receivingAccounts = accounts.filter(account => !!account.imapHost);
  if (receivingAccounts.length === 0) return failResult('没有可收取的邮箱账号，请先在设置中添加并启用收发信账号');

  const fetched = await fetchInbox(accountId);
  if (!fetched.success) return fetched;
  await continuePendingInboxSync(accountId);
  if (!inboxNetworkAllowed()) return failResult('当前离线，无法刷新邮件。');
  cleanupInbox();

  const prefetchTimer = setTimeout(() => { void prefetchRecentBodies(); }, PREFETCH_START_DELAY_MS);
  prefetchTimer.unref?.();
  schedulePostFetch(accountId);

  const page = listInboxPage({ limit: INBOX_LIST_LIMITS.page });
  return page.success ? okResult(page.data.items) : page;
}

/** 退信深补与 Sent 扫描只影响后续事实，不能拖住用户等待的邮件拉取。 */
function schedulePostFetch(accountId?: number): void {
  const adapters = postFetchAdapters;
  if (!adapters) {
    Log.warn("inbox.refresh", "抓取后网络适配器未配置，跳过退信与 Sent 补齐");
    return;
  }
  if (postFetchInFlight) {
    Log.debug("inbox.postFetch", "补齐任务仍在运行，本轮跳过");
    return;
  }
  if (postFetchCompletedAt > 0 && Date.now() - postFetchCompletedAt < POST_FETCH_MIN_INTERVAL_MS) {
    Log.debug("inbox.postFetch", "距上次补齐不足 10 分钟，本轮跳过");
    return;
  }
  postFetchInFlight = Promise.allSettled([
    backfillAfterFetch(accountId, adapters),
    detectSentAfterFetch(adapters),
  ]).then(results => {
    for (const result of results) {
      if (result.status === "rejected") Log.warn("inbox.postFetch", `补齐任务失败: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    }
  }).finally(() => {
    postFetchCompletedAt = Date.now();
    postFetchInFlight = null;
  });
}

async function backfillAfterFetch(accountId: number | undefined, adapters: PostFetchAdapters): Promise<void> {
  if (!inboxNetworkAllowed()) return;
  try {
    let matched = await backfillBounceMatches();
    const accountIds = accountId
      ? getDb().select({ id: emailAccounts.id, imapHost: emailAccounts.imapHost }).from(emailAccounts)
        .where(eq(emailAccounts.id, accountId)).all().filter(a => !!a.imapHost).map(a => a.id)
      : getDb().select({ id: emailAccounts.id, imapHost: emailAccounts.imapHost }).from(emailAccounts)
        .where(eq(emailAccounts.isActive, 1)).all().filter(a => !!a.imapHost).map(a => a.id);
    for (const id of accountIds) {
      if (!inboxNetworkAllowed()) break;
      matched += await adapters.backfillBounceDeep(id);
    }
    if (matched > 0) {
      pushFn?.("inbox:newMail", { count: 0 });
      nudgeSuggestions();
      wakeAssistant('inbox-bounce');
    }
  } catch (error) {
    Log.error("inbox.backfill", "退信补匹配失败", error instanceof Error ? error.stack : undefined);
  }
}

async function detectSentAfterFetch(adapters: PostFetchAdapters): Promise<void> {
  if (!inboxNetworkAllowed()) return;
  const accounts = getDb().select().from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all();
  const sentTargets = accounts.filter(account => !!account.imapHost && !adapters.isPop3Port(account.imapPort || 993));
  Log.debug("inbox.sent", `将检测 ${sentTargets.length}/${accounts.length} 个账号`);
  const beforeId = inboxCenterContactPort ? latestMailboxId() : 0;
  const results = await Promise.allSettled(sentTargets.map(account => adapters.detectSent(account.id)));
  const totalNew = results.reduce((sum, result) => sum + (result.status === "fulfilled" ? (result.value || 0) : 0), 0);
  if (totalNew <= 0) return;

  if (inboxCenterContactPort) {
    let cursor = beforeId;
    while (inboxCenterContactPort) {
      const page = await reconcileInboxCenterContacts({ afterId: cursor, limit: MAILBOX_RECONCILE_MAX });
      if (!page.success || !page.data.hasMore) break;
      cursor = page.data.nextAfterId;
    }
  }

  try {
    cleanupInbox();
    pushFn?.("inbox:newMail", { count: totalNew });
    nudgeSuggestions();
    wakeAssistant('inbox-sent');
  } catch (error) {
    Log.error("inbox.sent", "Sent 文件夹更新通知失败", error instanceof Error ? error.stack : undefined);
  }
}

// ── 清理超上限旧邮件（先备份再删除）──
// 不再按分类截断；按本地邮件数据总量（正文文件 + 行估算）控制预算。
const INBOX_ROW_ESTIMATE_BYTES = 2 * 1024;
const INBOX_RETENTION_MIN_KEEP = 200;
const INBOX_RETENTION_BATCH = 5000;
const INBOX_BODY_BUDGET_RATIO = 0.9;
const CLEANUP_MIN_INTERVAL_MS = 30 * 60_000;
let lastCleanupAt = 0;

function directoryBytes(dir: string): number {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += directoryBytes(full);
      else if (entry.isFile()) { try { total += fs.statSync(full).size; } catch { /* 文件被并发删除 */ } }
    }
  } catch { /* 目录不存在视为 0 */ }
  return total;
}

function inboxStorageBytes(messageCount: number, bodyBytes = directoryBytes(bodyDirectory())): number {
  return bodyBytes + messageCount * INBOX_ROW_ESTIMATE_BYTES;
}

function cleanupBodyCache(bodyBudgetBytes: number, totalMessages: number, bodyBytes: number): number {
  if (bodyBytes <= bodyBudgetBytes) return 0;
  const overage = bodyBytes - bodyBudgetBytes;
  const removable = Math.max(0, totalMessages - INBOX_RETENTION_MIN_KEEP);
  if (!removable) return 0;
  const rows = getRawDb().prepare(`SELECT id FROM inbox_messages ORDER BY received_at ASC, id ASC LIMIT ?`)
    .all(Math.min(removable, INBOX_RETENTION_BATCH)) as Array<{ id: number }>;
  let freed = 0;
  for (const row of rows) {
    if (freed >= overage) break;
    const file = bodyFilePath(Number(row.id));
    try {
      const bytes = fs.statSync(file).size;
      fs.unlinkSync(file);
      freed += bytes;
    } catch { /* body already absent */ }
  }
  return freed;
}

const archiveFilePath = () => path.join(path.dirname(DB_PATH), "inbox-archive.jsonl");

export function cleanupInbox(force = false): void {
  if (!force && process.env.NODE_ENV !== "test" && Date.now() - lastCleanupAt < CLEANUP_MIN_INTERVAL_MS) return;
  lastCleanupAt = Date.now();
  const db = getDb();
  const archiveLines: string[] = [];

  // 退信去重：同 subject+发件人+时间 的重复退信只保留最小 id（退信服务批量发的重复退信）
  try {
    const deleted = getRawDb().prepare(`
      DELETE FROM inbox_messages
      WHERE classification = 'bounce'
        AND id NOT IN (
          SELECT MIN(id) FROM inbox_messages
          WHERE classification = 'bounce'
          GROUP BY account_id, subject, from_email, received_at
        )
    `).run().changes;
    if (deleted > 0) {
      Log.info("inbox.cleanup", `退信去重删除 ${deleted} 封`);
      saveDatabase();
    }
  } catch (e) { Log.warn("inbox.cleanup", `退信去重失败: ${(e as Error).message}`); }

  // 同一邮箱的 messageId 去重：不同邮箱收到同一封邮件仍各自保留。
  try {
    const deleted2 = getRawDb().prepare(`
      DELETE FROM inbox_messages
      WHERE message_id IS NOT NULL AND message_id != ''
        AND id NOT IN (
          SELECT MIN(id) FROM inbox_messages
          WHERE message_id IS NOT NULL AND message_id != ''
          GROUP BY account_id, message_id
        )
    `).run().changes;
    if (deleted2 > 0) {
      Log.info("inbox.cleanup", `messageId 去重删除 ${deleted2} 封`);
      saveDatabase();
    }
  } catch (e) { Log.warn("inbox.cleanup", `messageId 去重失败: ${(e as Error).message}`); }

  // 按真实数据大小控制留存：未超预算全部保留，超出后从最旧邮件开始归档删除。
  try {
    const configured = loadConfig().inbox?.retentionMaxMb ?? DEFAULT_INBOX_RETENTION_MB;
    const budgetMb = Math.min(MAX_INBOX_RETENTION_MB, Math.max(MIN_INBOX_RETENTION_MB, Math.round(Number(configured)) || DEFAULT_INBOX_RETENTION_MB));
    const budgetBytes = budgetMb * 1024 * 1024;
    const total = (getRawDb().prepare("SELECT count(*) AS n FROM inbox_messages").get() as { n: number }).n;
    const bodyBytes = directoryBytes(bodyDirectory());
    const initialUsed = inboxStorageBytes(total, bodyBytes);
    const bodyBudgetBytes = Math.max(0, Math.floor(budgetBytes * INBOX_BODY_BUDGET_RATIO) - total * INBOX_ROW_ESTIMATE_BYTES);
    const bodyFreed = cleanupBodyCache(bodyBudgetBytes, total, bodyBytes);
    if (bodyFreed > 0) Log.info("inbox.retention.body", `正文缓存淘汰释放约 ${(bodyFreed / 1048576).toFixed(1)}MB，邮件头与索引保留`);
    const used = initialUsed - bodyFreed;
    if (used > budgetBytes) {
      const overage = used - budgetBytes;
      const removable = Math.max(0, total - INBOX_RETENTION_MIN_KEEP);
      const rows = getRawDb().prepare(`SELECT id,from_email AS fromEmail,from_name AS fromName,subject,
        body_preview AS bodyPreview,classification,received_at AS receivedAt,account_id AS accountId
        FROM inbox_messages ORDER BY received_at ASC, id ASC LIMIT ?`)
        .all(Math.min(removable, INBOX_RETENTION_BATCH)) as Array<{
          id: number; fromEmail: string; fromName: string | null; subject: string | null;
          bodyPreview: string | null; classification: string; receivedAt: string; accountId: number;
        }>;
      let freed = 0;
      let removed = 0;
      for (const row of rows) {
        if (freed >= overage) break;
        const file = bodyFilePath(Number(row.id));
        let bytes = INBOX_ROW_ESTIMATE_BYTES;
        try { bytes += fs.statSync(file).size; } catch { /* 未落正文文件，只算行估算 */ }
        archiveLines.push(JSON.stringify({
          fromEmail: row.fromEmail, fromName: row.fromName,
          subject: row.subject, body: row.bodyPreview,
          classification: row.classification,
          receivedAt: row.receivedAt, accountId: row.accountId,
          archivedAt: new Date().toISOString(),
        }));
        db.delete(inboxMessages).where(eq(inboxMessages.id, row.id)).run();
        try { fs.unlinkSync(file); } catch { /* 未落正文文件 */ }
        freed += bytes;
        removed++;
      }
      Log.info("inbox.retention", `预算 ${budgetMb}MB，已用 ${(used / 1048576).toFixed(1)}MB，归档删除 ${removed} 封释放约 ${(freed / 1048576).toFixed(1)}MB`);
    }
  } catch (error) {
    Log.warn("inbox.retention", `留存检查失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  // 追加写入备份文件（每行一条 JSON）
  if (archiveLines.length > 0) {
    try {
      const file=archiveFilePath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, archiveLines.join("\n") + "\n");
      Log.info("inbox.archive", `已备份 ${archiveLines.length} 封邮件 → ${file}`);
    } catch (err) {
      Log.error("inbox.archive", "备份写入失败", err instanceof Error ? err.stack : undefined);
    }
  }
  if (archiveLines.length > 0) saveDatabase();
}

// ── 列表 ──

function listInboxTodoStates(messageIds: number[]): Map<number, InboxTodoState> {
  const result = new Map<number, InboxTodoState>();
  if (!messageIds.length) return result;
  try {
    const raw = getRawDb();
    for (let start = 0; start < messageIds.length; start += 400) {
      const chunk = messageIds.slice(start, start + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = raw.prepare(`SELECT message_id AS messageId,state FROM inbox_todo_states WHERE message_id IN (${placeholders})`).all(...chunk) as Array<{ messageId: number; state: InboxTodoState }>;
      for (const row of rows) result.set(Number(row.messageId), row.state);
    }
  } catch (error) {
    Log.warn('inbox.todo', `本地待办状态读取失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}

function conversationContactEmail(row: Pick<InboxMessageRow, 'classification' | 'fromEmail' | 'to' | 'cc'>, accountEmail: string | null): string {
  if (row.classification !== 'sent') return row.fromEmail.trim().toLocaleLowerCase();
  const ownAddress = accountEmail?.trim().toLocaleLowerCase() || '';
  const recipients = [row.to, row.cc]
    .flatMap(value => value?.match(EMAIL_ADDRESS_PATTERN) || [])
    .map(value => value.trim().toLocaleLowerCase())
    .filter(value => value && value !== ownAddress);
  return recipients[0] || row.fromEmail.trim().toLocaleLowerCase();
}

function inboxConversationKeyForRow(row: Pick<InboxMessageRow, 'id' | 'classification' | 'fromEmail' | 'to' | 'cc' | 'subject'>, accountEmail: string | null): string {
  const subject = normalizeInboxSubject(row.subject);
  return `${conversationContactEmail(row, accountEmail)}::${subject || `message:${row.id}`}`;
}

function listInboxConversationStates(conversationKeys: string[]): Map<string, InboxConversationState> {
  const result = new Map<string, InboxConversationState>();
  const keys = [...new Set(conversationKeys.filter(Boolean))];
  if (!keys.length) return result;
  try {
    const raw = getRawDb();
    for (let start = 0; start < keys.length; start += 400) {
      const chunk = keys.slice(start, start + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = raw.prepare(`SELECT conversation_key AS conversationKey,state FROM inbox_conversation_states WHERE conversation_key IN (${placeholders})`).all(...chunk) as Array<{ conversationKey: string; state: InboxConversationState }>;
      for (const row of rows) result.set(row.conversationKey, row.state);
    }
  } catch (error) {
    Log.warn('inbox.conversationState', `本地会话状态读取失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}

const INBOX_CURSOR_MAX = 512;
function encodeInboxCursor(row: Pick<InboxMessageRow, 'receivedAt' | 'id'>): string {
  return Buffer.from(JSON.stringify([row.receivedAt, row.id]), 'utf8').toString('base64url');
}
function decodeInboxCursor(value: string | undefined): Pick<InboxMessageRow, 'receivedAt' | 'id'> | null | undefined {
  if (!value) return null;
  if (value.length > INBOX_CURSOR_MAX) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (!Array.isArray(decoded) || decoded.length !== 2 || typeof decoded[0] !== 'string' || !Number.isSafeInteger(decoded[1]) || Number(decoded[1]) <= 0) return undefined;
    return { receivedAt: decoded[0], id: Number(decoded[1]) };
  } catch { /* Invalid opaque cursors are a client input error, never a reset to page one. */ return undefined; }
}
function enrichInboxRows(all: InboxMessageRow[]): InboxMessageRow[] {
  const db = getDb();
  const centerContext = inboxCenterContactPort?.context();
  const accountIds = [...new Set(all.map(r => r.accountId).filter(Boolean))];
  const contactIds = [...new Set(all.map(r => r.matchedContactId).filter(Boolean))];
  const accountMap = new Map<number, string>();
  const contactMap = new Map<number, { status: string; tags: string }>();
  for (const aid of accountIds) {
    const a = db.select({ email: emailAccounts.email }).from(emailAccounts).where(eq(emailAccounts.id, aid)).get();
    if (a) accountMap.set(aid, a.email);
  }
  for (const cid of contactIds) {
    if (cid == null) continue;
    const c = db.select({ status: contacts.status, tags: contacts.tags }).from(contacts).where(eq(contacts.id, cid)).get();
    if (c) contactMap.set(cid, { status: c.status || '', tags: c.tags || '[]' });
  }
  const labelIdsByMessage = new Map<number, number[]>();
  const analysisByMessage = listInboxAnalysisViews(all.map(row => row.id));
  const quoteCardByMessage = listInboxQuoteCards(all.map(row => row.id));
  const todoStateByMessage = listInboxTodoStates(all.map(row => row.id));
  const conversationKeyByMessage = new Map<number, string>();
  const latestMessageIdByConversation = new Map<string, number>();
  for (const row of all) {
    const conversationKey = inboxConversationKeyForRow(row, accountMap.get(row.accountId) || null);
    conversationKeyByMessage.set(row.id, conversationKey);
    if (!latestMessageIdByConversation.has(conversationKey)) latestMessageIdByConversation.set(conversationKey, row.id);
  }
  const conversationStateByKey = listInboxConversationStates([...latestMessageIdByConversation.keys()]);
  if (all.length > 0) {
    const links = db.select({ messageId: inboxMessageLabels.messageId, labelId: inboxMessageLabels.labelId })
      .from(inboxMessageLabels)
      .where(inArray(inboxMessageLabels.messageId, all.map(row => row.id)))
      .all();
    for (const link of links) labelIdsByMessage.set(link.messageId, [...(labelIdsByMessage.get(link.messageId) || []), link.labelId]);
  }

  // 扩展返回字段（前端不需要改接口定义，通过 unknown→any 带过去）
  const pinnedIds = new Set((getRawDb().prepare('SELECT message_id AS messageId FROM inbox_pinned_messages').all() as Array<{ messageId: number }>).map(row => Number(row.messageId)));
  const enriched = all.map(r => ({
    ...r,
    _accountEmail: accountMap.get(r.accountId) || null,
    _contactStatus: contactMap.get(r.matchedContactId ?? 0)?.status || null,
    _contactTags: contactMap.get(r.matchedContactId ?? 0)?.tags || null,
    _labelIds: labelIdsByMessage.get(r.id) || [],
    _pinned: pinnedIds.has(r.id),
    _analysis: analysisByMessage.get(r.id) || null,
    _quoteCard: quoteCardByMessage.get(r.id) || null,
    _todoState: todoStateByMessage.get(r.id) || null,
    _conversationState: (() => {
      const conversationKey = conversationKeyByMessage.get(r.id);
      if (!conversationKey || latestMessageIdByConversation.get(conversationKey) !== r.id) return null;
      return conversationStateByKey.get(conversationKey) || null;
    })(),
  }));
  if (centerContext && inboxCenterContactPort?.getLinks) for (const row of enriched) {
    const links = inboxCenterContactPort.getLinks(centerContext, row.id);
    Object.assign(row, {
      _centerContacts: links, _centerContact: links.find(link => link.role === 'primary' || link.role === 'bounce') || links[0] || null,
      _centerMessageKeys: [...new Set(links.map(link => link.messageKey).filter((value): value is string => typeof value === 'string' && value.length > 0))],
      ...(links.length ? { _contactStatus: links[0]?.status ?? null, _contactTags: links[0]?.tags ? JSON.stringify(links[0].tags) : null } : {}),
    });
  }
  return enriched as unknown as InboxMessageRow[];
}
export function listInbox(request?: InboxListRequest): Result<InboxMessageRow[]> {
  if (request != null && (typeof request !== "object" || Array.isArray(request))) return failResult("无效的邮件列表请求");
  const includeId = request?.includeId;
  if (includeId !== undefined && (!Number.isSafeInteger(includeId) || includeId <= 0)) return failResult("无效的邮件 ID");
  const centerMessageKey = request?.centerMessageKey;
  if (centerMessageKey !== undefined && (typeof centerMessageKey !== 'string' || !centerMessageKey.trim() || centerMessageKey.length > 512)) return failResult('无效的中心邮件编号');
  const db = getDb();
  // Legacy callers keep the old full response until every internal consumer moves to listInboxPage.
  const all: InboxMessageRow[] = db.select().from(inboxMessages).orderBy(desc(inboxMessages.receivedAt)).all();
  const centerContext = inboxCenterContactPort?.context();
  const includedCenterId = centerMessageKey && centerContext ? inboxCenterContactPort?.localMessageIdForMessageKey?.(centerContext, centerMessageKey) ?? null : null;
  for (const requestedId of [includeId, includedCenterId]) {
    if (!requestedId || all.some(r => r.id === requestedId)) continue;
    const target = db.select().from(inboxMessages).where(eq(inboxMessages.id, requestedId)).get();
    if (target) all.push(target);
  }
  all.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt) || b.id - a.id);
  return okResult(enrichInboxRows(all));
}
export function listInboxPage(request: InboxListRequest): Result<InboxListPage<InboxMessageRow>> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return failResult('无效的邮件分页请求');
  const allowed = ['includeId', 'centerMessageKey', 'limit', 'cursor', 'search', 'classification', 'accountId', 'startAt', 'endAt'];
  if (Object.keys(request).some(key => !allowed.includes(key))) return failResult('邮件分页包含未知参数');
  if (request.includeId !== undefined && (!Number.isSafeInteger(request.includeId) || request.includeId <= 0)) return failResult('无效的邮件 ID');
  if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit <= 0 || request.limit > INBOX_LIST_LIMITS.pageMax)) return failResult('邮件分页数量无效');
  if (request.search !== undefined && (typeof request.search !== 'string' || request.search.length > INBOX_LIST_LIMITS.search)) return failResult('邮件搜索条件无效');
  if (request.classification !== undefined && (typeof request.classification !== 'string' || !request.classification.trim() || request.classification.length > 100)) return failResult('邮件分类无效');
  if (request.accountId !== undefined && (!Number.isSafeInteger(request.accountId) || request.accountId <= 0)) return failResult('邮件账号无效');
  for (const value of [request.startAt, request.endAt]) if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) return failResult('邮件日期范围无效');
  const cursor = decodeInboxCursor(request.cursor);
  if (cursor === undefined) return failResult('邮件游标无效');
  const centerContext = inboxCenterContactPort?.context();
  if (request.centerMessageKey !== undefined && (typeof request.centerMessageKey !== 'string' || !request.centerMessageKey.trim() || request.centerMessageKey.length > 512)) return failResult('无效的中心邮件编号');
  const centerInclude = request.centerMessageKey && centerContext ? inboxCenterContactPort?.localMessageIdForMessageKey?.(centerContext, request.centerMessageKey) ?? null : null;
  const conditions: SQL[] = [];
  if (request.classification) conditions.push(eq(inboxMessages.classification, request.classification.trim()));
  if (request.accountId) conditions.push(eq(inboxMessages.accountId, request.accountId));
  if (request.startAt) conditions.push(sql`${inboxMessages.receivedAt} >= ${request.startAt}`);
  if (request.endAt) conditions.push(sql`${inboxMessages.receivedAt} < ${request.endAt}`);
  const search = request.search?.trim().toLocaleLowerCase('zh-CN');
  if (search) conditions.push(sql`(instr(lower(COALESCE(${inboxMessages.subject}, '')), ${search}) > 0 OR instr(lower(${inboxMessages.fromEmail}), ${search}) > 0 OR instr(lower(COALESCE(${inboxMessages.fromName}, '')), ${search}) > 0)`);
  const baseWhere = conditions.length ? and(...conditions) : undefined;
  const db = getDb();
  const total = Number(db.select({ count: sql<number>`count(*)` }).from(inboxMessages).where(baseWhere).get()?.count ?? 0);
  const pagedWhere = cursor ? and(...conditions, or(lt(inboxMessages.receivedAt, cursor.receivedAt), and(eq(inboxMessages.receivedAt, cursor.receivedAt), lt(inboxMessages.id, cursor.id)))) : baseWhere;
  const limit = request.limit ?? INBOX_LIST_LIMITS.page;
  const fetched = db.select().from(inboxMessages).where(pagedWhere).orderBy(desc(inboxMessages.receivedAt), desc(inboxMessages.id)).limit(limit + 1).all();
  const hasMore = fetched.length > limit;
  const page = fetched.slice(0, limit);
  const nextCursor = hasMore && page.length ? encodeInboxCursor(page[page.length - 1]!) : null;
  for (const requestedId of [request.includeId, centerInclude]) {
    if (!requestedId || page.some(row => row.id === requestedId)) continue;
    const target = db.select().from(inboxMessages).where(eq(inboxMessages.id, requestedId)).get();
    if (target) page.unshift(target);
  }
  return okResult({ items: enrichInboxRows(page), total, nextCursor });
}

type InboxSummaryRow = Pick<InboxMessageRow, 'id' | 'accountId' | 'matchedContactId' | 'fromEmail' | 'fromName' | 'to' | 'cc' | 'subject' | 'classification' | 'isRead' | 'receivedAt' | 'myRole'>;

function inboxSummaryDateKey(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function addInboxSummaryCount(map: Record<string, InboxSummaryCount>, key: string, unread: boolean, latestAt: number, email?: string): void {
  if (!key) return;
  const current = map[key] ?? { total: 0, unread: 0, latestAt: 0 };
  current.total += 1;
  if (unread) current.unread += 1;
  current.latestAt = Math.max(current.latestAt ?? 0, latestAt);
  if (email) current.email = email;
  map[key] = current;
}

/** Counts the whole scoped mailbox once, so the active classification/search cannot shrink the sidebar. */
export function inboxSummary(request?: InboxSummaryRequest): Result<InboxSummary> {
  if (request != null && (typeof request !== 'object' || Array.isArray(request))) return failResult('无效的邮件汇总请求');
  const allowed = ['accountId', 'startAt', 'endAt'];
  if (request && Object.keys(request).some(key => !allowed.includes(key))) return failResult('邮件汇总包含未知参数');
  if (request?.accountId !== undefined && (!Number.isSafeInteger(request.accountId) || request.accountId <= 0)) return failResult('邮件账号无效');
  for (const value of [request?.startAt, request?.endAt]) if (value !== undefined && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) return failResult('邮件日期范围无效');

  const conditions: string[] = [];
  const params: unknown[] = [];
  if (request?.accountId) { conditions.push('m.account_id = ?'); params.push(request.accountId); }
  if (request?.startAt) { conditions.push('m.received_at >= ?'); params.push(request.startAt); }
  if (request?.endAt) { conditions.push('m.received_at < ?'); params.push(request.endAt); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const raw = getRawDb();
  const columns = 'm.id, m.account_id AS accountId, m.matched_contact_id AS matchedContactId, m.from_email AS fromEmail, m.from_name AS fromName, m."to" AS "to", m."cc" AS "cc", m.subject, m.classification, m.is_read AS isRead, m.received_at AS receivedAt, m.my_role AS myRole';
  const rows = raw.prepare(`SELECT ${columns} FROM inbox_messages m ORDER BY m.received_at DESC, m.id DESC`).all() as InboxSummaryRow[];
  const accountEmails = new Map<number, string>();
  for (const account of raw.prepare('SELECT id, email FROM email_accounts').all() as Array<{ id: number; email: string }>) accountEmails.set(Number(account.id), account.email);

  const byClassification: Record<string, InboxSummaryCount> = {};
  const byDate: Record<string, InboxSummaryCount> = {};
  const byAccount: Record<string, InboxSummaryCount> = {};
  const latestByConversation = new Map<string, InboxSummaryRow>();
  const scopeStart = request?.startAt ? Date.parse(request.startAt) : null;
  const scopeEnd = request?.endAt ? Date.parse(request.endAt) : null;
  let unread = 0;
  for (const row of rows) {
    const isUnread = !row.isRead;
    const latestAt = Date.parse(row.receivedAt) || 0;
    const accountKey = row.accountId ? String(row.accountId) : row.fromEmail;
    const accountEmail = accountEmails.get(Number(row.accountId));
    addInboxSummaryCount(byAccount, accountKey, isUnread, latestAt, accountEmail);
    const inScope = (!request?.accountId || Number(row.accountId) === request.accountId)
      && (scopeStart === null || latestAt >= scopeStart)
      && (scopeEnd === null || latestAt < scopeEnd);
    if (!inScope) continue;
    if (isUnread) unread += 1;
    addInboxSummaryCount(byClassification, row.classification || 'other', isUnread, latestAt);
    addInboxSummaryCount(byDate, inboxSummaryDateKey(row.receivedAt), isUnread, latestAt);
    const conversationKey = inboxConversationKeyForRow(row, accountEmail ?? null);
    if (!latestByConversation.has(conversationKey)) latestByConversation.set(conversationKey, row);
  }

  const labelCounts: Record<string, number> = {};
  for (const label of raw.prepare(`SELECT ml.label_id AS labelId, COUNT(*) AS count FROM inbox_message_labels ml JOIN inbox_messages m ON m.id = ml.message_id ${where} GROUP BY ml.label_id`).all(...params) as Array<{ labelId: number; count: number }>) {
    labelCounts[String(label.labelId)] = Number(label.count) || 0;
  }
  const pinnedRows = raw.prepare(`SELECT ${columns} FROM inbox_messages m JOIN inbox_pinned_messages p ON p.message_id = m.id ${where} ORDER BY m.received_at DESC, m.id DESC`).all(...params) as InboxSummaryRow[];

  return okResult({
    total: Object.values(byClassification).reduce((sum, count) => sum + count.total, 0),
    allTotal: Object.values(byAccount).reduce((sum, count) => sum + count.total, 0),
    unread,
    byClassification,
    byDate,
    byAccount,
    labels: labelCounts,
    pinned: pinnedRows.length,
    conversations: enrichInboxRows([...latestByConversation.values()] as unknown as InboxMessageRow[]),
    pinnedItems: enrichInboxRows(pinnedRows as unknown as InboxMessageRow[]),
  });
}

export function setInboxTodoState(input: InboxTodoStateRequest): Result<InboxTodoStateResult> {
  if (!input || !Number.isSafeInteger(input.messageId) || input.messageId <= 0) return failResult('邮件 ID 无效');
  if (input.state !== 'open' && input.state !== 'done') return failResult('待办状态无效');
  if (!validWriteKey(input.idempotencyKey)) return failResult('请求编号无效');
  const raw = getRawDb();
  const exists = raw.prepare('SELECT 1 FROM inbox_messages WHERE id=?').get(input.messageId);
  if (!exists) return failResult('邮件不存在');
  try {
    const prior = raw.prepare('SELECT message_id AS messageId,state FROM inbox_todo_states WHERE operation_key=?')
      .get(input.idempotencyKey) as { messageId: number; state: InboxTodoState } | undefined;
    if (prior) {
      if (Number(prior.messageId) !== input.messageId) return failResult('请求编号已用于其他邮件');
      if (prior.state !== input.state) return failResult('请求编号与已有待办操作不一致');
      return okResult({ messageId: input.messageId, state: prior.state, changed: false });
    }
    const current = raw.prepare('SELECT state FROM inbox_todo_states WHERE message_id=?').get(input.messageId) as { state: InboxTodoState } | undefined;
    const changed = current?.state !== input.state;
    raw.prepare(`INSERT INTO inbox_todo_states(message_id,state,operation_key,updated_at)
      VALUES(?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(message_id) DO UPDATE SET state=excluded.state,operation_key=excluded.operation_key,updated_at=CURRENT_TIMESTAMP`)
      .run(input.messageId, input.state, input.idempotencyKey);
    if (changed) wakeAssistant('inbox-todo');
    return okResult({ messageId: input.messageId, state: input.state, changed });
  } catch (error) {
    Log.warn('inbox.todo', `本地待办状态保存失败: ${error instanceof Error ? error.message : String(error)}`);
    return failResult('待办状态保存失败');
  }
}

const INBOX_TODO_BATCH_LIMIT = 5000;
const INBOX_DROP_BATCH_LIMIT = 5000;

export function setInboxTodoStateBatch(input: InboxTodoBatchRequest): Result<InboxTodoBatchResult> {
  if (!input || !Array.isArray(input.messageIds)) return failResult('邮件 ID 列表无效');
  if (input.state !== 'open' && input.state !== 'done') return failResult('待办状态无效');
  if (!validWriteKey(input.idempotencyKey)) return failResult('请求编号无效');
  const messageIds = [...new Set(input.messageIds)];
  if (messageIds.length === 0) return failResult('没有需要处理的待办');
  if (messageIds.length > INBOX_TODO_BATCH_LIMIT) return failResult(`一次最多处理 ${INBOX_TODO_BATCH_LIMIT} 项待办`);
  if (messageIds.some(id => !Number.isSafeInteger(id) || id <= 0)) return failResult('邮件 ID 无效');

  const raw = getRawDb();
  try {
    const updated = raw.transaction(() => {
      const exists = raw.prepare('SELECT 1 FROM inbox_messages WHERE id=?');
      const prior = raw.prepare('SELECT message_id AS messageId,state FROM inbox_todo_states WHERE operation_key=?');
      const current = raw.prepare('SELECT state FROM inbox_todo_states WHERE message_id=?');
      const write = raw.prepare(`INSERT INTO inbox_todo_states(message_id,state,operation_key,updated_at)
        VALUES(?,?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(message_id) DO UPDATE SET state=excluded.state,operation_key=excluded.operation_key,updated_at=CURRENT_TIMESTAMP`);
      let changedCount = 0;
      for (const messageId of messageIds) {
        if (!exists.get(messageId)) throw new Error(`邮件不存在: ${messageId}`);
        const operationKey = `${input.idempotencyKey}:${messageId}`;
        const previous = prior.get(operationKey) as { messageId: number; state: InboxTodoState } | undefined;
        if (previous) {
          if (Number(previous.messageId) !== messageId || previous.state !== input.state) {
            throw new Error('请求编号与已有待办操作不一致');
          }
          continue;
        }
        const previousState = current.get(messageId) as { state: InboxTodoState } | undefined;
        if (previousState?.state !== input.state) changedCount += 1;
        write.run(messageId, input.state, operationKey);
      }
      if (input.state === 'done') {
        const clearConversationTodo = raw.prepare("DELETE FROM inbox_conversation_states WHERE source_message_id=? AND state='todo'");
        for (const messageId of messageIds) clearConversationTodo.run(messageId);
      }
      return changedCount;
    })();
    if (updated > 0) wakeAssistant('inbox-todo-batch');
    return okResult({ messageIds, updated, state: input.state });
  } catch (error) {
    Log.warn('inbox.todo', `批量待办状态保存失败: ${error instanceof Error ? error.message : String(error)}`);
    return failResult(error instanceof Error ? error.message : '批量待办状态保存失败');
  }
}

export function setInboxMessagesLabelsBatch(input: InboxMessagesLabelsBatchRequest): Result<{ messageIds: number[]; updated: number; labelIds: number[] }> {
  if (!input || !Array.isArray(input.messageIds) || !Array.isArray(input.labelIds) || !validWriteKey(input.idempotencyKey)) {
    return failResult('批量文件夹请求无效');
  }
  const messageIds = [...new Set(input.messageIds)];
  if (!messageIds.length || messageIds.length > INBOX_DROP_BATCH_LIMIT || messageIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return failResult('邮件 ID 列表无效');
  }
  if (input.labelIds.some(id => !Number.isSafeInteger(id) || id <= 0)) return failResult('文件夹 ID 无效');
  const labelIds = [...new Set(input.labelIds)].sort((left, right) => left - right);
  const raw = getRawDb();
  try {
    const updated = raw.transaction(() => {
      if (labelIds.length > 0) {
        const placeholders = labelIds.map(() => '?').join(',');
        const found = raw.prepare(`SELECT COUNT(*) AS count FROM inbox_labels WHERE status = 'active' AND id IN (${placeholders})`).get(...labelIds) as { count: number };
        if (Number(found.count) !== labelIds.length) throw new Error('文件夹不存在');
      }
      const exists = raw.prepare('SELECT 1 FROM inbox_messages WHERE id=?');
      const prior = raw.prepare('SELECT result_json AS resultJson FROM inbox_label_operations WHERE operation_key=?');
      const remove = raw.prepare('DELETE FROM inbox_message_labels WHERE message_id=?');
      const insert = raw.prepare('INSERT OR IGNORE INTO inbox_message_labels (message_id,label_id) VALUES (?,?)');
      let changed = 0;
      for (const messageId of messageIds) {
        if (!exists.get(messageId)) throw new Error('邮件不存在');
        const operationKey = `${input.idempotencyKey}:${messageId}`;
        if (prior.get(operationKey)) continue;
        remove.run(messageId);
        for (const labelId of labelIds) insert.run(messageId, labelId);
        storeLabelOperation(raw, operationKey, { labelIds, messageId });
        changed += 1;
      }
      return changed;
    })();
    return okResult({ messageIds, updated, labelIds });
  } catch (error) {
    const message = error instanceof Error ? error.message : '批量文件夹保存失败';
    return failResult(message === '邮件不存在' || message === '文件夹不存在' ? message : '批量文件夹保存失败');
  }
}

export function setInboxMessagesPinnedBatch(input: InboxMessagesPinBatchRequest): Result<{ messageIds: number[]; updated: number; pinned: boolean }> {
  if (!input || !Array.isArray(input.messageIds) || typeof input.pinned !== 'boolean' || !validWriteKey(input.idempotencyKey)) {
    return failResult('批量置顶请求无效');
  }
  const messageIds = [...new Set(input.messageIds)];
  if (!messageIds.length || messageIds.length > INBOX_DROP_BATCH_LIMIT || messageIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return failResult('邮件 ID 列表无效');
  }
  const raw = getRawDb();
  try {
    const updated = raw.transaction(() => {
      const exists = raw.prepare('SELECT 1 FROM inbox_messages WHERE id=?');
      const insert = raw.prepare('INSERT OR IGNORE INTO inbox_pinned_messages (message_id) VALUES (?)');
      const remove = raw.prepare('DELETE FROM inbox_pinned_messages WHERE message_id=?');
      let changed = 0;
      for (const messageId of messageIds) {
        if (!exists.get(messageId)) throw new Error('邮件不存在');
        const changes = input.pinned ? insert.run(messageId).changes : remove.run(messageId).changes;
        changed += Number(changes) || 0;
      }
      return changed;
    })();
    return okResult({ messageIds, updated, pinned: input.pinned });
  } catch (error) {
    return failResult(error instanceof Error && error.message === '邮件不存在' ? error.message : '批量置顶保存失败');
  }
}

export function setInboxConversationStateBatch(input: InboxConversationStateBatchRequest): Result<InboxConversationStateBatchResult> {
  if (!input || !Array.isArray(input.messageIds) || !validWriteKey(input.idempotencyKey)) return failResult('会话分类请求无效');
  if (input.state !== null && !['todo', 'needs_reply', 'waiting_other', 'important'].includes(input.state)) return failResult('会话分类无效');
  const messageIds = [...new Set(input.messageIds)];
  if (!messageIds.length || messageIds.length > INBOX_DROP_BATCH_LIMIT || messageIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return failResult('邮件 ID 列表无效');
  }
  const raw = getRawDb();
  try {
    const updated = raw.transaction(() => {
      const rows = raw.prepare(`SELECT m.id,m.classification,m.from_email AS fromEmail,m."to",m.cc,m.subject,a.email AS accountEmail
        FROM inbox_messages m LEFT JOIN email_accounts a ON a.id=m.account_id
        WHERE m.id IN (${messageIds.map(() => '?').join(',')})`).all(...messageIds) as Array<Pick<InboxMessageRow, 'id' | 'classification' | 'fromEmail' | 'to' | 'cc' | 'subject'> & { accountEmail: string | null }>;
      if (rows.length !== messageIds.length) throw new Error('邮件不存在');
      const byKey = new Map<string, { sourceMessageId: number }>();
      for (const row of rows) {
        const key = inboxConversationKeyForRow(row, row.accountEmail);
        if (!byKey.has(key)) byKey.set(key, { sourceMessageId: row.id });
      }
      const upsert = raw.prepare(`INSERT INTO inbox_conversation_states(conversation_key,state,source_message_id,operation_key,updated_at)
        VALUES(?,?,?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(conversation_key) DO UPDATE SET state=excluded.state,source_message_id=excluded.source_message_id,operation_key=excluded.operation_key,updated_at=CURRENT_TIMESTAMP`);
      const clear = raw.prepare('DELETE FROM inbox_conversation_states WHERE conversation_key=?');
      for (const [key, value] of byKey) {
        if (input.state === null) clear.run(key);
        else upsert.run(key, input.state, value.sourceMessageId, `${input.idempotencyKey}:${key}`);
      }
      return byKey.size;
    })();
    wakeAssistant('inbox-conversation-state');
    return okResult({ messageIds, updated, state: input.state });
  } catch (error) {
    Log.warn('inbox.conversationState', `会话分类保存失败: ${error instanceof Error ? error.message : String(error)}`);
    return failResult(error instanceof Error && error.message === '邮件不存在' ? error.message : '会话分类保存失败');
  }
}

function validInboxLabelName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 24;
}

function validInboxLabelColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function inboxFolderColor(name: string): string {
  const hash = [...name].reduce((total, char) => (total * 31 + char.charCodeAt(0)) >>> 0, 0);
  return INBOX_FOLDER_COLORS[hash % INBOX_FOLDER_COLORS.length]!;
}

function validWriteKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 8;
}

function cachedLabelOperation<T>(raw: ReturnType<typeof getRawDb>, operationKey: string): T | null {
  const row = raw.prepare('SELECT result_json FROM inbox_label_operations WHERE operation_key = ?').get(operationKey) as { result_json: string } | undefined;
  return row ? JSON.parse(row.result_json) as T : null;
}

function storeLabelOperation(raw: ReturnType<typeof getRawDb>, operationKey: string, result: unknown): void {
  raw.prepare('INSERT INTO inbox_label_operations (operation_key, result_json) VALUES (?, ?)').run(operationKey, JSON.stringify(result));
  raw.prepare("DELETE FROM inbox_label_operations WHERE created_at < datetime('now', '-30 days')").run();
}

export function listInboxLabels(): Result<InboxLabel[]> {
  const rows = getRawDb().prepare(`
    SELECT l.id AS labelId, l.name, l.color, l.source, l.status, l.created_at AS createdAt, l.updated_at AS updatedAt,
           COUNT(DISTINCT ml.message_id) AS count,
           (SELECT COUNT(*) FROM inbox_label_candidates c WHERE c.label_id = l.id) AS candidateCount
    FROM inbox_labels l
    LEFT JOIN inbox_message_labels ml ON ml.label_id = l.id
    GROUP BY l.id
    ORDER BY CASE l.status WHEN 'active' THEN 0 ELSE 1 END, l.name COLLATE NOCASE ASC
  `).all() as Array<InboxLabel & { count: number; candidateCount: number }>;
  return okResult(rows.map(row => ({ ...row, count: Number(row.count) || 0, candidateCount: Number(row.candidateCount) || 0 })));
}

export function saveInboxLabel(input: InboxLabelSaveRequest): Result<InboxLabel> {
  if (!input || !validInboxLabelName(input.name) || !validInboxLabelColor(input.color) || !validWriteKey(input.idempotencyKey)) {
    return failResult('标签名称、颜色或请求编号无效');
  }
  if (input.labelId !== undefined && (!Number.isSafeInteger(input.labelId) || input.labelId <= 0)) return failResult('标签 ID 无效');
  const name = input.name.trim();
  const raw = getRawDb();
  try {
    const label = raw.transaction(() => {
      const cached = cachedLabelOperation<InboxLabel>(raw, input.idempotencyKey);
      if (cached) return cached;
      const duplicate = raw.prepare('SELECT id FROM inbox_labels WHERE lower(name) = lower(?) AND (? IS NULL OR id <> ?) LIMIT 1')
        .get(name, input.labelId ?? null, input.labelId ?? null) as { id: number } | undefined;
      if (duplicate) throw new Error('标签名称已存在');
      if (input.labelId) {
        const changed = raw.prepare('UPDATE inbox_labels SET name = ?, color = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(name, input.color.toLowerCase(), input.labelId).changes;
        if (!changed) throw new Error('标签不存在');
      } else {
        raw.prepare("INSERT INTO inbox_labels (name, color, source, status) VALUES (?, ?, 'user', 'active')").run(name, input.color.toLowerCase());
        raw.prepare('DELETE FROM inbox_folder_suggestion_dismissals WHERE normalized_name = lower(?)').run(name);
      }
      const id = input.labelId ?? Number((raw.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
      const result = raw.prepare(`
        SELECT l.id AS labelId, l.name, l.color, l.source, l.status, l.created_at AS createdAt, l.updated_at AS updatedAt,
               COUNT(DISTINCT ml.message_id) AS count,
               (SELECT COUNT(*) FROM inbox_label_candidates c WHERE c.label_id = l.id) AS candidateCount
        FROM inbox_labels l LEFT JOIN inbox_message_labels ml ON ml.label_id = l.id
        WHERE l.id = ? GROUP BY l.id
      `).get(id) as InboxLabel;
      const normalized = { ...result, count: Number(result.count) || 0, candidateCount: Number(result.candidateCount) || 0 };
      storeLabelOperation(raw, input.idempotencyKey, normalized);
      return normalized;
    })();
    return okResult(label);
  } catch (error) {
    const message = error instanceof Error ? error.message : '标签保存失败';
    return failResult(message === 'UNIQUE constraint failed: index \'idx_inbox_labels_name\'' ? '标签名称已存在' : message);
  }
}

export function deleteInboxLabel(input: InboxLabelDeleteRequest): Result<{ deleted: boolean }> {
  if (!input || !Number.isSafeInteger(input.labelId) || input.labelId <= 0 || !validWriteKey(input.idempotencyKey)) return failResult('标签请求无效');
  const raw = getRawDb();
  try {
    const deleted = raw.transaction(() => {
      const cached = cachedLabelOperation<{ deleted: boolean }>(raw, input.idempotencyKey);
      if (cached) return cached.deleted;
      const label = raw.prepare('SELECT name, source FROM inbox_labels WHERE id = ?').get(input.labelId) as { name: string; source: string } | undefined;
      if (label?.source === 'ai') raw.prepare('INSERT OR REPLACE INTO inbox_folder_suggestion_dismissals (normalized_name, dismissed_at) VALUES (lower(?), CURRENT_TIMESTAMP)').run(label.name);
      raw.prepare('DELETE FROM inbox_message_labels WHERE label_id = ?').run(input.labelId);
      const result = { deleted: raw.prepare('DELETE FROM inbox_labels WHERE id = ?').run(input.labelId).changes > 0 };
      storeLabelOperation(raw, input.idempotencyKey, result);
      return result.deleted;
    })();
    return okResult({ deleted });
  } catch (error) {
    Log.error('inbox.labels', '标签删除失败', error instanceof Error ? error.stack : undefined);
    return failResult('标签删除失败');
  }
}

export function setInboxMessageLabels(input: InboxMessageLabelsRequest): Result<{ labelIds: number[] }> {
  if (!input || !Number.isSafeInteger(input.messageId) || input.messageId <= 0 || !validWriteKey(input.idempotencyKey) || !Array.isArray(input.labelIds)) {
    return failResult('邮件标签请求无效');
  }
  if (input.labelIds.some(id => !Number.isSafeInteger(id) || id <= 0)) return failResult('标签 ID 无效');
  const labelIds = [...new Set(input.labelIds)].sort((left, right) => left - right);
  const raw = getRawDb();
  try {
    raw.transaction(() => {
      const cached = cachedLabelOperation<{ labelIds: number[] }>(raw, input.idempotencyKey);
      if (cached) return;
      const message = raw.prepare('SELECT id FROM inbox_messages WHERE id = ?').get(input.messageId);
      if (!message) throw new Error('邮件不存在');
      if (labelIds.length > 0) {
        const placeholders = labelIds.map(() => '?').join(',');
        const found = raw.prepare(`SELECT COUNT(*) AS count FROM inbox_labels WHERE status = 'active' AND id IN (${placeholders})`).get(...labelIds) as { count: number };
        if (Number(found.count) !== labelIds.length) throw new Error('标签不存在');
      }
      raw.prepare('DELETE FROM inbox_message_labels WHERE message_id = ?').run(input.messageId);
      const insert = raw.prepare('INSERT OR IGNORE INTO inbox_message_labels (message_id, label_id) VALUES (?, ?)');
      for (const labelId of labelIds) insert.run(input.messageId, labelId);
      storeLabelOperation(raw, input.idempotencyKey, { labelIds });
    })();
    return okResult({ labelIds });
  } catch (error) {
    const message = error instanceof Error ? error.message : '邮件标签保存失败';
    return failResult(message === '邮件不存在' || message === '标签不存在' ? message : '邮件标签保存失败');
  }
}

export function suggestInboxFolders(input: InboxFolderSuggestionRequest): Result<{ created: number }> {
  if (!input || !validWriteKey(input.idempotencyKey) || !Array.isArray(input.suggestions) || input.suggestions.length === 0 || input.suggestions.length > 12) {
    return failResult('文件夹建议请求无效');
  }
  const suggestions = input.suggestions.map(suggestion => ({
    name: typeof suggestion?.name === 'string' ? suggestion.name.trim() : '',
    messageIds: Array.isArray(suggestion?.messageIds) ? [...new Set(suggestion.messageIds)] : [],
  }));
  if (suggestions.some(suggestion => !validInboxLabelName(suggestion.name) || suggestion.messageIds.length < 2
    || suggestion.messageIds.some(id => !Number.isSafeInteger(id) || id <= 0))) {
    return failResult('文件夹建议内容无效');
  }
  const raw = getRawDb();
  try {
    const created = raw.transaction(() => {
      const cached = cachedLabelOperation<{ created: number }>(raw, input.idempotencyKey);
      if (cached) return cached.created;
      let count = 0;
      const insertCandidate = raw.prepare('INSERT OR IGNORE INTO inbox_label_candidates (label_id, message_id) SELECT ?, id FROM inbox_messages WHERE id = ?');
      for (const suggestion of suggestions) {
        const duplicate = raw.prepare('SELECT id FROM inbox_labels WHERE lower(name) = lower(?) LIMIT 1').get(suggestion.name);
        const dismissed = raw.prepare('SELECT 1 FROM inbox_folder_suggestion_dismissals WHERE normalized_name = lower(?)').get(suggestion.name);
        if (duplicate || dismissed) continue;
        raw.prepare("INSERT INTO inbox_labels (name, color, source, status) VALUES (?, ?, 'ai', 'suggested')")
          .run(suggestion.name, inboxFolderColor(suggestion.name));
        const labelId = Number((raw.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id);
        for (const messageId of suggestion.messageIds) insertCandidate.run(labelId, messageId);
        count++;
      }
      storeLabelOperation(raw, input.idempotencyKey, { created: count });
      return count;
    })();
    return okResult({ created });
  } catch (error) {
    Log.error('inbox.folders', 'AI 文件夹建议保存失败', error instanceof Error ? error.stack : undefined);
    return failResult('AI 文件夹建议保存失败');
  }
}

export function confirmInboxFolder(input: InboxFolderConfirmRequest): Result<{ labelId: number; assigned: number }> {
  if (!input || !Number.isSafeInteger(input.labelId) || input.labelId <= 0 || !validWriteKey(input.idempotencyKey)) {
    return failResult('文件夹确认请求无效');
  }
  const raw = getRawDb();
  try {
    const result = raw.transaction(() => {
      const cached = cachedLabelOperation<{ labelId: number; assigned: number }>(raw, input.idempotencyKey);
      if (cached) return cached;
      const label = raw.prepare("SELECT id FROM inbox_labels WHERE id = ? AND source = 'ai' AND status = 'suggested'").get(input.labelId);
      if (!label) throw new Error('建议文件夹不存在');
      const assigned = raw.prepare('INSERT OR IGNORE INTO inbox_message_labels (message_id, label_id) SELECT message_id, label_id FROM inbox_label_candidates WHERE label_id = ?').run(input.labelId).changes;
      raw.prepare("UPDATE inbox_labels SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(input.labelId);
      raw.prepare('DELETE FROM inbox_label_candidates WHERE label_id = ?').run(input.labelId);
      const confirmed = { labelId: input.labelId, assigned };
      storeLabelOperation(raw, input.idempotencyKey, confirmed);
      return confirmed;
    })();
    return okResult(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : '文件夹确认失败';
    return failResult(message === '建议文件夹不存在' ? message : '文件夹确认失败');
  }
}

export function setInboxMessagePinned(input: InboxPinMessageRequest): Result<{ pinned: boolean }> {
  if (!input || !Number.isSafeInteger(input.messageId) || input.messageId <= 0 || typeof input.pinned !== 'boolean' || !validWriteKey(input.idempotencyKey)) {
    return failResult('邮件置顶请求无效');
  }
  const raw = getRawDb();
  try {
    const pinned = raw.transaction(() => {
      const cached = cachedLabelOperation<{ pinned: boolean }>(raw, input.idempotencyKey);
      if (cached) return cached.pinned;
      const message = raw.prepare('SELECT id FROM inbox_messages WHERE id = ?').get(input.messageId);
      if (!message) throw new Error('邮件不存在');
      if (input.pinned) raw.prepare('INSERT OR IGNORE INTO inbox_pinned_messages (message_id) VALUES (?)').run(input.messageId);
      else raw.prepare('DELETE FROM inbox_pinned_messages WHERE message_id = ?').run(input.messageId);
      storeLabelOperation(raw, input.idempotencyKey, { pinned: input.pinned });
      return input.pinned;
    })();
    return okResult({ pinned });
  } catch (error) {
    const message = error instanceof Error ? error.message : '邮件置顶保存失败';
    return failResult(message === '邮件不存在' ? message : '邮件置顶保存失败');
  }
}

export function setInboxReadState(input: InboxReadStateRequest): Result<{ updated: number }> {
  if (!input || !Array.isArray(input.messageIds) || typeof input.read !== 'boolean' || !validWriteKey(input.idempotencyKey)) {
    return failResult('邮件已读状态请求无效');
  }
  const messageIds = [...new Set(input.messageIds)];
  if (!messageIds.length || messageIds.length > INBOX_READ_STATE_BATCH_MAX || messageIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return failResult('邮件已读状态请求无效');
  }
  const raw = getRawDb();
  try {
    const updated = raw.transaction(() => {
      const cached = cachedLabelOperation<{ updated: number }>(raw, input.idempotencyKey);
      if (cached) return cached.updated;
      const placeholders = messageIds.map(() => '?').join(',');
      const rows = raw.prepare(`SELECT id, account_id AS accountId, message_id AS messageId FROM inbox_messages WHERE id IN (${placeholders})`).all(...messageIds) as Array<{ id: number; accountId: number; messageId: string | null }>;
      if (rows.length !== messageIds.length) throw new Error('邮件不存在');
      raw.prepare(`UPDATE inbox_messages SET is_read = ? WHERE id IN (${placeholders})`).run(input.read ? 1 : 0, ...messageIds);
      if (input.read) {
        const upsert = raw.prepare('INSERT INTO inbox_seen_outbox(account_id,message_id) VALUES(?,?) ON CONFLICT(account_id,message_id) DO UPDATE SET last_error=NULL,updated_at=CURRENT_TIMESTAMP');
        for (const row of rows) if (row.accountId && row.messageId) upsert.run(row.accountId, row.messageId);
      } else {
        raw.prepare('DELETE FROM inbox_seen_outbox WHERE message_id IN (SELECT message_id FROM inbox_messages WHERE id IN (' + placeholders + '))').run(...messageIds);
      }
      storeLabelOperation(raw, input.idempotencyKey, { updated: rows.length });
      return rows.length;
    })();
    saveDatabase();
    return okResult({ updated });
  } catch (error) {
    const message = error instanceof Error ? error.message : '邮件已读状态保存失败';
    return failResult(message === '邮件不存在' ? message : '邮件已读状态保存失败');
  }
}

// ── 正文落盘（正文不进库，独立文件存储，参照 Foxmail 索引/正文分离）──

// Modules load before login selects DB_PATH; body storage follows the selected account.
const bodyDirectory = () => path.join(path.dirname(DB_PATH), "bodies");
const BODY_CACHE_VERSION = "2";
const BODY_CACHE_MARKER = ".version";

function bodyFilePath(id: number): string {
  return path.join(bodyDirectory(), `${id}.html`);
}

function ensureBodyCacheVersion(): number | null {
  try {
    const dir = bodyDirectory();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const marker = path.join(dir, BODY_CACHE_MARKER);
    let current = "";
    try { current = fs.readFileSync(marker, "utf-8").trim(); } catch { /* marker will be created below */ }
    if (current !== BODY_CACHE_VERSION) fs.writeFileSync(marker, BODY_CACHE_VERSION, "utf-8");
    return fs.statSync(marker).mtimeMs;
  } catch {
    return null;
  }
}

function bodyCacheFileUsable(file: string): boolean {
  try {
    const markerAt = ensureBodyCacheVersion();
    if (markerAt === null || !fs.existsSync(file)) return false;
    if (fs.statSync(file).mtimeMs < markerAt) return false;
    return !hasMailBodyDecodingDamage(fs.readFileSync(file, 'utf-8').slice(0, 8192));
  } catch {
    return false;
  }
}

/** 正文写入磁盘文件（异步，避免阻塞主进程） */
export async function writeBodyFile(id: number, html: string): Promise<void> {
  if (!html) return;
  const dir=bodyDirectory();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  ensureBodyCacheVersion();
  await fs.promises.writeFile(bodyFilePath(id), html, "utf-8");
  const text = boundedBodyText(html);
  if (inboxCenterContactPort) await syncInboxCenterMessage(id, { bounceText: text });
  indexEmailBody(id, text);
  setImmediate(() => enrichAndNotify(id, text));
}

function boundedBodyText(html: string): string {
  return htmlToText(html.length > BODY_TEXT_LIMIT_CHARS ? html.slice(0, BODY_TEXT_LIMIT_CHARS) : html);
}

function enrichAndNotify(id: number, text: string): void {
  if (!inboxNetworkAllowed()) return; // Offline mailbox reads must not mutate legacy CRM records.
  const result = enrichMatchedMail(id, text);
  if (!result.success || !result.data) return;
  try { pushFn?.("inbox:newMail", { count: 0 }); }
  catch (error) { Log.error("inbox.enrichment", "档案刷新通知失败", error instanceof Error ? error.stack : undefined); }
}

/**
 * 只读本地落盘正文（同步、纯 fs、绝不触发 IMAP）：给上下文注入这类「毫秒级、拿不到就算了」
 * 的场景用。返回 null = 正文没落盘（此时只有 bodyPreview，注入方必须如实标注为预览）。
 */
export function readLocalBodyHtml(id: number): string | null {
  try {
    const file = bodyFilePath(id);
    return bodyCacheFileUsable(file) ? fs.readFileSync(file, "utf-8") : null;
  } catch { return null; }
}

function resetAnalysisForRecoveredBody(id: number): void {
  try {
    getRawDb().prepare(`UPDATE inbox_mail_analyses
      SET status='pending',summary='',next_action=NULL,due_hint=NULL,confidence=0,evidence_json='[]',error=NULL,updated_at=CURRENT_TIMESTAMP
      WHERE message_id=? AND source!='human'`).run(id);
  } catch (error) {
    Log.warn('inbox.analysis', `重置恢复正文后的旧分析失败 id=${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * 邮件分析专用正文：优先本地落盘文件，缺失时按需拉一次 IMAP。
 * 和 getBody 的区别是不触发联系人补全/中心同步等旁路，只返回纯文本。
 */
export async function readBodyTextForAnalysis(id: number): Promise<string | null> {
  const row = getDb().select({
    accountId: inboxMessages.accountId, messageId: inboxMessages.messageId,
    classification: inboxMessages.classification, subject: inboxMessages.subject,
    receivedAt: inboxMessages.receivedAt, fromEmail: inboxMessages.fromEmail,
    bodyPreview: inboxMessages.bodyPreview,
  }).from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  if (!row) return null;
  let html = await readLocalBodyPrefix(id, ANALYSIS_BODY_PREFIX_BYTES);
  if (!html && row.messageId && inboxNetworkAllowed() && imapFetchBodyFn) {
    const fetched = await imapFetchBodyFn(row.accountId, row.messageId, row.classification, {
      id, subject: row.subject, receivedAt: row.receivedAt, fromEmail: row.fromEmail,
    }, { prefetch: true });
    if (fetched.success && fetched.data) html = fetched.data;
  }
  const text = html ? htmlToText(html) : (row.bodyPreview || "");
  return text.trim() || null;
}

/** 分析只需要正文开头；大邮件常夹带十几 MB 内嵌图，读全量会让主进程长时间吃满 CPU。 */
async function readLocalBodyPrefix(id: number, maxBytes: number): Promise<string | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const file = bodyFilePath(id);
    if (!bodyCacheFileUsable(file)) return null;
    handle = await fs.promises.open(file, "r");
    const stat = await handle.stat();
    const length = Math.min(stat.size, maxBytes);
    if (length <= 0) return null;
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString("utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** insert 后立即调用：把正文写入刚插入的邮件（用 last_insert_rowid 拿自增 id） */
export async function writeBodyForLastInsert(html: string): Promise<void> {
  if (!html) return;
  const row = getRawDb().prepare("SELECT last_insert_rowid() AS id").get() as { id: number } | undefined;
  const id = row?.id;
  if (typeof id === "number" && id > 0) await writeBodyFile(id, html);
}

export interface SentReplyRecordInput {
  accountId: number;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  messageId: string;
  occurredAt: string;
  attachmentNames?: string[];
}

/** Persist an in-app reply as a real Sent item so the thread, task and center sync all see it. */
export async function recordSentReply(input: SentReplyRecordInput): Promise<Result<{ id: number; receivedAt: string }>> {
  const account = getDb().select().from(emailAccounts).where(eq(emailAccounts.id, input.accountId)).get();
  if (!account) return failResult('发信账号不存在');
  const recipients = input.to.map(email => email.trim().toLowerCase()).filter(Boolean);
  if (!recipients.length) return failResult('收件人为空');
  const related = new Set<number>();
  for (const email of recipients) {
    const contact = matchExternalContact(email);
    if (contact) related.add(contact.id);
  }
  const contactIds = [...related];
  const primary = contactIds[0] ?? null;
  const attachmentNames = (input.attachmentNames ?? []).filter(Boolean);
  const bodyHtml = input.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
    + (attachmentNames.length ? `<br><br><small>附件：${attachmentNames.join('、')}</small>` : '');
  const preview = input.body.slice(0, 450) + (attachmentNames.length ? ` [附件] ${attachmentNames.join('、')}` : '');
  try {
    const inserted = getDb().insert(inboxMessages).values({
      accountId: input.accountId, messageId: input.messageId,
      fromEmail: account.email, fromName: account.displayName || null,
      subject: input.subject, bodyPreview: preview.slice(0, 500),
      classification: 'sent',
      to: recipients.join(', '), cc: (input.cc ?? []).join(', '),
      matchedContactId: primary, relatedContactIds: contactIds.join(','),
      isRead: 1, receivedAt: input.occurredAt,
    }).run();
    const id = Number(inserted.lastInsertRowid);
    await writeBodyForLastInsert(bodyHtml);
    for (const contactId of contactIds) {
      getDb().insert(interactions).values({
        contactId, type: 'sent', direction: 'outbound', subject: input.subject,
        bodyPreview: `已发送至 ${recipients.join(', ')}`, messageId: input.messageId, accountId: input.accountId,
      }).run();
    }
    saveDatabase();
    return okResult({ id, receivedAt: input.occurredAt });
  } catch (error) {
    Log.warn('inbox.reply', `保存已发送回复失败: ${error instanceof Error ? error.message : String(error)}`);
    return failResult('已发送，但本地记录保存失败');
  }
}

// ── 获取邮件正文 ──

/** 从正文捞联系人回填（点开正文时顺手做，幂等）。
 *  退信：以关联表为准——没关联过则全量补一次（关联+标记+事件一步齐）；
 *  普通邮件：保持旧机会式匹配（正文里第一个在库联系人 → 单列），不建关联不标记。
 *  不补的话：右侧详情靠前端扫正文能显示「已匹配」，左侧列表读的却是 DB 字段 → 标签永远不亮。 */
function backfillMatchFromBody(id: number, current: number | null, classification: string | null, text: string): void {
  let touched = false;
  if (classification === "bounce") {
    // 全文到手再判一次：预览被截断时抓取那轮没认出来的拦截通知，在这里补记（幂等按 messageId）。
    // 命中即整条改道 —— 绝不进 recordBounceMatches，否则通知里「无法发送到」的整串地址会被标成邮箱失效。
    const msg = getDb().select({
      accountId: inboxMessages.accountId, messageId: inboxMessages.messageId, receivedAt: inboxMessages.receivedAt,
    }).from(inboxMessages).where(eq(inboxMessages.id, id)).get();
    if (msg && routeSenderBlockNotice(msg.accountId, msg.messageId, msg.receivedAt, text)) return;
    const linked = getDb().select({ id: inboxBounceMatches.id }).from(inboxBounceMatches)
      .where(eq(inboxBounceMatches.messageId, id)).limit(1).get();
    if (!linked) touched = recordBounceMatches(id, extractBouncedContacts(text)).length > 0;
  } else if (current == null) {
    const cid = extractBouncedContact(text);
    if (cid != null) {
      getDb().update(inboxMessages).set({ matchedContactId: cid }).where(eq(inboxMessages.id, id)).run();
      touched = true;
    }
  }
  if (!touched) return;
  saveDatabase();
  // 推空计数事件：前端监听里 count=0 不弹提示，只刷新列表 → 左侧标签立即亮
  try { pushFn?.("inbox:newMail", { count: 0 }); } catch { /* 推送失败不影响正文返回 */ }
}

/** 邮件 HTML → 可读纯文本：剔 style/script/head 与 data:URI 内嵌图片，块级标签转换行，去标签+解码常见实体，压缩空白 */
export { htmlToText } from "../core/html-text";

function previewBodyHtml(raw: string): string {
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const paragraphs = escaped.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(block => `<p>${block.replace(/\n/g, '<br>')}</p>`).join('');
  return `<div data-prospector-body-source="preview">${paragraphs}</div>`;
}

export async function getBody(id: number): Promise<Result<string>> {
  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");
  const row = getDb().select().from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  if (!row) return failResult("邮件不存在");
  // ① 正文已在磁盘文件 → 直接读（毫秒级，持久，重启后依然秒开）
  const file = bodyFilePath(id);
  if (bodyCacheFileUsable(file)) {
    try {
      const html = await fs.promises.readFile(file, "utf-8");
      const text = inboxNetworkAllowed() || inboxCenterContactPort ? boundedBodyText(html) : "";
      if (inboxNetworkAllowed()) {
        backfillMatchFromBody(row.id, row.matchedContactId, row.classification, html);
        enrichAndNotify(row.id, text);
      }
      if (inboxCenterContactPort) await syncInboxCenterMessage(row.id, { bounceText: text });
      return okResult(html);
    }
    catch (err) { Log.error("inbox.body", `正文文件读取失败 id=${id}`, err instanceof Error ? err.stack : undefined); }
  }
  // ② 懒加载：IMAP 拉单封（fetchBody 内部会落盘文件）
  if (inboxNetworkAllowed() && imapFetchBodyFn) {
    const r = await imapFetchBodyFn(row.accountId, row.messageId, row.classification, { id: row.id, subject: row.subject, receivedAt: row.receivedAt, fromEmail: row.fromEmail });
    if (r.success && r.data) {
      resetAnalysisForRecoveredBody(row.id);
      inboxBodyRecoveredFn?.(row.id);
      if (inboxCenterContactPort) await syncInboxCenterMessage(row.id, { bounceText: htmlToText(r.data) });
      return okResult(r.data);
    }
    if (!row.bodyPreview) return failResult(r.success ? "邮件正文为空" : r.error);
  }
  return okResult(row.bodyPreview ? previewBodyHtml(row.bodyPreview) : "");
}

/** 预加载最近 N 封无正文文件的邮件（限速 ~50ms/封，参考 Foxmail 读条后秒开体验） */
const PREFETCH_BODY_LIMIT = 10;
const PREFETCH_BODY_MAX_BYTES = 32 * 1024 * 1024;
const PREFETCH_MIN_INTERVAL_MS = 15 * 60_000;
const PREFETCH_START_DELAY_MS = 20_000;
const PREFETCH_BODY_INTERVAL_MS = 1_500;
let prefetchLastAt = 0;
let prefetchNewestId = 0;
let prefetchBodiesTask: Promise<void> | null = null;
export function prefetchRecentBodies(limit = PREFETCH_BODY_LIMIT): Promise<void> {
  if (prefetchBodiesTask) return prefetchBodiesTask;
  // New mail should warm immediately; the interval only suppresses repeats over the same set.
  let newestId = 0;
  try {
    const row = getRawDb().prepare('SELECT MAX(id) AS n FROM inbox_messages').get() as { n: number | null } | undefined;
    newestId = Number(row?.n) || 0;
  } catch { /* a missing table just means nothing to prefetch */ }
  if (newestId <= prefetchNewestId && Date.now() - prefetchLastAt < PREFETCH_MIN_INTERVAL_MS) return Promise.resolve();
  prefetchLastAt = Date.now();
  prefetchNewestId = newestId;
  prefetchBodiesTask = prefetchBodies(limit).catch(error => {
    Log.error("inbox.prefetch", "正文预加载失败", error instanceof Error ? error.stack : undefined);
  }).finally(() => { prefetchBodiesTask = null; });
  return prefetchBodiesTask;
}
async function prefetchBodies(limit: number): Promise<void> {
  if (!imapFetchBodyFn || !inboxNetworkAllowed()) return;
  const rows = getDb().select({ id: inboxMessages.id, accountId: inboxMessages.accountId, messageId: inboxMessages.messageId, classification: inboxMessages.classification })
    .from(inboxMessages)
    .where(sql`${inboxMessages.messageId} IS NOT NULL`)
    .orderBy(desc(inboxMessages.receivedAt))
    .limit(limit)
    .all();
  let loaded = 0;
  let loadedBytes = 0;
  for (const r of rows) {
    if (!inboxNetworkAllowed()) break;
    if (!r.messageId) continue;
    if (bodyCacheFileUsable(bodyFilePath(r.id))) continue; // 当前缓存版本才跳过
    try {
      const result = await imapFetchBodyFn(r.accountId, r.messageId, r.classification, undefined, { prefetch: true });
      loaded++;
      if (result.success && result.data) loadedBytes += Buffer.byteLength(result.data, "utf8");
      await new Promise(res => setTimeout(res, PREFETCH_BODY_INTERVAL_MS));
      if (loadedBytes >= PREFETCH_BODY_MAX_BYTES) break;
    } catch { /* 单封失败跳过 */ }
  }
  if (loaded > 0) Log.info("inbox.prefetch", `预加载 ${loaded}/${rows.length} 封正文（${Math.round(loadedBytes / 1024 / 1024)} MB）`);
}

/** 退信原文到手后的落地处理：提取被退联系人 → 回填 matchedContactId → 正文落盘 → 标记联系人退信。
 *  抓取阶段拿到 raw source 时调用（DSN 段只在原文里，mailparser 会把它归到 attachments）。
 *  返回 true 表示本次新匹配到了联系人。 */
export async function applyBounceSource(
  messageId: string, accountId: number, rawSource: string, html: string, bodyText: string,
): Promise<boolean> {
  const row = getDb().select({ id: inboxMessages.id, matchedContactId: inboxMessages.matchedContactId })
    .from(inboxMessages)
    .where(sql`${inboxMessages.messageId} = ${messageId} AND ${inboxMessages.accountId} = ${accountId}`)
    .get();
  if (!row) return false;

  if (html) {
    try { await writeBodyFile(row.id, html); }
    catch (err) { Log.error("inbox.bounce", `正文落盘失败 id=${row.id}`, err instanceof Error ? err.stack : undefined); }
  }

  getDb().update(inboxMessages).set({ bodyPreview: bodyText.slice(0, 500) })
    .where(eq(inboxMessages.id, row.id)).run();

  // 全员被退一次收齐（群发退信可通知多个失败收件人）——
  // 关联表 + 标记退信 + bounced 事件的下游链都在 recordBounceMatches 里
  const fresh = recordBounceMatches(row.id, extractBouncedContacts(rawSource));
  saveDatabase();
  if (inboxCenterContactPort) await syncInboxCenterMessage(row.id, { bounceText: rawSource });
  return fresh.length > 0;
}

/** 补匹配退信联系人（幂等）。
 *  退信 from 是 mailer-daemon，抓取阶段必然匹配不到；被退的真实收件人只在正文里。
 *  口径 = 关联表还没有记录的退信（存量单列值已由迁移种子进表，不会重复处理）。
 *  ponytail: 只扫本地已落盘的正文文件，零网络。缺正文的邮件等 prefetch/点开后落盘，下次拉取再补。 */
export async function backfillBounceMatches(): Promise<number> {
  const rows = getDb().select({ id: inboxMessages.id }).from(inboxMessages)
    .where(sql`${inboxMessages.classification} = 'bounce'
      AND ${inboxMessages.id} NOT IN (SELECT ${inboxBounceMatches.messageId} FROM ${inboxBounceMatches})`)
    .all();

  let filled = 0;
  for (const r of rows) {
    const file = bodyFilePath(r.id);
    if (!fs.existsSync(file)) continue;
    try {
      const fresh = recordBounceMatches(r.id, extractBouncedContacts(await fs.promises.readFile(file, "utf-8")));
      if (fresh.length) filled++;
    } catch (err) {
      Log.error("inbox.backfill", `正文读取失败 id=${r.id}`, err instanceof Error ? err.stack : undefined);
    }
  }
  if (filled > 0) {
    saveDatabase();
    Log.info("inbox.backfill", `退信补匹配 ${filled}/${rows.length} 封`);
  }
  return filled;
}

/** 一次性迁移：存量 raw_source 正文导出到文件 + 删除列（幂等，启动时调用） */
export async function migrateBodiesOut(): Promise<void> {
  const raw = getRawDb();
  const cols = (raw.prepare("PRAGMA table_info(inbox_messages)").all() as Array<{ name: string }>).map(r => r.name);
  if (!cols.includes("raw_source")) return; // 已迁移过
  const rows = raw.prepare("SELECT id, raw_source FROM inbox_messages WHERE raw_source IS NOT NULL AND raw_source != ''").all() as
    Array<{ id: number; raw_source: string | null }>;
  let n = 0;
  for (const r of rows) {
    const id = Number(r.id);
    const html = String(r.raw_source || "");
    if (!id || !html) continue;
    try { await writeBodyFile(id, html); n++; }
    catch (err) { Log.error("inbox.migrate", `正文导出失败 id=${id}`, err instanceof Error ? err.stack : undefined); }
  }
  raw.exec("ALTER TABLE inbox_messages DROP COLUMN raw_source;");
  saveDatabase();
  Log.info("inbox.migrate", `正文出库 ${n} 封 → ${bodyDirectory()}，库已瘦身`);
}

// ── 手动更新邮件分类 ──

export function classifyMessage(id: number, classification: string): Result<void> {
  Log.debug("inbox.classify", `id=${id} type=${classification}`);

  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");
  const valid = ["replied", "bounce", "autoreply", "other", "sent"];
  if (!valid.includes(classification)) return failResult(`无效分类: ${classification}`);

  const existing = getDb().select().from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  if (!existing) return failResult("邮件不存在");
  if (inboxCenterContactPort) {
    if (classification === 'sent' || existing.classification === 'sent' || existing.myRole === 'sender') return failResult('已发邮件不能通过收件分类更改');
    const source = readMailboxSnapshot(id);
    if (!source) return failResult('邮件不存在');
    const saved = recordInboxClassificationChange(inboxCenterContactPort, { ...source, classification });
    if (!saved.success) return saved;
    saveDatabase();
    void replayInboxCenterClassificationChanges().then(result => {
      if (!result.success) Log.warn('inbox.classification', result.error);
    });
    return okResult(undefined);
  }

  getDb().update(inboxMessages).set({ classification })
    .where(eq(inboxMessages.id, id)).run();

  // 回写联系人状态；手动标退信同时进关联表（与一键删除同源）
  if (existing.matchedContactId) {
    if (classification === "bounce") recordBounceMatches(id, [existing.matchedContactId]);
    else if (classification === "autoreply") updateContactStatus(existing.matchedContactId, "autoreply");
  }
  saveDatabase();

  return okResult(undefined);
}

// ── 标记已回复（外部客户端发送后记录）──

export function markReplied(id: number): Result<void> {
  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");
  const existing = getDb().select().from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  if (!existing) return failResult("邮件不存在");
  if (inboxCenterContactPort) return classifyMessage(id, 'replied');

  getDb().update(inboxMessages).set({ classification: "replied" })
    .where(eq(inboxMessages.id, id)).run();

  if (existing.matchedContactId) {
    // 修复：手动标回复写的是 replied/inbound 而非 sent/outbound（原 bug 使「已回复」漏计、
    // 「已发送」虚增）。并加防重：与 fetchInbox/退信事件同口径（contact_id+message_id+type），
    // 避免同一封邮件既被抓取写事件又被手动标记再写一条。
    const dup = existing.messageId
      ? getDb().select({ id: interactions.id }).from(interactions).where(and(
          eq(interactions.contactId, existing.matchedContactId),
          eq(interactions.messageId, existing.messageId),
          eq(interactions.type, "replied"),
        )).get()
      : undefined;
    if (!dup) {
      getDb().insert(interactions).values({
        contactId: existing.matchedContactId,
        type: "replied",
        direction: "inbound",
        subject: `Re: ${existing.subject || ""}`,
        bodyPreview: `已通过外部客户端回复: ${existing.fromEmail}`,
        messageId: existing.messageId,
        accountId: existing.accountId,
      }).run();
    }
    updateContactStatus(existing.matchedContactId, "replied");
  }
  saveDatabase();
  return okResult(undefined);
}

// ── 标记已读 / 删除 ──

/** Pending IMAP \Seen writes persist locally so restart or writeback failure cannot resurrect unread state. */
export function listPendingSeen(accountId: number, limit = PENDING_SEEN_BATCH): Array<{ messageId: string }> {
  return getRawDb().prepare(`SELECT message_id AS messageId FROM inbox_seen_outbox
    WHERE account_id=? ORDER BY updated_at ASC LIMIT ?`).all(accountId, limit) as Array<{ messageId: string }>;
}

export function pendingSeenMessageIds(accountId: number): Set<string> {
  const rows = getRawDb().prepare('SELECT message_id AS messageId FROM inbox_seen_outbox WHERE account_id=?').all(accountId) as Array<{ messageId: string }>;
  return new Set(rows.map(row => row.messageId));
}

export function ackPendingSeen(accountId: number, messageId: string): void {
  getRawDb().prepare('DELETE FROM inbox_seen_outbox WHERE account_id=? AND message_id=?').run(accountId, messageId);
  saveDatabase();
}

export function failPendingSeen(accountId: number, messageId: string, error: string): void {
  getRawDb().prepare(`UPDATE inbox_seen_outbox SET attempts=attempts+1,last_error=?,updated_at=CURRENT_TIMESTAMP
    WHERE account_id=? AND message_id=?`).run(error.slice(0, 300), accountId, messageId);
  saveDatabase();
}

export function markRead(id: number): Result<void> {
  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");
  const row = getDb().select({ accountId: inboxMessages.accountId, messageId: inboxMessages.messageId })
    .from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  getDb().update(inboxMessages).set({ isRead: 1 })
    .where(eq(inboxMessages.id, id)).run();
  if (row?.accountId && row.messageId) {
    getRawDb().prepare(`INSERT INTO inbox_seen_outbox(account_id,message_id) VALUES(?,?)
      ON CONFLICT(account_id,message_id) DO UPDATE SET last_error=NULL,updated_at=CURRENT_TIMESTAMP`).run(row.accountId, row.messageId);
  }
  saveDatabase();
  return okResult(undefined);
}

export function deleteMessage(id: number): Result<void> {
  if (!Number.isInteger(id) || id <= 0) return failResult("无效的 ID");
  const existing = getDb().select().from(inboxMessages).where(eq(inboxMessages.id, id)).get();
  if (!existing) return failResult("邮件不存在");
  // 记录已删除 key（accountId|uid）防止重取
  const key = `${existing.accountId}|${existing.messageId}`;
  const deleted = _readDeleted();
  deleted.add(key);
  _writeDeleted(deleted);
  getDb().delete(inboxMessages).where(eq(inboxMessages.id, id)).run();
  saveDatabase();
  return okResult(undefined);
}

/** 「被退联系人」唯一数据源（规范 §4）：关联表 ∪ 旧单列，只认现存联系人。
 *  INNER 语义（id 必须在 contacts 里）天然把「挂到已消失旧 ID」挡在计数外。
 *  按钮计数、确认弹窗、一键删除三处共用这一个口径 —— 所见 = 所删。 */
function bounceMatchedContactIds(): number[] {
  return getDb().select({ id: contacts.id }).from(contacts)
    .where(sql`${contacts.id} IN (
      SELECT m.contact_id FROM inbox_bounce_matches m
        JOIN inbox_messages i ON i.id = m.message_id AND i.classification = 'bounce'
      UNION
      SELECT i2.matched_contact_id FROM inbox_messages i2
        WHERE i2.classification = 'bounce' AND i2.matched_contact_id IS NOT NULL
    )`).all().map(r => r.id);
}

/** 按钮/确认弹窗现拉：全库同源计数 + 邮箱预览（前 20），弹窗说的就是会删的 */
export function bounceMatchStats(): Result<{ count: number; emails: string[] }> {
  const ids = bounceMatchedContactIds();
  const emails = ids.length
    ? getDb().select({ email: contacts.email }).from(contacts).where(inArray(contacts.id, ids)).all().map(r => r.email)
    : [];
  return okResult({ count: ids.length, emails: emails.slice(0, 20) });
}

/** 某封退信的被退联系人（详情栏「被退联系人」段） */
export function bounceMatchesOf(inboxMessageId: number): Result<Array<{ id: number; email: string; companyName: string | null }>> {
  if (!Number.isInteger(inboxMessageId) || inboxMessageId <= 0) return failResult("无效的 ID");
  const rows = getDb().select({ id: contacts.id, email: contacts.email, companyName: companies.name })
    .from(inboxBounceMatches)
    .innerJoin(contacts, eq(contacts.id, inboxBounceMatches.contactId))
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(eq(inboxBounceMatches.messageId, inboxMessageId))
    .all();
  return okResult(rows);
}

/** 一键删除全部被退联系人：邮件保留仅解关联；不可逆 → 动手前先把整人档案追加归档，归档失败即拒绝删除。 */
export function deleteAllBounce(): Result<{ deleted: number; emails: string[]; archive: string | null }> {
  const ids = bounceMatchedContactIds();
  if (!ids.length) return okResult({ deleted: 0, emails: [], archive: null });
  const db = getDb();
  const people = db.select().from(contacts).where(inArray(contacts.id, ids)).all();
  const archivePath = path.join(path.dirname(DB_PATH), "bounce-delete-archive.jsonl");
  try {
    const now = new Date().toISOString();
    const lines = people.map(p => JSON.stringify({
      deletedAt: now,
      contact: p,
      interactions: db.select().from(interactions).where(eq(interactions.contactId, p.id)).all(),
      crmStages: db.select().from(crmStages).where(eq(crmStages.contactId, p.id)).all(),
      crmRelations: db.select().from(crmRelations).where(or(eq(crmRelations.contactIdA, p.id), eq(crmRelations.contactIdB, p.id))).all(),
      bounceMessageIds: db.select({ messageId: inboxBounceMatches.messageId }).from(inboxBounceMatches)
        .where(eq(inboxBounceMatches.contactId, p.id)).all().map(r => r.messageId),
    }));
    if (!fs.existsSync(path.dirname(archivePath))) fs.mkdirSync(path.dirname(archivePath), { recursive: true });
    fs.appendFileSync(archivePath, lines.join("\n") + "\n", "utf-8");
  } catch (err) {
    return failResult(`删除前归档写入失败，未删除任何人：${err instanceof Error ? err.message : String(err)}`);
  }
  for (const p of people) {
    deleteContactCascade(p.id);
    removeCompanyIfOrphan(p.companyId);   // 与单个删除同口径：名下没人的公司随手清，不留孤儿
  }
  saveDatabase();
  Log.info("inbox.deleteBounce", `已删除 ${people.length} 个被退联系人，归档：${archivePath}`);
  return okResult({ deleted: people.length, emails: people.map(p => p.email), archive: archivePath });
}

// ── 自动抓取 ──

/** IDLE 负责实时推送，低频轮询只做兜底。 */
export function startAutoFetch(intervalMs = 10 * 60 * 1000) {
  if (fetchInterval) clearInterval(fetchInterval);
  Log.info("inbox.auto", `每 ${intervalMs / 1000}s 自动抓取`);
  // P1-4: 轮询防重入 — 上一轮没跑完（如超大积压/慢连接）时跳过本轮，避免并发抓取同账号
  let autoRunning = false;
  // 失败退避：被限流的账号越撞限得越狠 —— 连败 ≥3 降频到每 4 轮、≥12 降频到每 12 轮；成功一轮自动恢复
  let autoTick = 0;
  const run = () => {
    if (!inboxNetworkAllowed()) return;
    if (autoRunning) {
      Log.warn("inbox.auto", "上一轮抓取未结束，本轮跳过");
      return;
    }
    autoRunning = true;
    autoTick++;
    let exclude: number[] = [];
    try {
      exclude = getDb()
        .select({ id: emailAccounts.id, f: emailAccounts.fetchFailCount })
        .from(emailAccounts).where(eq(emailAccounts.isActive, 1)).all()
        .filter(a => a.f >= 3 && autoTick % (a.f >= 12 ? 12 : 4) !== 0)
        .map(a => a.id);
      if (exclude.length) Log.info("inbox.auto", `失败退避：跳过 ${exclude.length} 个连败账号（本第 ${autoTick} 轮）`);
    } catch { /* 查不到就照常全量 */ }
    fetchInbox(undefined, exclude)
      .then(result => {
        if (!result.success) {
          Log.warn("inbox.auto", `自动抓取失败：${result.error}`);
          return;
        }
        return continuePendingInboxSync();
      })
      .catch(err => {
        Log.error("inbox.auto", "自动抓取失败", err instanceof Error ? err.stack : undefined);
      })
      .finally(() => { autoRunning = false; });
  };
  fetchInterval = setInterval(run, intervalMs);
  run();
}

export function stopAutoFetch() {
  if (fetchInterval) {
    clearInterval(fetchInterval);
    fetchInterval = null;
  }
}
