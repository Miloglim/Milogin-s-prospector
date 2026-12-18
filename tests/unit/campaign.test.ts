import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import * as path from "path";
import * as schema from "../../src/main/db/schema";
import { eq } from "drizzle-orm";
import { manualSentTargets } from "../../src/main/services/inbox-net.service";
import * as sendService from "../../src/main/services/send.service";

// ═══════════════════════════════════════════════════════════════
// 发信任务（docs/smart-send-spec.md + 定时器式任务组营销）：
// 资格闸已解除（已触达/已回复照常入队，界面计数提示）、扫描入队、触点推进、
// 回复/退订/bounce 止损、OOO 顺延、
// 跨任务冷却、终态收尾、草稿生命周期、内容模式（fixed 快照）、
// 账号策略（fixed/rotate）、时段覆盖、单日上限、配额顺延。
// 队列入口经 setCampaignQueueFn 注入假件；send.service 打桩
// （变量渲染正确性归 send.service 自己的测试）。
// ═══════════════════════════════════════════════════════════════

type Driz = ReturnType<typeof drizzle<typeof schema>>;
const h = { db: null as unknown as Driz };

// 引擎状态桩：isRunning（扫描器引擎忙检查）与 quota（配额预算）按用例切换
const sendState = vi.hoisted(() => ({
  isRunning: false,
  quota: { ok: true, remaining: -1 as number },
  cancelCalls: [] as Array<{ campaignId: string; error?: string }>,
}));

