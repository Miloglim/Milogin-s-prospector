import { afterAll, beforeEach, describe, expect, it } from "vitest";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import * as path from "path";
import * as schema from "../../src/main/db/schema";
import * as SendService from "../../src/main/services/send.service";
import * as CampaignService from "../../src/main/services/campaign.service";
import { okResult, failResult, type Result } from "../../src/main/errors";
import { eq } from "drizzle-orm";

// ═══════════════════════════════════════════════════════════════════
// 发信管线·生产前沙箱演练
// 真实 send.service 管线 + 内存 SQLite + 假 SMTP 传输（绝无网络/不碰真实库）。
// 覆盖：分组/拆组/BCC、变量渲染、坏邮箱过滤、已触达照常入队、账号轮换（亲和优先）、
//       落库回执（interactions/inbox_messages/queue）、阶段推进、配额记录，
//       以及 熔断 / 瞬态重试 / 限额裁剪 / 二次拦截 / 动态发信+CC。
// ═══════════════════════════════════════════════════════════════════

const h = vi.hoisted(() => ({
  db: null as unknown,
  cfg: null as unknown,
}));

vi.mock("../../src/main/db", () => ({
  getDb: () => h.db,
  saveDatabase: () => { /* 内存库无需落盘 */ },
  // better-sqlite3 同形 shim：入队落库的 清旧队+写新队 事务（P3 后 startQueue 走 getRawDb().transaction）
  getRawDb: () => ({
    prepare: (_sql: string) => ({ all: () => [], get: () => null }),
    transaction: (fn: () => void) => () => fn(),
  }),
}));

vi.mock("../../src/main/config", async (orig) => {
  const actual = await orig<typeof import("../../src/main/config")>();
  return {
    DEFAULT_SCHEDULE: actual.DEFAULT_SCHEDULE,
    loadConfig: () => h.cfg,
    saveConfig: (c: unknown) => { h.cfg = c; },
    APP_ROOT: "/tmp/sandbox",
    DB_PATH: "/tmp/sandbox/db",
    getResourcesRoot: () => "/tmp/sandbox/assets",
  };
});

vi.mock("../../src/main/logger", () => ({
  Log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));

vi.mock("../../src/main/services/inbox.service", () => ({
  writeBodyForLastInsert: async () => { /* 沙箱不落 .eml */ },
}));

import { vi } from "vitest";

// ── 建表 DDL（与 runMigrations 的 SCHEMA_SQL 列对齐） ──
const DDL = `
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
CREATE TABLE companies (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  name text NOT NULL, domain text, industry text, country text, size text, backcheck_data text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE contacts (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  email text NOT NULL UNIQUE, company_id integer, first_name text, last_name text,
  title text, phone text, linkedin text, country text, client_type text, language text,
  stage text DEFAULT 'cold', status text DEFAULT '', tags text,
  extra text DEFAULT '{}', assignee text DEFAULT '',
  source text DEFAULT 'manual', source_detail text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE templates (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  name text NOT NULL, language text NOT NULL, subject text NOT NULL, body text NOT NULL,
  category text, stage text, version integer DEFAULT 1 NOT NULL, is_active integer DEFAULT 1 NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE send_campaigns (
  id text PRIMARY KEY NOT NULL, name text NOT NULL, status text DEFAULT 'running' NOT NULL,
  auto_send integer DEFAULT 1 NOT NULL, target_filter_json text DEFAULT '{}' NOT NULL,
  touch_plan_json text NOT NULL, created_by text DEFAULT 'agent' NOT NULL,
  account_policy text DEFAULT 'rotate' NOT NULL, account_ids_json text, schedule_json text,
  send_mode text DEFAULT 'individual' NOT NULL,
  mode text DEFAULT 'live' NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE send_campaign_targets (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL, campaign_id text NOT NULL, contact_id integer NOT NULL,
  center_reference_json text, status text DEFAULT 'pending' NOT NULL, round integer DEFAULT 0 NOT NULL,
  next_touch_at text, last_sent_at text, updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE send_queue (
  id text PRIMARY KEY NOT NULL, batch_id text NOT NULL, campaign_id text,
  company_name text, company_id integer, recipients text NOT NULL,
  account_id integer NOT NULL, account_email text,
  subject text, tpl_body text, contact_vars text,
  send_mode text DEFAULT 'bcc' NOT NULL,
  mode text DEFAULT 'live' NOT NULL,
  status text DEFAULT 'pending' NOT NULL, error text, error_kind text, sent_at text,
  tpl_name text, country text, language text, cc text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE interactions (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  contact_id integer NOT NULL, type text NOT NULL, direction text NOT NULL,
  channel text DEFAULT 'email' NOT NULL,
  subject text, body_preview text, message_id text, account_id integer, metadata text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE TABLE inbox_messages (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  account_id integer NOT NULL, message_id text, from_email text NOT NULL, from_name text,
  subject text, body_preview text, classification text,
   intent text, "to" text, cc text, my_role text,
  matched_contact_id integer, related_contact_ids text,
  is_read integer DEFAULT 0 NOT NULL, received_at text NOT NULL,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
`;

type Driz = ReturnType<typeof drizzle<typeof schema>>;

let SQLLIB: Awaited<ReturnType<typeof initSqlJs>> | null = null;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function waitForDone(timeoutMs = 8000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = SendService.getSendStatus();
    if (s.success && !s.data.isRunning) return;
    await sleep(5);
  }
  throw new Error(`批次 ${timeoutMs}ms 未结束（调度循环疑似卡死）`);
}