vi.mock("../../src/main/db", () => ({
  getDb: () => h.db, saveDatabase: () => {}, getRawDb: () => null,
}));
vi.mock("../../src/main/logger", () => ({
  Log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
vi.mock("../../src/main/services/send.service", () => ({
  buildDynamicQueue: vi.fn((contactIds: number[], subject: string, body: string) => ({
    success: true as const,
    data: contactIds.map(cid => ({
      id: `it-${cid}`, companyName: "ACME", companyId: 1,
      recipients: [{ contactId: cid, email: `${cid}@x.com`, name: `C${cid}` }],
      accountId: 1, subject, tplBody: body, contactVars: {}, status: "pending" as const,
    })),
  })),
  getSendStatus: () => ({ success: true as const, data: { isRunning: sendState.isRunning } }),
  getQuotaStatus: () => sendState.quota,
  cancelCampaignQueue: vi.fn((campaignId: string, error?: string) => {
    sendState.cancelCalls.push({ campaignId, error });
    return { success: true as const, data: { cancelled: 0 } };
  }),
  normalizeLang: (l: string | null | undefined) => {
    const u = (l ?? "EN").toUpperCase();
    return u === "ES" ? "ES" : u === "PT" ? "PT" : "EN";
  },
}));

const DDL = `
CREATE TABLE contacts (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL, email text NOT NULL UNIQUE, company_id integer,
  first_name text, last_name text, title text, phone text, linkedin text, country text,
  client_type text, language text,
  stage text DEFAULT 'cold', status text DEFAULT '', tags text, extra text DEFAULT '{}',
  assignee text DEFAULT '', source text DEFAULT 'manual', source_detail text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL);
CREATE TABLE templates (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL, name text NOT NULL, language text NOT NULL,
  subject text NOT NULL, body text NOT NULL, category text, stage text,
  version integer DEFAULT 1 NOT NULL, is_active integer DEFAULT 1 NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL);
CREATE TABLE email_accounts (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  email text NOT NULL UNIQUE, provider text DEFAULT 'smtp' NOT NULL,
  smtp_host text, smtp_port integer, imap_host text, imap_port integer,
  encrypted_pass text NOT NULL, display_name text, signature text,
  consecutive_fails integer DEFAULT 0 NOT NULL,
  circuit_open_at text, circuit_reset_after text, circuit_reason text,
  last_fetch_error text, last_fetch_at text, fetch_fail_count integer DEFAULT 0 NOT NULL,
  is_active integer DEFAULT 1 NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE send_campaigns (
  id text PRIMARY KEY NOT NULL, name text NOT NULL, status text DEFAULT 'running' NOT NULL,
  auto_send integer DEFAULT 1 NOT NULL, target_filter_json text DEFAULT '{}' NOT NULL,
  touch_plan_json text NOT NULL,
  created_by text DEFAULT 'agent' NOT NULL, account_policy text DEFAULT 'rotate' NOT NULL,
  account_ids_json text, schedule_json text, send_mode text DEFAULT 'individual' NOT NULL,
  mode text DEFAULT 'live' NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL);
CREATE TABLE send_campaign_targets (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL, campaign_id text NOT NULL, contact_id integer NOT NULL, center_reference_json text,
  status text DEFAULT 'pending' NOT NULL, round integer DEFAULT 0 NOT NULL, next_touch_at text,
  last_sent_at text, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL);
CREATE TABLE send_queue (
  id text PRIMARY KEY NOT NULL, batch_id text NOT NULL, campaign_id text,
  mode text DEFAULT 'live' NOT NULL,
  company_name text, company_id integer, recipients text NOT NULL,
  account_id integer NOT NULL, account_email text,
  subject text, tpl_body text, contact_vars text,
  send_mode text DEFAULT 'bcc' NOT NULL,
  status text DEFAULT 'pending' NOT NULL, error text, error_kind text, sent_at text,
  tpl_name text, country text, language text, cc text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
`;

let SQLLIB: Awaited<ReturnType<typeof initSqlJs>>;
const daysAgoIso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const daysAheadIso = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

function freshDb(): void {
  const raw: SqlJsDatabase = new SQLLIB.Database();
  raw.exec(DDL);
  h.db = drizzle(raw, { schema });
  h.db.insert(schema.contacts).values([
    { id: 1, email: "a@x.com", firstName: "A", status: "", stage: "cold", language: "EN" },        // 合格
    { id: 2, email: "b@x.com", firstName: "B", status: "replied", stage: "cold", language: "EN" }, // 已回复 → 照常入队
    { id: 3, email: "c@x.com", firstName: "C", status: "reached", stage: "cold", language: "EN" }, // 已触达 → 照常入队
    { id: 4, email: "d@x.com", firstName: "D", status: "", stage: "cold", language: "EN" },        // 合格（cap 用）
  ] as never).run();
  h.db.insert(schema.templates).values([
    { name: "F1 模板", language: "EN", subject: "Hi {{firstName}}", body: "followup one for {{company}}", stage: "followup1" },
    { name: "首信模板", language: "EN", subject: "Hello {{firstName}}", body: "first touch {{company}}", stage: "initial" },
  ]).run();
}

const campaign = await import("../../src/main/services/campaign.service");
type Enqueued = { items: Array<{ subject: string; tplBody: string }>; autoStart: boolean; accountIds?: number[] };
let enqueued: Enqueued[] = [];

/** 统一的队列假件：记录 items/autoStart/accountIds，全部成功 */
function injectQueue(): void {
  enqueued = [];
  sendState.isRunning = false;
  sendState.quota = { ok: true, remaining: -1 };
  campaign.setCampaignQueueFn(async (items, autoStart, opts) => {
    enqueued.push({ items: items as Enqueued["items"], autoStart, accountIds: opts?.accountIds });
    return { success: true, data: { batchId: "b1" } };
  });
}

/** 建一个 2 触点任务（首信 initial + 5 天后 followup1），返回 campaignId */
function seedCampaign(contactIds: number[], autoSend = true): string {
  const r = campaign.createCampaign({
    name: "测试任务", contactIds, autoSend,
    touches: [{ stage: "initial", delayDays: 0 }, { stage: "followup1", delayDays: 5 }],
  });
  if (!r.success) throw new Error(r.error);
  return r.data.id;
}

async function initSql(): Promise<void> {
  if (!SQLLIB) SQLLIB = await initSqlJs({ locateFile: f => path.resolve(process.cwd(), "node_modules/sql.js/dist", f) });
}

describe("createCampaign（资格闸已解除：已回复/已触达照常入队）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it('attaches AI prepared queues to the existing task UI and excludes quota-dropped targets from rescheduling', async () => {
    const item = { id: 'ai-queue', subject: 'AI subject', tplBody: 'Body', recipients: [{ contactId: 1, email: 'a@x.com', name: 'A' }], accountId: 1, companyId: 1, companyName: 'ACME', status: 'pending', contactVars: {} };
    const r = await campaign.enqueuePreparedCampaign({ name: 'AI subject', contactIds: [1, 2], touches: [{ stage: 'initial', delayDays: 0 }] }, [item as never], async items => {
      h.db.insert(schema.sendQueue).values({ id: items[0]!.id, batchId: 'ai-batch', campaignId: items[0]!.campaignId, recipients: JSON.stringify(items[0]!.recipients), accountId: 1 }).run();
      return { success: true, data: { batchId: 'ai-batch', queued: 1, queuedCount: 1, dropped: 1, deferredContactIds: [] } };
    });
    expect(r.success).toBe(true);
    const overview = campaign.getCampaignOverview();
    expect(overview).toMatchObject([{ name: 'AI subject', queuedGroups: 1, autoSend: false }]);
    const targets = h.db.select().from(schema.sendCampaignTargets).all();
    expect(targets.find(t => t.contactId === 1)?.status).toBe('queued');
    expect(targets.find(t => t.contactId === 2)?.status).toBe('skipped');
  });

  it('removes the temporary task if prepared enqueue explicitly fails', async () => {
    const r = await campaign.enqueuePreparedCampaign({ name: 'Failed AI', contactIds: [1], touches: [{ stage: 'initial', delayDays: 0 }] }, [], async () => ({ success: false, error: 'disk full' }));
    expect(r).toMatchObject({ success: false });
    expect(h.db.select().from(schema.sendCampaigns).all()).toEqual([]);
    expect(h.db.select().from(schema.sendCampaignTargets).all()).toEqual([]);
  });

  it("已回复/已触达照常入队；只剔除不在库的联系人", () => {
    const r = campaign.createCampaign({
      name: "t", contactIds: [1, 2, 3, 999], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
    });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ eligible: 3, excluded: 1 });   // 999 不在库；2/3 号照常入队
    const targets = h.db!.select().from(schema.sendCampaignTargets).all();
    expect(targets.map(t => t.contactId)).toEqual([1, 2, 3]);
  });

  it("previewCampaign：reachedReplied 计数供确认卡括号提示", () => {
    const pv = campaign.previewCampaign([1, 2, 3, 999]);
    expect(pv.success).toBe(true);
    expect(pv.data).toMatchObject({ total: 4, eligible: 3, excluded: 1, reachedReplied: 2 });
  });

  it("rejects personalized fixed content in BCC mode before creating a task", () => {
    const r = campaign.createCampaign({
      name: "bcc-variables",
      contactIds: [1],
      sendMode: "bcc",
      touches: [{ stage: "cold", delayDays: 0, mode: "fixed", content: { subject: "Hi {{firstName}}", body: "Hello" } }],
    });
    expect(r).toMatchObject({ success: false });
    expect(r.success ? "" : r.error).toContain("BCC");
    expect(h.db!.select().from(schema.sendCampaigns).all()).toHaveLength(0);
  });

  it("名单全不在库 → 拒建并说明，不落任何行", () => {
    const r = campaign.createCampaign({
      name: "t", contactIds: [998, 999], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
    });
    expect(r.success).toBe(false);
    expect(h.db!.select().from(schema.sendCampaigns).all()).toHaveLength(0);
  });
});

describe("scanDueCampaigns（到期触点 → 入队）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it('offline startup cannot enqueue, and reconnection cannot automatically resume overdue work', async () => {
    let online = false;
    const first = seedCampaign([1], true);
    const second = seedCampaign([4], true);
    campaign.setCampaignNetworkAllowed(() => online);
    vi.useFakeTimers();
    try {
      campaign.startCampaignScheduler(1000);
      await campaign.scanDueCampaigns();
      await vi.advanceTimersByTimeAsync(1000);
      expect(enqueued).toHaveLength(0);
      online = true;
      await vi.advanceTimersByTimeAsync(2000);
      expect(enqueued).toHaveLength(0);
      // Explicit online resume re-enables future ticks for this campaign only.
      expect(campaign.setCampaignStatus(first, 'running')).toMatchObject({ success: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(enqueued).toHaveLength(1);
      expect(h.db.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, second)).get()!.status).toBe('paused');
    } finally {
      campaign.stopCampaignScheduler();
      vi.clearAllTimers();
      vi.useRealTimers();
      campaign.setCampaignNetworkAllowed(() => true);
    }
  });

  it("到期 pending → 组队入队并标 queued；autoSend 透传", async () => {
    const cid = seedCampaign([1], true);
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.autoStart).toBe(true);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("queued");
  });

  it("large due lists are assembled by content batch instead of one queue build per contact", async () => {
    const ids = Array.from({ length: 120 }, (_, index) => index + 100);
    h.db!.insert(schema.contacts).values(ids.map(id => ({
      id,
      email: `bulk-${id}@example.test`,
      firstName: `Bulk${id}`,
      status: "",
      stage: "cold",
      language: "EN",
    })) as never).run();
    const build = vi.mocked(sendService.buildDynamicQueue);
    build.mockClear();
    let eventLoopYielded = false;
    setTimeout(() => { eventLoopYielded = true; }, 0);

    const cid = seedCampaign(ids, true);
    await campaign.scanDueCampaigns();

    expect(eventLoopYielded).toBe(true);
    expect(build).toHaveBeenCalledTimes(1);
    expect(build.mock.calls[0]?.[0]).toHaveLength(ids.length);
    expect(enqueued[0]?.items).toHaveLength(ids.length);
    const targets = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).all();
    expect(targets.filter(target => target.round === 0).every(target => target.status === "queued")).toBe(true);
  });

  it("autoSend=false 透传（入队待人点开始）", async () => {
    seedCampaign([1], false);
    await campaign.scanDueCampaigns();
    expect(enqueued[0]!.autoStart).toBe(false);
  });

  it("无启用模板 → 程序预设句库兜底组装，触点照常入队", async () => {
    const cid = seedCampaign([1], true);
    h.db!.delete(schema.templates).run();          // 素材库空：initial/followup1 都没有用户模板
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);              // assembleEmail 句库兜底，不再因缺模板顺延
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("queued");
  });

  it("资格闸已解除：目标联系人已变 replied → 照常入队（止损只认 onContactSignal 显式信号）", async () => {
    const cid = seedCampaign([1], true);
    h.db!.update(schema.contacts).set({ status: "replied" }).where(eq(schema.contacts.id, 1)).run();
    await campaign.scanDueCampaigns();
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("queued");
    expect(enqueued).toHaveLength(1);
  });

  it("跨任务冷却：联系人已有 queued 触点 → 本轮跳过顺延，不重复入队", async () => {
    seedCampaign([1], true);                                   // 任务 A
    const cidB = seedCampaign([1], true);                      // 任务 B 同一人
    await campaign.scanDueCampaigns();                         // A、B 同轮扫描：A 先入队，B 撞冷却
    const tB = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cidB)).get()!;
    expect(tB.status).toBe("pending");                          // 顺延未入队
    expect(new Date(tB.nextTouchAt!).getTime()).toBeGreaterThan(new Date(daysAheadIso(0.5)).getTime()); // 推到了明天之后
    const totalItems = enqueued.reduce((n, e) => n + e.items.length, 0);
    expect(totalItems).toBe(1);                                 // 同一人只入队一次
  });

  it("引擎忙（isRunning）→ 本轮整体跳过，触点原样不动", async () => {
    const cid = seedCampaign([1], true);
    sendState.isRunning = true;
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(0);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("pending");                          // 不顺延：引擎空了下轮自然接上
    expect(t.nextTouchAt).not.toBeNull();
  });
});

describe("定时器语义：时段覆盖 / 单日上限 / 配额预算", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it("任务级时段覆盖：当前小时在窗外 → 本轮不喂料，触点原样等下个周期", async () => {
    const now = new Date().getHours();
    const start = (now + 1) % 24;               // [now+1, now+2) 的窗口永远不含 now
    const end = (now + 2) % 24;
    const cid = campaign.createCampaign({
      name: "时窗外", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
      schedule: { windowStartHour: start, windowEndHour: end },
    }).data!.id;
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(0);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("pending");
    expect(t.nextTouchAt).not.toBeNull();       // 没被顺延，等窗口开了下轮直接发
  });

  it("单日放行上限：cap=1 → 本轮只放 1 组，其余顺延次日", async () => {
    const cid = campaign.createCampaign({
      name: "cap", contactIds: [1, 4], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
      schedule: { dailyGroupCap: 1 },
    }).data!.id;
    await campaign.scanDueCampaigns();
    const totalItems = enqueued.reduce((n, e) => n + e.items.length, 0);
    expect(totalItems).toBe(1);                                  // 只放行 1 组
    const ts = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).all();
    const queued = ts.filter(t => t.status === "queued");
    const deferred = ts.filter(t => t.status === "pending");
    expect(queued).toHaveLength(1);
    expect(deferred).toHaveLength(1);                            // 没放行的顺延了
    expect(new Date(deferred[0]!.nextTouchAt!).getTime()).toBeGreaterThan(new Date(daysAheadIso(0.5)).getTime());
  });

  it("今日配额耗尽 → autoSend 任务触点顺延次日；autoSend=false 的不受配额闸", async () => {
    sendState.quota = { ok: false, remaining: 0, reason: "已达今日限额" };
    const cidA = seedCampaign([1], true);                        // autoSend=1 → 被配额挡住
    const cidB = campaign.createCampaign({
      name: "手动批", contactIds: [4], autoSend: false,
      touches: [{ stage: "initial", delayDays: 0 }],
    }).data!.id;
    await campaign.scanDueCampaigns();
    expect(enqueued.reduce((n, e) => n + e.items.length, 0)).toBe(1);   // 只有手动批入队
    const tA = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cidA)).get()!;
    expect(tA.status).toBe("pending");
    expect(new Date(tA.nextTouchAt!).getTime()).toBeGreaterThan(new Date(daysAheadIso(0.5)).getTime());
    const tB = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cidB)).get()!;
    expect(tB.status).toBe("queued");
  });
});