/** 每次调用的假 SMTP 行为队列："ok" | "perm:原因" | "transient:原因" */
let sendCalls: Array<SendService.SendItem & { body: string }> = [];
let transportPlan: string[] = [];

function setSandbox(opts?: {
  dailyLimit?: number; groupSize?: number;
}) {
  h.cfg = {
    fromName: "Sandbox Sender", bodyName: "Sandbox", signature: "Best regards, Sandbox",
    schedule: {
      timeWindowEnabled: true, startHour: 9, endHour: 8,
      groupSize: opts?.groupSize ?? 20,
      groupDelayMinSeconds: 0, groupDelayMaxSeconds: 0,
    },
    test: { email: "self@test.local", company: "Test Co", enabled: true, dryRun: false },
    crm: { followupDays: {}, todoAdvanceDays: 2, autoArchiveDays: 30 },
    sendQuota: { dailyLimit: opts?.dailyLimit ?? 0, firstSendAt: null, sentToday: 0 },
  };
}

async function newSandbox(): Promise<Driz> {
  // sql.js（纯 WASM）：绕开 better-sqlite3 原生绑定的 Electron/Node ABI 冲突
  if (!SQLLIB) SQLLIB = await initSqlJs({ locateFile: f => path.resolve(process.cwd(), "node_modules/sql.js/dist", f) });
  const raw: SqlJsDatabase = new SQLLIB.Database();
  raw.run(DDL);
  const db = drizzle(raw, { schema });
  h.db = db;
  setSandbox();
  sendCalls = [];
  transportPlan = [];
  SendService.setSaveConfigFn((c) => { h.cfg = c; });
  SendService.setPushFn(() => { /* noop */ });
  CampaignService.setCampaignQueueFn(SendService.startQueue);
  CampaignService.setCampaignNetworkAllowed(() => true);
  SendService.setSendBccFn(async (item) => {
    sendCalls.push(item);
    const plan = transportPlan.shift() ?? "ok";
    if (plan === "ok") return okResult({ messageId: `<sim-${sendCalls.length}@sandbox>` });
    return failResult(plan.replace(/^(perm|transient):/, ""));
  });
  return db;
}

const TPL = { name: "首发开发信", language: "EN", subject: "Hi {{firstName}} — {{company}}", body: "Hello {{firstName}} {{lastName}} at {{company}} re {{email}}", category: null, stage: null };

function seedCompany(db: Driz, name: string) {
  return db.insert(schema.companies).values({ name }).run() as unknown;
}