describe("内容模式与账号策略（向导入参对齐）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it("fixed=创建时内容快照：入队收到的就是快照原文", async () => {
    campaign.createCampaign({
      name: "固定内容", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "固定主题 {{firstName}}", body: "固定正文" } }],
    });
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.items[0]!.subject).toBe("固定主题 {{firstName}}");   // 变量渲染归 buildDynamicQueue
    expect(enqueued[0]!.items[0]!.tplBody).toBe("固定正文");
  });

  it("fixed 模式缺内容 → 拒建（normalizeTouches 校验）", () => {
    const r = campaign.createCampaign({
      name: "缺内容", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "", body: "x" } }],
    });
    expect(r.success).toBe(false);
  });

  it("system 模式 → 直接句库组装（不查用户模板）", async () => {
    campaign.createCampaign({
      name: "句库", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "system" }],
    });
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);            // 句库兜底永远有内容
    expect(enqueued[0]!.items[0]!.subject.length).toBeGreaterThan(0);
  });

  it("账号策略 fixed：只把健康的指定账号传给队列", async () => {
    h.db!.insert(schema.emailAccounts).values([
      { id: 1, email: "ok@x.com", encryptedPass: "x", isActive: 1 },
      { id: 2, email: "off@x.com", encryptedPass: "x", isActive: 0 },                                        // 停用
      { id: 3, email: "circuit@x.com", encryptedPass: "x", isActive: 1, circuitOpenAt: new Date().toISOString() },  // 熔断中
    ] as never).run();
    campaign.createCampaign({
      name: "指定账号", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
      accountPolicy: { mode: "fixed", accountIds: [1, 2, 3] },
    });
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.accountIds).toEqual([1]);                        // 只剩健康账号 1
  });

  it("指定账号全部熔断/停用 → 整批顺延 1 天，不静默换号", async () => {
    h.db!.insert(schema.emailAccounts).values([
      { id: 1, email: "off@x.com", encryptedPass: "x", isActive: 0 },
    ] as never).run();
    const cid = campaign.createCampaign({
      name: "全熔断", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
      accountPolicy: { mode: "fixed", accountIds: [1] },
    }).data!.id;
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(0);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("pending");
    expect(new Date(t.nextTouchAt!).getTime()).toBeGreaterThan(new Date(daysAheadIso(0.5)).getTime());
  });

  it("fixed 账号列表里有不存在的账号 → 拒建", () => {
    h.db!.insert(schema.emailAccounts).values([{ id: 1, email: "ok@x.com", encryptedPass: "x" }] as never).run();
    const r = campaign.createCampaign({
      name: "坏账号", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
      accountPolicy: { mode: "fixed", accountIds: [1, 99] },
    });
    expect(r.success).toBe(false);
  });
});

describe("草稿生命周期（draft / updateCampaignDraft）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it("startNow=false → 草稿：nextTouchAt=null 不计时，扫描不喂料", async () => {
    const r = campaign.createCampaign({
      name: "草稿", contactIds: [1], autoSend: true, startNow: false,
      touches: [{ stage: "initial", delayDays: 0 }],
    });
    expect(r.success).toBe(true);
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, r.data!.id)).get()!;
    expect(c.status).toBe("draft");
    expect(c.createdBy).toBe("agent");                       // 缺省 agent（旧调用兼容）
    const t = h.db!.select().from(schema.sendCampaignTargets).all();
    expect(t).toHaveLength(1);
    expect(t[0]!.nextTouchAt).toBeNull();
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(0);                         // 草稿不在扫描范围（campaigns.status != running）
  });

  it("启动：draft → running 后 pending 触点从现在计时，下轮扫描入队", async () => {
    const cid = campaign.createCampaign({
      name: "草稿", contactIds: [1], autoSend: true, startNow: false,
      touches: [{ stage: "initial", delayDays: 0 }],
    }).data!.id;
    campaign.setCampaignStatus(cid, "running");
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("queued");
  });

  it("updateCampaignDraft：名单与计划全量替换；createdBy=ui 落库", () => {
    const cid = campaign.createCampaign({
      name: "草稿", contactIds: [1], autoSend: true, startNow: false,
      touches: [{ stage: "initial", delayDays: 0 }],
    }).data!.id;
    const r = campaign.updateCampaignDraft(cid, {
      name: "改过的草稿", contactIds: [4], autoSend: false, createdBy: "ui",
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "s", body: "b" } }],
      accountPolicy: { mode: "fixed", accountIds: [] },
    });
    expect(r.success).toBe(false);                           // 空账号列表 → 拒
    const r2 = campaign.updateCampaignDraft(cid, {
      name: "改过的草稿", contactIds: [4], autoSend: false, createdBy: "ui",
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "s", body: "b" } }],
    });
    expect(r2.success).toBe(true);
    const ts = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).all();
    expect(ts.map(t => t.contactId)).toEqual([4]);            // 全量替换：1 → 4
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.name).toBe("改过的草稿");
    expect(c.autoSend).toBe(0);
    expect(JSON.parse(c.touchPlanJson)[0].content).toEqual({ subject: "s", body: "b" });
  });

  it("非 draft 状态拒改（只有草稿可以编辑）", () => {
    const cid = seedCampaign([1], true);                      // running
    const r = campaign.updateCampaignDraft(cid, {
      name: "x", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
    });
    expect(r.success).toBe(false);
  });
});

describe("推进与止损（onCampaignSendSent / onContactSignal）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it("真实发出 → round 推进、nextTouchAt=+5d；计划走完 → sent 且任务 done", async () => {
    const cid = seedCampaign([1], true);
    await campaign.scanDueCampaigns();                          // 首信入队
    campaign.onCampaignSendSent(1);                             // 首信发出
    let t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.round).toBe(1);
    expect(t.status).toBe("pending");
    expect(new Date(t.nextTouchAt!).getTime()).toBeGreaterThan(new Date(daysAheadIso(4.9)).getTime());  // +5d
    // 5 天后到期 → 二触入队 → 发出 → 计划走完
    h.db!.update(schema.sendCampaignTargets).set({ nextTouchAt: daysAgoIso(0) }).where(eq(schema.sendCampaignTargets.id, t.id)).run();
    await campaign.scanDueCampaigns();
    campaign.onCampaignSendSent(1);
    t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.id, t.id)).get()!;
    expect(t.status).toBe("sent");
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.status).toBe("done");
  });

  it("回复止损：pending/queued 全部 replied 且清 nextTouchAt", async () => {
    const cid = seedCampaign([1], true);
    await campaign.scanDueCampaigns();                          // 首信 queued
    campaign.onContactSignal(1, "replied");
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("replied");
    expect(t.nextTouchAt).toBeNull();
  });

  it("外部手工发信止损：pending/queued 变 skipped，不伪装成客户回复", async () => {
    const cid = seedCampaign([1], true);
    await campaign.scanDueCampaigns();
    campaign.onManualSent(1);
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("skipped");
    expect(t.nextTouchAt).toBeNull();
  });

  it("计划走完后收到回复/退信，仍把任务结果从 sent 改为 replied/bounced", async () => {
    const cid = seedCampaign([1, 2], true);
    h.db.update(schema.sendCampaignTargets).set({ status: "sent", nextTouchAt: null })
      .where(eq(schema.sendCampaignTargets.campaignId, cid)).run();
    h.db.update(schema.sendCampaigns).set({ status: "done" }).where(eq(schema.sendCampaigns.id, cid)).run();

    campaign.onContactSignal(1, "replied");
    campaign.onContactSignal(2, "bounce");
    const rows = h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).all();
    expect(rows.find(row => row.contactId === 1)?.status).toBe("replied");
    expect(rows.find(row => row.contactId === 2)?.status).toBe("bounced");
  });

  it("自动回复止损：不再顺延或继续发送", async () => {
    const cid = seedCampaign([1], true);
    campaign.onContactSignal(1, "autoreply");
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("autoreply");
    expect(t.nextTouchAt).toBeNull();
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.status).toBe("done");
  });

  it("bounce 止损", async () => {
    const cid = seedCampaign([1], true);
    campaign.onContactSignal(1, "bounce");
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("bounced");
    expect(t.nextTouchAt).toBeNull();
  });

  it("stop 终止：全部待发清空 skipped", async () => {
    const cid = seedCampaign([1], true);
    h.db!.insert(schema.sendQueue).values({ id: "stop-queue", batchId: "b-stop", campaignId: cid, recipients: "[]", accountId: 1, status: "pending" } as never).run();
    campaign.setCampaignStatus(cid, "stopped");
    const t = h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!;
    expect(t.status).toBe("skipped");
    expect(t.nextTouchAt).toBeNull();
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.status).toBe("stopped");
    expect(sendState.cancelCalls).toContainEqual({ campaignId: cid, error: "任务已终止，未发送" });
  });
});

describe("再启动新周期（restartCampaign + 完结清空固定内容）", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it('rejects offline restart and restores future scheduler ticks only after explicit online restart', async () => {
    const cid = seedCampaign([1], true);
    h.db.update(schema.sendCampaignTargets).set({ status: 'sent' }).where(eq(schema.sendCampaignTargets.campaignId, cid)).run();
    h.db.update(schema.sendCampaigns).set({ status: 'done' }).where(eq(schema.sendCampaigns.id, cid)).run();
    let online = false;
    campaign.setCampaignNetworkAllowed(() => online);
    vi.useFakeTimers();
    try {
      campaign.startCampaignScheduler(1000);
      expect(campaign.restartCampaign(cid)).toMatchObject({ success: false });
      expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).get()!.status).toBe('sent');
      online = true;
      await vi.advanceTimersByTimeAsync(2000);
      expect(enqueued).toHaveLength(0);
      expect(campaign.restartCampaign(cid)).toMatchObject({ success: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(enqueued).toHaveLength(1);
    } finally {
      campaign.stopCampaignScheduler();
      vi.clearAllTimers();
      vi.useRealTimers();
      campaign.setCampaignNetworkAllowed(() => true);
    }
  });

  it("完结任务再启动：sent/replied/skipped 重置待发，退信和自动回复保持终态", () => {
    h.db!.insert(schema.contacts).values({ id: 5, email: "e@x.com", firstName: "E", status: "autoreply", stage: "cold", language: "EN" }).run();
    const cid = seedCampaign([1, 2, 3, 4, 5], true);
    h.db!.update(schema.sendCampaignTargets).set({ status: "sent" }).where(eq(schema.sendCampaignTargets.contactId, 1)).run();
    h.db!.update(schema.sendCampaignTargets).set({ status: "replied" }).where(eq(schema.sendCampaignTargets.contactId, 2)).run();
    h.db!.update(schema.sendCampaignTargets).set({ status: "skipped" }).where(eq(schema.sendCampaignTargets.contactId, 3)).run();
    h.db!.update(schema.sendCampaignTargets).set({ status: "bounced" }).where(eq(schema.sendCampaignTargets.contactId, 4)).run();
    h.db!.update(schema.sendCampaignTargets).set({ status: "autoreply" }).where(eq(schema.sendCampaignTargets.contactId, 5)).run();
    h.db!.update(schema.sendCampaigns).set({ status: "done" }).where(eq(schema.sendCampaigns.id, cid)).run();

    const r = campaign.restartCampaign(cid);
    expect(r.success).toBe(true);
    expect(r.data.reset).toBe(3);                                   // sent/replied/skipped；bounced/autoreply 不动
    const ts = h.db!.select().from(schema.sendCampaignTargets).all();
    const by = Object.fromEntries(ts.map(t => [t.contactId, t.status]));
    expect(by).toEqual({ 1: "pending", 2: "pending", 3: "pending", 4: "bounced", 5: "autoreply" });
    const t1 = ts.find(t => t.contactId === 1)!;
    expect(t1.round).toBe(0);
    expect(new Date(t1.nextTouchAt!).getTime()).toBeLessThanOrEqual(Date.now() + 1000);  // 立即到期
    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.status).toBe("running");
  });

  it("非 done 状态拒绝再启动", () => {
    const cid = seedCampaign([1], true);                            // running
    const r = campaign.restartCampaign(cid);
    expect(r.success).toBe(false);
  });

  it("完结时清空固定内容快照 → 再启动拒绝并转回草稿（防旧内容重发）", async () => {
    const cid = campaign.createCampaign({
      name: "t", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "老主题", body: "老正文" } }],
    }).data!.id;
    await campaign.scanDueCampaigns();
    campaign.onCampaignSendSent(1);                                 // 单触点走完 → sent + done + 快照清空

    const c = h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!;
    expect(c.status).toBe("done");
    expect(JSON.parse(c.touchPlanJson)[0].content).toBeUndefined(); // 固定内容已清空

    const r = campaign.restartCampaign(cid);
    expect(r.success).toBe(false);
    expect(r.error).toContain("固定内容");
    expect(h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()!.status).toBe("draft");
  });
});