// drizzle sql.js/better 的 insert 无 returning 时按 email 回查 id
function companyId(db: Driz, name: string): number {
  return (db.select().from(schema.companies).where(eq(schema.companies.name, name)).get()!).id;
}
function seedAccounts(db: Driz, n = 1) {
  for (let i = 1; i <= n; i++) {
    db.insert(schema.emailAccounts).values({ email: `sender${i}@sb.com`, smtpHost: "smtp.test", encryptedPass: "x" }).run();
  }
}

function addContact(db: Driz, email: string, first: string, cid: number, extra?: Partial<{ stage: string; status: string; language: string; country: string; clientType: string }>) {
  db.insert(schema.contacts).values({
    email, firstName: first, companyId: cid,
    stage: extra?.stage ?? "cold", status: extra?.status ?? "", language: extra?.language ?? "EN",
    country: extra?.country ?? "Brazil", clientType: extra?.clientType ?? "direct",
  }).run();
}

beforeEach(() => {
  const s = SendService.getSendStatus();
  if (s.success && s.data.isRunning) { SendService.cancelSend(); }
});
afterAll(() => { SendService.cleanupSendEngine(); });

// ─────────────────────────────────────────────────────────

describe("发信管线沙箱演练（生产前逐环节验证）", () => {

  it("S0 终止单个任务只取消它的待发队列，不影响其他任务和历史", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    db.insert(schema.sendQueue).values([
      { id: "cancel-a", batchId: "batch-shared", campaignId: "campaign-a", recipients: "[]", accountId: 1, status: "pending" },
      { id: "keep-b", batchId: "batch-shared", campaignId: "campaign-b", recipients: "[]", accountId: 1, status: "pending" },
      { id: "history-a", batchId: "batch-shared", campaignId: "campaign-a", recipients: "[]", accountId: 1, status: "sent" },
    ] as never).run();
    const result = SendService.cancelCampaignQueue("campaign-a", "任务已终止，未发送");
    expect(result).toMatchObject({ success: true, data: { cancelled: 1 } });
    const rows = db.select().from(schema.sendQueue).all();
    expect(rows.find(row => row.id === "cancel-a")).toMatchObject({ status: "failed", errorKind: "blocked", error: "任务已终止，未发送" });
    expect(rows.find(row => row.id === "keep-b")?.status).toBe("pending");
    expect(rows.find(row => row.id === "history-a")?.status).toBe("sent");
  });

  it("S0b 启动清理已删除任务的遗留待发队列", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    db.insert(schema.sendCampaigns).values({
      id: "campaign-live", name: "live", status: "running", touchPlanJson: "[]", mode: "test",
    } as never).run();
    db.insert(schema.sendQueue).values([
      { id: "orphan", batchId: "batch-orphan", campaignId: "deleted-campaign", recipients: "[]", accountId: 1, status: "pending", mode: "test" },
      { id: "live", batchId: "batch-orphan", campaignId: "campaign-live", recipients: "[]", accountId: 1, status: "pending", mode: "test" },
    ] as never).run();
    expect(SendService.reconcileDeletedCampaignQueues()).toBe(1);
    const rows = db.select().from(schema.sendQueue).all();
    expect(rows.find(row => row.id === "orphan")).toMatchObject({ status: "failed", error: "所属发送任务已删除，未发送" });
    expect(rows.find(row => row.id === "live")?.status).toBe("pending");
  });

  it("S1 全链路：分组/拆组/过滤/渲染/落库/阶段推进/配额记录", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cx = companyId(db, (seedCompany(db, "X Ltda"), "X Ltda"));
    const cz = companyId(db, (seedCompany(db, "Z SA"), "Z SA"));
    const cw = companyId(db, (seedCompany(db, "W GmbH"), "W GmbH"));
    const cy = companyId(db, (seedCompany(db, "Y Inc"), "Y Inc"));
    addContact(db, "john@x.com", "John", cx);
    addContact(db, "mary@x.com", "Mary", cx);
    addContact(db, "bob@@broken", "Bob", cx);              // 无效邮箱 → 应剔除
    addContact(db, "sam@z.com", "Sam", cz);
    addContact(db, "mia@w.com", "Mia", cw, { stage: "f4" }); // 封顶阶段不再推进
    addContact(db, "lena@y.com", "Lena", cy, { status: "reached" }); // 已触达 → 照常入队（资格闸已解除）

    const r = await SendService.startSend([], [TPL], true,
      db.select().from(schema.contacts).all().map(c => c.id)); // 全部 6 个联系人
    if (!r.success) console.log("S1 startSend failed:", r.error);
    expect(r.success).toBe(true);
    // 4 组：X(2 人, Bob 坏邮箱剔除)、Z、W、Y（Lena 已触达照常入队）
    expect(r.data!.queued).toBe(4);
    expect(r.data!.queuedCount).toBe(5);

    await waitForDone();

    // 假传输收到的渲染：无 {{残留、含真实姓名与公司
    expect(sendCalls.length).toBe(4);
    for (const c of sendCalls) {
      expect(c.body).not.toContain("{{");
      expect(c.subject).toMatch(/^Hi \w+ — .+$/);
    }
    const byCompany = Object.fromEntries(sendCalls.map(c => [c.companyName, c.recipients.length]));
    expect(byCompany).toEqual({ "X Ltda": 2, "Z SA": 1, "W GmbH": 1, "Y Inc": 1 });

    const st = SendService.getSendStatus().data!;
    expect(st.sentCount).toBe(4);
    expect(st.failedCount).toBe(0);

    // 回执落库：interactions 5 条 sent、inbox_messages 5 条 sent 可查
    const ints = db.select().from(schema.interactions).all();
    expect(ints.filter(i => i.type === "sent").length).toBe(5);
    const sents = db.select().from(schema.inboxMessages).all().filter(m => m.classification === "sent");
    expect(sents.length).toBe(5);

    // 队列终态全 sent
    const rows = db.select().from(schema.sendQueue).all();
    expect(rows.every(r0 => r0.status === "sent")).toBe(true);
    expect(rows.every(r0 => !!r0.sentAt)).toBe(true);

    // 阶段推进：cold→f1，f4 封顶
    const john = db.select().from(schema.contacts).where(eq(schema.contacts.email, "john@x.com")).get()!;
    const mia = db.select().from(schema.contacts).where(eq(schema.contacts.email, "mia@w.com")).get()!;
    expect(john.stage).toBe("f1");
    expect(mia.stage).toBe("f4");

    // 配额按封数计（5 封，不是 4 组）
    const quota = (h.cfg as { sendQuota?: { sentToday: number; firstSendAt: string | null } }).sendQuota;
    expect(quota!.sentToday).toBe(0); // dailyLimit=0 不限额时不记录
  });

  it("S2 限额裁剪与二次拦截", async () => {
    const db = await newSandbox();
    setSandbox({ dailyLimit: 3 });
    seedAccounts(db);
    const ids: number[] = [];
    for (const [n, comp] of [["a", "CA"], ["b", "CB"], ["c", "CC"], ["d", "CD"]] as const) {
      const cid = companyId(db, (seedCompany(db, comp), comp));
      addContact(db, `${n}@${comp.toLowerCase()}.com`, n.toUpperCase(), cid);
      ids.push(db.select().from(schema.contacts).where(eq(schema.contacts.email, `${n}@${comp.toLowerCase()}.com`)).get()!.id);
    }
    const r1 = await SendService.startSend([], [TPL], true, ids);
    expect(r1.success).toBe(true);
    // 剩余额度 3 封 → 3 组保留、1 组整组裁剪
    expect(r1.data!.queuedCount).toBe(3);
    expect(r1.data!.dropped).toBe(1);
    await waitForDone();
    expect((h.cfg as { sendQuota: { sentToday: number } }).sendQuota.sentToday).toBe(3);

    // 额度耗尽 → 新批次直接拒绝且不改 state
    const r2 = await SendService.startSend([], [TPL], true, ids);
    expect(r2.success).toBe(false);
    expect(r2.error).toContain("限额");
  });

  it("S3 瞬态错误自动重试 ≤2 次后成功", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "RT Ltd"), "RT Ltd"));
    addContact(db, "rt@rtltd.com", "Rt", cid);
    const id = db.select().from(schema.contacts).where(eq(schema.contacts.email, "rt@rtltd.com")).get()!.id;

    transportPlan = ["transient:421 Too many connections", "ok"];
    const r = await SendService.startSend([], [TPL], true, [id]);
    expect(r.success).toBe(true);
    await waitForDone();

    expect(sendCalls.length).toBe(2);            // 同组重试一次
    expect(SendService.getSendStatus().data!.sentCount).toBe(1);
    expect(SendService.getSendStatus().data!.failedCount).toBe(0);
    expect(db.select().from(schema.sendQueue).all()[0]!.status).toBe("sent");
  }, 20000);

  it("S4 永久错误 → 单账号失败、其他账号批次继续（熔断持久化）", async () => {
    const db = await newSandbox();
    const ca = companyId(db, (seedCompany(db, "A1"), "A1"));
    const cb = companyId(db, (seedCompany(db, "B1"), "B1"));
    const cc = companyId(db, (seedCompany(db, "C1"), "C1"));
    const cd = companyId(db, (seedCompany(db, "D1"), "D1"));
    const ids: number[] = [];
    for (const [n, cid] of [["p", ca], ["q", cb], ["r", cc], ["s", cd]] as const) {
      addContact(db, `${n}@m.com`, n.toUpperCase(), cid);
      ids.push(db.select().from(schema.contacts).where(eq(schema.contacts.email, `${n}@m.com`)).get()!.id);
    }
    seedAccounts(db, 2);
    const acctA = db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.email, "sender1@sb.com")).get()!;

    // A 账号的组全部返回 535（永久失败），B 账号的组成功
    SendService.setSendBccFn(async (item) => {
      sendCalls.push(item);
      if (item.accountId === acctA.id) return failResult("535 Invalid username or password");
      return okResult({ messageId: "<ok>" });
    });

    const r = await SendService.startSend([], [TPL], true, ids);
    expect(r.success).toBe(true);
    await waitForDone();

    const st = SendService.getSendStatus().data!;
    // 4 组轮换 2 账号 → A 恰 2 组失败、B 恰 2 组成功
    expect(st.failedCount).toBe(2);
    expect(st.sentCount).toBe(2);
    const rowA = db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.id, acctA.id)).get()!;
    expect(rowA.consecutiveFails).toBe(2); // 失败计数持久化（未达 3 次阈值不熔断，但已可见）
    for (const q of db.select().from(schema.sendQueue).all()) {
      if (q.accountId === acctA.id) expect(q.status).toBe("failed");
      else expect(q.status).toBe("sent");
    }
  }, 15000);

  it("S7 熔断摘除（n≥3）：剩余 pending 组标 blocked 而非真失败，失败统计不含未发送组", async () => {
    const db = await newSandbox();
    const ids: number[] = [];
    for (const [n, comp] of [["a","CA"],["b","CB"],["c","CC"],["d","CD"],["e","CE"],["f","CF"],["g","CG"]] as const) {
      const cid = companyId(db, (seedCompany(db, comp), comp));
      addContact(db, `${n}@${comp.toLowerCase()}.com`, n.toUpperCase(), cid);
      ids.push(db.select().from(schema.contacts).where(eq(schema.contacts.email, `${n}@${comp.toLowerCase()}.com`)).get()!.id);
    }
    seedAccounts(db, 2);
    const acctA = db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.email, "sender1@sb.com")).get()!;

    // A 账号组全部 535 永久失败（7 组轮换 2 账号 → A 拿 0,2,4,6 共 4 组；第 4 组是熔断摘除目标）
    SendService.setSendBccFn(async (item) => {
      sendCalls.push(item);
      if (item.accountId === acctA.id) return failResult("535 Invalid username or password");
      return okResult({ messageId: "<ok>" });
    });

    const r = await SendService.startSend([], [TPL], true, ids);
    expect(r.success).toBe(true);
    await waitForDone();

    const st = SendService.getSendStatus().data!;
    // A 真失败 3 组计入失败；被摘除的第 4 组（未发送）不计入
    expect(st.failedCount).toBe(3);
    expect(st.sentCount).toBe(3);               // B 账号 3 组成功
    expect(sendCalls.length).toBe(6);           // A 的第 4 组从未触达传输

    const qA = db.select().from(schema.sendQueue).all().filter(q => q.accountId === acctA.id);
    expect(qA.length).toBe(4);
    expect(qA.filter(q => q.status === "failed" && q.errorKind === "smtp_fail").length).toBe(3);
    expect(qA.filter(q => q.status === "failed" && q.errorKind === "blocked" && (q.error || "").includes("熔断")).length).toBe(1);

    // 账号熔断持久化
    const aRow = db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.id, acctA.id)).get()!;
    expect(aRow.consecutiveFails).toBe(3);
    expect(aRow.circuitOpenAt).not.toBeNull();
    // B 账号不受影响
    const bRow = db.select().from(schema.emailAccounts).where(eq(schema.emailAccounts.email, "sender2@sb.com")).get()!;
    expect(bRow.consecutiveFails).toBe(0);
  }, 15000);

  it("S8 多任务同批次并行（append）：运行中追加的任务组即时并入，各自开流并行（账号并发闸 ≤10）", async () => {
    const db = await newSandbox();
    seedAccounts(db, 2);
    const ids: number[] = [];
    for (const [n, comp] of [["a","CA"],["b","CB"],["c","CC"],["d","CD"],["e","CE"],["f","CF"],["g","CG"],["h","CH"]] as const) {
      const cid = companyId(db, (seedCompany(db, comp), comp));
      addContact(db, `${n}@${comp.toLowerCase()}.com`, n.toUpperCase(), cid);
      ids.push(db.select().from(schema.contacts).where(eq(schema.contacts.email, `${n}@${comp.toLowerCase()}.com`)).get()!.id);
    }
    const idsA = ids.slice(0, 4);
    const idsB = ids.slice(4, 8);
    for (const [tag, campaignIds] of [["a", idsA], ["b", idsB]] as const) {
      db.insert(schema.sendCampaigns).values({ id: `cam-${tag}`, name: `Campaign ${tag}`, status: "running", touchPlanJson: JSON.stringify([{ stage: "initial", delayDays: 0 }]) }).run();
      for (const contactId of campaignIds) db.insert(schema.sendCampaignTargets).values({ campaignId: `cam-${tag}`, contactId, status: "queued", round: 0, updatedAt: new Date().toISOString() }).run();
    }
    const mk = (tag: string, ids: number[]) => ids.map((cid, i) => ({
      id: `s8-${tag}-${i}`, companyName: tag.toUpperCase() + i, companyId: 0,
      recipients: [{ contactId: cid, email: `${tag}${i}@t.com`, name: tag.toUpperCase() + i }],
      accountId: 0, subject: TPL.subject, tplBody: TPL.body, contactVars: {},
      status: "pending" as const,
      campaignId: `cam-${tag}`,
    }) as SendService.SendItem);

    let appended = false;
    SendService.setSendBccFn(async (item) => {
      sendCalls.push(item);
      if (!appended) {
        // 引擎运行中（A 第一组发送时）追加任务 B → 应即时并入当前批次并行跑
        const qb = await SendService.startQueue(mk("b", idsB), true, { append: true });
        expect(qb.success).toBe(true);
        expect(qb.data!.batchId).toBe(SendService.getSendStatus().data!.batchId); // 同批次
        appended = true;
      }
      await new Promise(r => setTimeout(r, 20)); // 拉长发送窗口，让追加落在运行中
      return okResult({ messageId: `<s8-${sendCalls.length}>` });
    });

    const r = await SendService.startQueue(mk("a", idsA), true);
    expect(r.success).toBe(true);
    await waitForDone(15000);

    expect(appended).toBe(true);                 // 追加确实发生在运行中
    expect(sendCalls.length).toBe(8);            // A 4 + B 4 全发（并行流都收敛）
    const st = SendService.getSendStatus().data!;
    expect(st.totalItems).toBe(8);
    expect(st.sentCount).toBe(8);
    expect(st.failedCount).toBe(0);
    expect(st.campaigns).toEqual(expect.arrayContaining([
      expect.objectContaining({ campaignId: 'cam-a', sentCount: 4, isRunning: false }),
      expect.objectContaining({ campaignId: 'cam-b', sentCount: 4, isRunning: false }),
    ]));
    const rows = db.select().from(schema.sendQueue).all();
    expect(rows.length).toBe(8);
    expect(rows.every(x => x.status === "sent")).toBe(true);
    expect(new Set(rows.map(x => x.batchId)).size).toBe(1); // 追加不产生新批次
  }, 25000);

  it("发送前最终检查：联系人已回复时阻止任务队列中的下一封进入 SMTP", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "Reply Guard"), "Reply Guard"));
    addContact(db, "replied@reply.test", "Replied", cid);
    const contactId = db.select().from(schema.contacts).where(eq(schema.contacts.email, "replied@reply.test")).get()!.id;
    const campaignId = "campaign-reply-gate";
    db.insert(schema.sendCampaigns).values({
      id: campaignId, name: "Reply gate", status: "running", touchPlanJson: JSON.stringify([{ stage: "initial", delayDays: 0 }]),
    }).run();
    db.insert(schema.sendCampaignTargets).values({
      campaignId, contactId, status: "queued", round: 0, updatedAt: new Date().toISOString(),
    }).run();
    CampaignService.onContactSignal(contactId, "replied");

    const item = {
      id: "queued-after-reply", companyName: "Reply Guard", companyId: cid,
      recipients: [{ contactId, email: "replied@reply.test", name: "Replied" }],
      accountId: db.select().from(schema.emailAccounts).get()!.id,
      subject: TPL.subject, tplBody: TPL.body, contactVars: {}, status: "pending" as const, campaignId,
    };
    const started = await SendService.startQueue([item], true);
    expect(started.success).toBe(true);
    await waitForDone();
    expect(sendCalls).toHaveLength(0);
    expect(db.select().from(schema.sendQueue).where(eq(schema.sendQueue.id, item.id)).get()).toMatchObject({
      status: "failed", errorKind: "blocked",
    });
  }, 15000);

  it("发送前最终检查：联系人自动回复时也阻止任务队列进入 SMTP", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "Auto Reply Guard"), "Auto Reply Guard"));
    addContact(db, "autoreply@guard.test", "Auto Reply", cid);
    const contactId = db.select().from(schema.contacts).where(eq(schema.contacts.email, "autoreply@guard.test")).get()!.id;
    const campaignId = "campaign-autoreply-gate";
    db.insert(schema.sendCampaigns).values({
      id: campaignId, name: "Auto reply gate", status: "running", touchPlanJson: JSON.stringify([{ stage: "initial", delayDays: 0 }]),
    }).run();
    db.insert(schema.sendCampaignTargets).values({
      campaignId, contactId, status: "queued", round: 0, updatedAt: new Date().toISOString(),
    }).run();
    CampaignService.onContactSignal(contactId, "autoreply");

    const item = {
      id: "queued-after-autoreply", companyName: "Auto Reply Guard", companyId: cid,
      recipients: [{ contactId, email: "autoreply@guard.test", name: "Auto Reply" }],
      accountId: db.select().from(schema.emailAccounts).get()!.id,
      subject: TPL.subject, tplBody: TPL.body, contactVars: {}, status: "pending" as const, campaignId,
    };
    const started = await SendService.startQueue([item], true);
    expect(started.success).toBe(true);
    await waitForDone();
    expect(sendCalls).toHaveLength(0);
    expect(db.select().from(schema.sendQueue).where(eq(schema.sendQueue.id, item.id)).get()).toMatchObject({
      status: "failed", errorKind: "blocked",
    });
  }, 15000);

  it("S5 动态发信：单独发送渲染个性化正文 + CC 落库", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "Dyn Co"), "Dyn Co"));
    addContact(db, "d1@dyn.com", "Dan", cid);
    addContact(db, "d2@dyn.com", "Dora", cid);
    const ids = db.select().from(schema.contacts).all().map(c => c.id);
    const r = await SendService.startDynamicSend(ids, "跟进 {{company}}", "Hi {{firstName}}，附件报价。", true, "boss@corp.com", "individual");
    expect(r.success).toBe(true);
    await waitForDone();
    expect(sendCalls.length).toBe(2);                     // 单发模式每人一封
    expect(sendCalls.map(call => call.recipients.length)).toEqual([1, 1]);
    expect(sendCalls.every(call => call.subject === "跟进 Dyn Co")).toBe(true);
    expect(sendCalls.map(call => call.body).sort()).toEqual(["Hi Dan，附件报价。", "Hi Dora，附件报价。"]);
    expect(db.select().from(schema.sendQueue).all().every(row => row.cc === "boss@corp.com")).toBe(true);
  });

  it("S5b 合并一封（BCC）拒绝个性化变量，不进入发送队列", async () => {
    const db = await newSandbox();
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "Bcc Co"), "Bcc Co"));
    addContact(db, "b1@bcc.com", "Ben", cid);
    addContact(db, "b2@bcc.com", "Bella", cid);
    const ids = db.select().from(schema.contacts).all().map(c => c.id);
    const r = await SendService.startDynamicSend(ids, "Hello {{firstName}}", "Shared body", true, undefined, "bcc");
    expect(r).toMatchObject({ success: false });
    expect(r.success ? "" : r.error).toContain("BCC");
    expect(sendCalls).toHaveLength(0);
    expect(db.select().from(schema.sendQueue).all()).toHaveLength(0);
  });

  it("S6 阻隔模式（dryRun）：不触传输、阶段不推进", async () => {
    const db = await newSandbox();
    (h.cfg as { test: { dryRun: boolean } }).test.dryRun = true;
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "DR Co"), "DR Co"));
    addContact(db, "dr@dr.com", "Dr", cid);
    const id = db.select().from(schema.contacts).where(eq(schema.contacts.email, "dr@dr.com")).get()!.id;
    const r = await SendService.startSend([], [TPL], true, [id]);
    expect(r.success).toBe(true);
    await waitForDone();
    expect(sendCalls.length).toBe(0);                     // 阻隔：一次都不触传输
    expect(SendService.getSendStatus().data!.sentCount).toBe(1);
    const dr = db.select().from(schema.contacts).where(eq(schema.contacts.email, "dr@dr.com")).get()!;
    expect(dr.stage).toBe("cold");                        // 阻隔不算真实送达 → 阶段不动
    expect(db.select().from(schema.interactions).all().length).toBe(0); // 也不写发信回执
  });

  it("S6b 测试模式：任务账本完整推进，真实联系人阶段不变", async () => {
    const db = await newSandbox();
    (h.cfg as { test: { dryRun: boolean } }).test.dryRun = true;
    seedAccounts(db);
    const cid = companyId(db, (seedCompany(db, "Sim Co"), "Sim Co"));
    addContact(db, "sim@sim.com", "Sim", cid);
    const id = db.select().from(schema.contacts).where(eq(schema.contacts.email, "sim@sim.com")).get()!.id;
    const created = CampaignService.createCampaign({
      name: "模拟闭环", contactIds: [id], autoSend: true,
      touches: [{ stage: "initial", delayDays: 0, mode: "fixed", content: { subject: "Sim {{company}}", body: "Hello {{firstName}}" } }],
    });
    expect(created.success).toBe(true);
    await CampaignService.scanDueCampaigns();
    await waitForDone();

    const campaignId = (created as { data: { id: string } }).data.id;
    expect(db.select().from(schema.sendCampaigns).where(eq(schema.sendCampaigns.id, campaignId)).get()?.mode).toBe("test");
    const target = db.select().from(schema.sendCampaignTargets).where(eq(schema.sendCampaignTargets.campaignId, campaignId)).get()!;
    expect(target).toMatchObject({ round: 1, status: "sent" });
    expect(db.select().from(schema.sendQueue).where(eq(schema.sendQueue.campaignId, campaignId)).get()).toMatchObject({ status: "sent", mode: "test" });
    expect(db.select().from(schema.contacts).where(eq(schema.contacts.id, id)).get()?.stage).toBe("cold");
    expect(db.select().from(schema.interactions).all()).toHaveLength(0);
  });
});