// ── 规范 §0.7-1：任务进度改封数口径（发送途中就在走，止损收缩分母）──────────
describe("封数进度 touchesSent / touchesPlanned", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });
  const ov = (cid: string) => campaign.getCampaignOverview().find(x => x.id === cid)!;

  it("一轮真发出去就 +1 封；旧人数口径 sent 仍是 0（这正是卡片看起来不动的原因）", async () => {
    const cid = seedCampaign([1, 2, 4]);                 // 3 人 × 2 轮 = 6 封
    expect(ov(cid).touchesPlanned).toBe(6);
    expect(ov(cid).touchesSent).toBe(0);
    await campaign.scanDueCampaigns();                   // 首信入队
    expect(ov(cid).nextRound).toBe(1);                   // 第 1 轮仍在队列，不能提前显示第 2 轮
    campaign.onCampaignSendSent(1);                      // 首信发出 → round=1，计划未完 → 回 pending
    const o = ov(cid);
    expect(o.touchesSent).toBe(1);
    expect(o.nextRound).toBe(1);                         // 其余 2 人仍处于第 1 轮队列
    expect(o.status).toBe("running");
    expect(o.sent).toBe(0);                              // 人数口径：整条计划走完才计
    expect(o.touchesPlanned).toBe(6);
  });

  it("回复止损收缩分母；剩下的发完即走到头（进度条能到 100%）", async () => {
    const cid = seedCampaign([1, 2, 4]);
    await campaign.scanDueCampaigns();
    campaign.onCampaignSendSent(1);                      // 1 号已发 1 封
    campaign.onContactSignal(2, "replied");              // 2 号回复止损（一封没发）
    let o = ov(cid);
    expect(o.touchesSent).toBe(1);
    expect(o.touchesPlanned).toBe(4);                    // 1、4 号各 2 封 + 2 号已发 0 封
    for (let i = 0; i < 2; i++) {                        // 把 1、4 号剩余轮次跑完
      h.db!.update(schema.sendCampaignTargets).set({ nextTouchAt: daysAgoIso(0) })
        .where(eq(schema.sendCampaignTargets.campaignId, cid)).run();
      await campaign.scanDueCampaigns();
      campaign.onCampaignSendSent(1);
      campaign.onCampaignSendSent(4);
    }
    o = ov(cid);
    expect(o.touchesSent).toBe(4);
    expect(o.touchesPlanned).toBe(4);
  });

  it("单轮任务：人数与封数两种口径此刻一致", async () => {
    const cid = campaign.createCampaign({
      name: "单轮", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
    }).data!.id;
    expect(ov(cid).touchesPlanned).toBe(1);
    await campaign.scanDueCampaigns();
    campaign.onCampaignSendSent(1);
    const o = ov(cid);
    expect(o.touchesSent).toBe(1);
    expect(o.sent).toBe(1);
  });
});

// ── 规范 §0.7-3：adaptive = 同一匹配范围内随机取一条用户模板 ──────────────
describe("自适应内容模式 adaptive", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });
  // 打桩过 Math.random 必须在本用例结束时交还：sql.js 拿它生成内存库文件名，
  // 常值会撞上同名的上一份库 → freshDb 报 "table contacts already exists"
  afterEach(() => { vi.restoreAllMocks(); });

  /** 往 initial/EN 池里再加两条（freshDb 已带一条 initial/EN「Hello {{firstName}}」），外加一条 ES */
  function seedPool(): void {
    h.db!.insert(schema.templates).values([
      { name: "首信 A", language: "EN", subject: "A subject", body: "A body", stage: "initial" },
      { name: "首信 B", language: "EN", subject: "B subject", body: "B body", stage: "initial" },
      { name: "首信西语", language: "ES", subject: "Asunto ES", body: "Cuerpo ES", stage: "initial" },
    ] as never).run();
  }
  const runAdaptive = async (contactId: number, templateId?: number): Promise<string> => {
    const r = campaign.createCampaign({
      name: "轮换", contactIds: [contactId], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "adaptive", ...(templateId ? { templateId } : {}) }],
    });
    if (!r.success) throw new Error(r.error);
    await campaign.scanDueCampaigns();
    return enqueued[0]?.items[0]?.subject ?? "";
  };

  it("随机数决定选池里哪一条（0 → 首条，接近 1 → 末条）", async () => {
    seedPool();
    const rnd = vi.spyOn(Math, "random").mockReturnValue(0);
    expect(await runAdaptive(1)).toBe("Hello {{firstName}}");
    injectQueue();                                        // 清掉上一轮的入队记录
    rnd.mockReturnValue(0.999);
    expect(await runAdaptive(4)).toBe("B subject");
  });

  it("按联系人语言收窄：西语联系人只可能在西语模板里随机", async () => {
    seedPool();
    h.db!.update(schema.contacts).set({ language: "ES" }).run();     // 全员西语
    const rnd = vi.spyOn(Math, "random");
    for (const [roll, cid] of [[0, 1], [0.5, 2], [0.999, 4]] as const) {
      injectQueue();
      rnd.mockReturnValue(roll);
      expect(await runAdaptive(cid)).toBe("Asunto ES");    // ES 池里就这一条，不会漏英文模板进去
    }
  });

  it("adaptive 不锁定具体模板：指定 templateId 也照样在匹配范围里随机", async () => {
    seedPool();
    const followup = h.db!.select().from(schema.templates).where(eq(schema.templates.stage, "followup1")).get()!;
    vi.spyOn(Math, "random").mockReturnValue(0);
    const subject = await runAdaptive(1, followup.id);
    expect(subject).not.toBe(followup.subject);            // 忽略指定 id，按该轮 stage 圈池
    expect(subject).toBe("Hello {{firstName}}");
  });

  it("该阶段一条模板都没有 → 回落系统句库（不空手）", async () => {
    const r = campaign.createCampaign({
      name: "无模板阶段", contactIds: [1], autoSend: true,
      touches: [{ stage: "closing", delayDays: 0, mode: "adaptive" }],
    });
    expect(r.success).toBe(true);
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.items[0]!.subject.length).toBeGreaterThan(0);
  });
});

// ── 规范 §1：任务卡删除（草稿/完结/终止后的清理动作）───────────────────────
describe("deleteCampaign", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); });

  it("运行中的任务拒删：得先终止（在途批次的回调要靠 campaignId 找任务）", () => {
    const cid = seedCampaign([1]);                              // running
    const r = campaign.deleteCampaign(cid);
    expect(r.success).toBe(false);
    expect(r.error).toContain("终止");
    expect(h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()).toBeTruthy();
  });

  it("草稿可删：任务行与触点账本一起清掉", () => {
    const cid = campaign.createCampaign({
      name: "草稿任务", contactIds: [1, 2], autoSend: true, startNow: false,
      touches: [{ stage: "initial", delayDays: 0 }, { stage: "followup1", delayDays: 5 }],
    }).data!.id;
    expect(campaign.getCampaignOverview().find(x => x.id === cid)?.total).toBe(2);
    const r = campaign.deleteCampaign(cid);
    expect(r.success).toBe(true);
    expect(r.success && r.data.deletedTargets).toBe(2);         // 一人一行（轮次靠 round 推进）
    expect(h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()).toBeUndefined();
    expect(h.db!.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, cid)).all()).toHaveLength(0);
  });

  it("完结任务可删，但发送队列与历史记录保留（只断归属，不删用户数据）", async () => {
    const cid = campaign.createCampaign({
      name: "单轮", contactIds: [1], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0 }],
    }).data!.id;
    await campaign.scanDueCampaigns();
    campaign.onCampaignSendSent(1);                             // 计划走完 → sent + done
    h.db!.insert(schema.sendQueue).values({
      id: "q-keep", batchId: "b-keep", campaignId: cid, recipients: "[]", accountId: 1, status: "sent",
    } as never).run();
    h.db!.insert(schema.sendQueue).values({
      id: "q-pending", batchId: "b-keep", campaignId: cid, recipients: "[]", accountId: 1, status: "pending",
    } as never).run();

    expect(campaign.deleteCampaign(cid).success).toBe(true);
    expect(h.db!.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, cid)).get()).toBeUndefined();
    expect(h.db!.select().from(schema.sendQueue).where(eq(schema.sendQueue.id, "q-keep")).get()?.batchId).toBe("b-keep");
    expect(sendState.cancelCalls).toContainEqual({ campaignId: cid, error: "任务已删除，未发送" });
  });

  it("任务不存在时如实报错，不动任何行", () => {
    const r = campaign.deleteCampaign("nope");
    expect(r.success).toBe(false);
    expect(r.error).toContain("任务不存在");
  });
});

const centerPort = await import("../../src/main/services/center-send.service");
describe("center campaign identity", () => {
  beforeAll(async () => { await initSql(); });
  beforeEach(() => { freshDb(); injectQueue(); centerPort.setCenterSendPort(null); });
  afterEach(() => centerPort.setCenterSendPort(null));
  it("does not fall back to a same-number legacy contact", () => {
    h.db.insert(schema.contacts).values({ id: 901, email: "legacy@example.test" }).run();
    expect(campaign.previewCampaign([901], [{contactId:901,customerId:"center-a"}]).success).toBe(false);
    expect(campaign.createCampaign({name:"center",contactIds:[901],centerContactRefs:[{contactId:901,customerId:"center-a"}],startNow:false,touches:[{stage:"initial",delayDays:0}]}).success).toBe(false);
  });
  function authorizeCenter() {
    const legacy = h.db.select().from(schema.contacts).where(eq(schema.contacts.id,1)).get()!;
    const row = {...legacy,email:"center@example.test",firstName:"Center",centerReference:{contactId:1,customerId:"center-a"},centerScope:"scope-a",companyName:"Center Co"};
    centerPort.setCenterSendPort({contacts:()=>({success:true,data:[row]}),authorize:async()=>({success:true,data:undefined}),record:async()=>({success:true,data:undefined}),stats:()=>({success:true,data:{neverIds:[],lastSent:[],inCampaign:[]}}),lastAccounts:()=>new Map()});
    return row;
  }
  it("draft roundtrip preserves exact reference and displays center instead of legacy", () => {
    const row = authorizeCenter();
    const created=campaign.createCampaign({name:"center draft",contactIds:[1],centerContactRefs:[row.centerReference],startNow:false,touches:[{stage:"initial",delayDays:0}]});
    expect(created.success).toBe(true); if (!created.success) return;
    const detail=campaign.getCampaignDetail(created.data.id);
    expect(detail.success && detail.data.targets[0]).toMatchObject({centerReference:row.centerReference,email:row.email,name:"Center"});
    const updated=campaign.updateCampaignDraft(created.data.id,{name:"edited",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    expect(updated.success).toBe(true);
    expect(h.db.select().from(schema.sendCampaignTargets).all()[0]?.centerReferenceJson).toContain('scope-a');
  });
  it("callbacks isolate same-number legacy and other center campaigns", () => {
    const row=authorizeCenter(); const legacy=seedCampaign([1]);
    const input={name:"center",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]};
    const first=campaign.createCampaign(input); const second=campaign.createCampaign(input);
    if(!first.success||!second.success) throw new Error("creation failed");
    h.db.update(schema.sendCampaignTargets).set({status:"queued"}).run();
    campaign.onCampaignSendSent(1,row.centerReference,first.data.id);
    const rows=h.db.select().from(schema.sendCampaignTargets).all();
    expect(rows.find(t=>t.campaignId===first.data.id)?.status).toBe("sent");
    expect(rows.find(t=>t.campaignId===second.data.id)?.status).toBe("queued");
    expect(rows.find(t=>t.campaignId===legacy)?.status).toBe("queued");
    campaign.onContactSignal(1,"replied");
    expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,second.data.id)).get()?.status).toBe("queued");
  });
  it("scans center-only targets and blocks them after authorization disappears", async () => {
    const row=authorizeCenter(); const created=campaign.createCampaign({name:"center",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    if(!created.success) throw new Error(created.error);
    await campaign.scanDueCampaigns();
    expect(enqueued).toHaveLength(1);
    h.db.update(schema.sendCampaignTargets).set({status:"pending",nextTouchAt:new Date(0).toISOString()}).run();
    centerPort.setCenterSendPort(null); enqueued=[];
    await campaign.scanDueCampaigns(); expect(enqueued).toHaveLength(0);
    expect(h.db.select().from(schema.sendCampaignTargets).get()?.status).toBe("pending");
  });

  it("does not retry an unknown center queued result or scan a different scope", async () => {
    const row=authorizeCenter();const created=campaign.createCampaign({name:"center",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    if(!created.success) throw new Error(created.error);
    h.db.update(schema.sendCampaignTargets).set({status:"queued",updatedAt:new Date(0).toISOString()}).run();
    await campaign.scanDueCampaigns();
    expect(h.db.select().from(schema.sendCampaignTargets).get()?.status).toBe("queued");
    h.db.update(schema.sendCampaignTargets).set({status:"pending",nextTouchAt:new Date(0).toISOString(),centerReferenceJson:JSON.stringify({reference:row.centerReference,scope:"other-account"})}).run();
    await campaign.scanDueCampaigns();expect(enqueued).toHaveLength(0);
  });

  it("center reply signal stops only exact reference and scope and finalizes its campaign", () => {
    const row=authorizeCenter();const legacy=seedCampaign([1]);
    const make=()=>campaign.createCampaign({name:"center",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    const matching=make(),other=make();if(!matching.success||!other.success) throw new Error("creation failed");
    h.db.update(schema.sendCampaignTargets).set({status:"queued"}).run();
    h.db.update(schema.sendCampaignTargets).set({centerReferenceJson:JSON.stringify({reference:row.centerReference,scope:"other"})}).where(eq(schema.sendCampaignTargets.campaignId,other.data.id)).run();
    campaign.onContactSignal(1,"replied",row.centerReference);
    expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,matching.data.id)).get()?.status).toBe("queued");
    campaign.onContactSignal(1,"replied",row.centerReference,row.centerScope);
    expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,matching.data.id)).get()?.status).toBe("replied");
    expect(h.db.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id,matching.data.id)).get()?.status).toBe("done");
    expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,other.data.id)).get()?.status).toBe("queued");
    expect(h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,legacy)).get()?.status).toBe("queued");
  });

  it("detected Sent mapping stops a center campaign without claiming the customer replied", () => {
    const row = authorizeCenter();
    const created = campaign.createCampaign({name:"center manual",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    if (!created.success) throw new Error(created.error);
    h.db.update(schema.sendCampaignTargets).set({status:"queued"}).run();
    const signals = manualSentTargets(
      [row.email.toUpperCase()], [1],
      new Map([[row.email, {id:row.centerReference.contactId,email:row.email,centerReference:row.centerReference}]]),
      row.centerScope,
    );
    for (const signal of signals) campaign.onManualSent(signal.contactId, signal.centerReference, signal.centerScope);
    const target = h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId,created.data.id)).get()!;
    expect(target.status).toBe("skipped");
    expect(target.nextTouchAt).toBeNull();
  });

  it.each(["replied", "bounce"] as const)("live campaign gate blocks queued SMTP item after %s but permits explicit manual send", (kind) => {
    const row=authorizeCenter();const created=campaign.createCampaign({name:"center",contactIds:[1],centerContactRefs:[row.centerReference],touches:[{stage:"initial",delayDays:0}]});
    if(!created.success) throw new Error(created.error);
    h.db.update(schema.sendCampaignTargets).set({status:"queued"}).run();
    const item={id:"queued",campaignId:created.data.id,centerScope:row.centerScope,recipients:[{contactId:1,email:row.email,name:"Center",centerReference:row.centerReference}],accountId:1,subject:"Hi",companyName:"Co"};
    expect(campaign.canSendCenterCampaignItem(item).success).toBe(true);
    expect(campaign.canSendCenterCampaignItem({...item,centerScope:"other"}).success).toBe(false);
    campaign.onContactSignal(1,kind,row.centerReference,row.centerScope);
    expect(campaign.canSendCenterCampaignItem(item).success).toBe(false);
    expect(campaign.canSendCenterCampaignItem({...item,campaignId:undefined}).success).toBe(true);
  });
  it('blocks a queued legacy campaign item after a reply and leaves manual sends untouched', () => {
    const created=campaign.createCampaign({name:'legacy-stop',contactIds:[1],touches:[{stage:'initial',delayDays:0}]});
    const item={id:'legacy-queued',campaignId:created.data!.id,recipients:[{contactId:1,email:'a@x.com',name:'A'}],accountId:1,subject:'Hi',companyName:'Co'};
    h.db.update(schema.sendCampaignTargets).set({status:'queued'}).where(eq(schema.sendCampaignTargets.campaignId,created.data!.id)).run();
    expect(campaign.canSendCampaignItem(item).success).toBe(true);
    campaign.onContactSignal(1,'replied');
    expect(campaign.canSendCampaignItem(item).success).toBe(false);
    expect(campaign.canSendCampaignItem({...item,campaignId:undefined}).success).toBe(true);
  });
  it('defers a paused campaign target without adding another day', () => {
    const created = campaign.createCampaign({ name: 'pause-resume', contactIds: [1], touches: [{ stage: 'initial', delayDays: 0 }] });
    if (!created.success) throw new Error(created.error);
    h.db.update(schema.sendCampaignTargets).set({ status: 'queued' }).where(eq(schema.sendCampaignTargets.campaignId, created.data.id)).run();

    campaign.onCampaignSendDeferred(1);

    const target = h.db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, created.data.id)).get()!;
    expect(target.status).toBe('pending');
    expect(Date.parse(target.nextTouchAt!)).toBeLessThanOrEqual(Date.now() + 1000);
  });

});
