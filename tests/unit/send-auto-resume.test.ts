import { describe, it, expect, vi, beforeAll } from "vitest";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import * as path from "path";
import * as schema from "../../src/main/db/schema";

// ═══════════════════════════════════════════════════════════════
// 中断批次启动确认（P0-01）：
//   · 批次真实启动时写 config.runningBatch、结束/取消时清除；
//   · 退出/崩溃后标志残留 → 启动只认领标记，绝不自动外发；
//   · 用户确认后才由主进程调用 resumeQueue(batchId) 恢复原批次；
//   · 两步式手动入队（autoStart=false）不写标志 → 重启不被误自动启动。
//   dryRun 配置下 runBatchLoop 首轮无 await，同步跑完 —— 断言确定性有保障。
// ═══════════════════════════════════════════════════════════════

type Driz = ReturnType<typeof drizzle<typeof schema>>;
const h = { db: null as unknown as Driz, cfg: null as Record<string, unknown> };

vi.mock("../../src/main/db", () => ({
  getDb: () => h.db,
  saveDatabase: () => {},
  getRawDb: () => ({
    prepare: (_sql: string) => ({ all: () => [], get: () => null }),
    transaction: (fn: () => void) => () => fn(),
  }),
}));
vi.mock("../../src/main/config", () => ({
  DEFAULT_SCHEDULE: { timeWindowEnabled: true, startHour: 9, endHour: 8, groupSize: 20, groupDelayMinSeconds: 0, groupDelayMaxSeconds: 0 },
  loadConfig: () => h.cfg,
  saveConfig: () => {},
  APP_ROOT: "/tmp/sandbox",
  DB_PATH: "/tmp/sandbox/db",
  getResourcesRoot: () => "/tmp/sandbox/assets",
}));
vi.mock("../../src/main/logger", () => ({
  Log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
vi.mock("../../src/main/services/inbox.service", () => ({
  writeBodyForLastInsert: async () => {},
}));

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
`;

let SQLLIB: Awaited<ReturnType<typeof initSqlJs>>;
type SendService = typeof import("../../src/main/services/send.service");
let S: SendService;

/** 模拟一次干净重启：全新内存库 + 全新 send.service 模块实例 */
async function restartWith(opts: {
  rows: Array<{ id: string; status: string; campaignId?: string; batchId?: string }>;
  runningBatch?: { batchId: string; startedAt: string } | null;
}): Promise<void> {
  const raw = new SQLLIB.Database();
  raw.run(DDL);
  h.db = drizzle(raw, { schema });
  h.cfg = {
    fromName: "Sandbox", schedule: { timeWindowEnabled: true, startHour: 9, endHour: 8, groupSize: 20, groupDelayMinSeconds: 0, groupDelayMaxSeconds: 0 },
    test: { email: "self@test.local", company: "Test Co", enabled: true, dryRun: false },
    crm: { followupDays: {}, todoAdvanceDays: 2, autoArchiveDays: 30 },
    sendQuota: { dailyLimit: 0, firstSendAt: null, sentToday: 0 },
    runningBatch: opts.runningBatch ?? null,
  };
  const db = h.db;
  db.insert(schema.emailAccounts).values({ email: "sender@test.local", encryptedPass: "x" } as never).run();
  for (const r of opts.rows) {
    db.insert(schema.sendQueue).values({
      id: r.id, batchId: r.batchId ?? "batch-ab12cd34", campaignId: r.campaignId ?? null,
      mode: "live",
      recipients: JSON.stringify([{ contactId: 1, email: "a@b.c", name: "A" }]),
      accountId: 1, status: r.status, createdAt: new Date().toISOString(),
    }).run();
  }
  vi.resetModules();
  S = await import("../../src/main/services/send.service");
  S.setSaveConfigFn(c => { h.cfg = c as Record<string, unknown>; }); // 与生产 registerSendIPC 同款注入
}

beforeAll(async () => {
  if (!SQLLIB) SQLLIB = await initSqlJs({ locateFile: f => path.resolve(process.cwd(), "node_modules/sql.js/dist", f) });
});

describe("中断批次启动确认", () => {
  it('continues local SMTP after the center connection drops', async () => {
    await restartWith({ rows: [{ id: 'first', status: 'pending' }, { id: 'second', status: 'pending' }] });
    (h.cfg.test as { dryRun: boolean }).dryRun = false;
    let online = true;
    const smtp = vi.fn(async () => {
      online = false;
      return { success: true as const, data: { messageId: 'synthetic-inflight' } };
    });
    S.setSendBccFn(smtp);
    S.setSendNetworkAllowed(() => online);
    vi.useFakeTimers();
    try {
      expect(S.resumeQueue()).toMatchObject({ success: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(smtp).toHaveBeenCalledTimes(2);
      expect(S.getSendStatus()).toMatchObject({ success: true, data: { isPaused: false } });
    } finally {
      S.cancelSend();
      await vi.advanceTimersByTimeAsync(1000);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it('center offline does not block local SMTP or local queue recovery', async () => {
    await restartWith({ rows: [{ id: 'offline-pending', status: 'pending' }] });
    const smtp = vi.fn(async () => ({ success: true as const, data: { messageId: null } }));
    S.setSendBccFn(smtp);
    S.setSendNetworkAllowed(() => false);
    vi.useFakeTimers();
    try {
      expect(S.resumeQueue()).toMatchObject({ success: true });
      expect(S.resumeSend()).toMatchObject({ success: true });
      expect(await S.sendTestMessage({ to: 'synthetic@example.test', accountId: 1 })).toMatchObject({ success: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(smtp).toHaveBeenCalled();
      expect(await S.startQueue([{
        id: 'center-offline', companyName: 'Center', companyId: 1, centerScope: 'shared',
        recipients: [{ contactId: 1, email: 'center@example.test', name: 'Center', centerReference: { contactId: 1, customerId: 'c-1' } }],
        accountId: 1, subject: 'Center', tplBody: 'Center', contactVars: {}, status: 'pending',
      }], true)).toMatchObject({ success: false });
    } finally {
      S.cancelSend();
      await vi.advanceTimersByTimeAsync(1000);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it("退出时批次在跑：启动只认领标记，不自动发送", async () => {
    await restartWith({
      rows: [{ id: "g1", status: "sent" }, { id: "g2", status: "pending" }],
      runningBatch: { batchId: "batch-ab12cd34", startedAt: new Date().toISOString() },
    });
    const interrupted = S.claimInterruptedBatch();

    const st = S.getSendStatus();
    expect(interrupted?.batchId).toBe("batch-ab12cd34");
    expect(st.data!.isRunning).toBe(false);
    expect(h.cfg.runningBatch).toBeNull();
    expect((h.cfg.interruptedBatch as { batchId: string }).batchId).toBe("batch-ab12cd34");
    expect(S.getQueueItems().data!.find(i => i.id === "g2")!.status).toBe("pending");
  });

  it("确认恢复时只发送被认领批次，不带上其他待发送队列", async () => {
    await restartWith({
      rows: [{ id: "g1", status: "pending" }],
      runningBatch: { batchId: "batch-ab12cd34", startedAt: new Date().toISOString() },
    });
    h.db.insert(schema.sendQueue).values({
      id: "other", batchId: "other-batch", recipients: JSON.stringify([{ contactId: 2, email: "b@b.c", name: "B" }]),
      accountId: 1, status: "pending", createdAt: new Date().toISOString(),
    }).run();
    (h.cfg.test as { dryRun: boolean }).dryRun = true;
    h.db.update(schema.sendQueue).set({ mode: "test" }).run();

    S.claimInterruptedBatch();
    const summary = S.getInterruptedBatchStatus();
    const restored = S.resumeInterruptedBatch();

    expect(summary.data).toMatchObject({ batchId: "batch-ab12cd34", pendingGroups: 1, pendingRecipients: 1 });
    expect(restored.success).toBe(true);
    const queue = S.getQueueItems().data!;
    expect(queue.find(i => i.id === "g1")!.status).toBe("sent");
    expect(h.db.select().from(schema.sendQueue).all().find(i => i.id === "other")!.status).toBe("pending");
    expect(h.cfg.interruptedBatch).toBeNull();
  });

  it("模式开关变化时阻止把测试中断批次当成真实批次恢复", async () => {
    await restartWith({
      rows: [{ id: "test-batch", status: "pending" }],
      runningBatch: { batchId: "batch-ab12cd34", startedAt: new Date().toISOString() },
    });
    h.db.update(schema.sendQueue).set({ mode: "test" }).run();
    S.claimInterruptedBatch();

    const summary = S.getInterruptedBatchStatus();
    expect(summary).toMatchObject({ success: true, data: { mode: "test", pendingGroups: 1 } });
    const restored = S.resumeInterruptedBatch();
    expect(restored.success).toBe(false);
    expect(restored.success ? "" : restored.error).toContain("测试批次");
    expect(h.cfg.interruptedBatch).not.toBeNull();
  });

  it("clears an interrupted marker when no pending item can be recovered", async () => {
    await restartWith({
      rows: [{ id: "already-sent", status: "sent" }],
      runningBatch: { batchId: "batch-ab12cd34", startedAt: new Date().toISOString() },
    });
    S.claimInterruptedBatch();

    const summary = S.getInterruptedBatchStatus();
    expect(summary).toEqual({ success: true, data: null });
    expect(h.cfg.interruptedBatch).toBeNull();
  }, 10_000);

  it("两步式手动入队（无标志）：重启不误自动启动，pending 原样保留", async () => {
    await restartWith({ rows: [{ id: "g1", status: "pending" }], runningBatch: null });
    expect(S.claimInterruptedBatch()).toBeNull();

    expect(S.getSendStatus().data!.isRunning).toBe(false);
    expect(h.cfg.runningBatch).toBeNull();
    expect(S.getQueueItems().data!.find(i => i.id === "g1")!.status).toBe("pending");
  });

  it("批次冻结的 test 模式不会被当前 live 开关改成真实 SMTP", async () => {
    await restartWith({ rows: [] });
    (h.cfg.test as { dryRun: boolean }).dryRun = false;
    const smtp = vi.fn(async () => ({ success: true as const, data: { messageId: "should-not-send" } }));
    S.setSendBccFn(smtp);
    vi.useFakeTimers();
    try {
      const queued = await S.startQueue([{
        id: "frozen-test", mode: "test", companyName: "Frozen", companyId: 1,
        recipients: [{ contactId: 1, email: "test@example.test", name: "Test" }],
        accountId: 1, subject: "Test", tplBody: "Test", contactVars: {}, status: "pending",
      }], true);
      expect(queued.success).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(smtp).not.toHaveBeenCalled();
      expect(h.db.select().from(schema.sendQueue).all().find(row => row.id === "frozen-test")?.status).toBe("sent");
    } finally {
      S.cancelSend();
      await vi.advanceTimersByTimeAsync(1000);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("启动一个模式的队列不会删除另一个模式的账本", async () => {
    await restartWith({ rows: [] });
    (h.cfg.test as { dryRun: boolean }).dryRun = true;
    expect((await S.startQueue([{
      id: "test-ledger", companyName: "Test", companyId: 1,
      recipients: [{ contactId: 1, email: "test@example.test", name: "Test" }],
      accountId: 1, subject: "Test", tplBody: "Test", contactVars: {}, status: "pending",
    }], false)).success).toBe(true);
    (h.cfg.test as { dryRun: boolean }).dryRun = false;
    expect((await S.startQueue([{
      id: "live-ledger", companyName: "Live", companyId: 2,
      recipients: [{ contactId: 2, email: "live@example.test", name: "Live" }],
      accountId: 1, subject: "Live", tplBody: "Live", contactVars: {}, status: "pending",
    }], false)).success).toBe(true);
    const rows = h.db.select().from(schema.sendQueue).all();
    expect(rows.find(row => row.id === "test-ledger")?.mode).toBe("test");
    expect(rows.find(row => row.id === "live-ledger")?.mode).toBe("live");
  });

  it("任务卡启动只恢复该 campaign 的待发队列", async () => {
    await restartWith({ rows: [
      { id: "campaign-a", status: "pending", campaignId: "a", batchId: "batch-a" },
      { id: "campaign-b", status: "pending", campaignId: "b", batchId: "batch-b" },
    ] });
    (h.cfg.test as { dryRun: boolean }).dryRun = false;
    S.setSendBccFn(vi.fn(async () => ({ success: true as const, data: { messageId: null } })));
    S.setSendNetworkAllowed(() => true);
    const result = S.resumeQueue({ campaignId: "a" });
    expect(result).toMatchObject({ success: true, data: { batchId: "batch-a", queued: 1 } });
    const rows = h.db.select().from(schema.sendQueue).all();
    expect(rows.find(row => row.id === "campaign-b")?.status).toBe("pending");
    S.cancelSend();
  });

  it("标志残留但队列无 pending 行（批次其实已完成）：不启动、标志清掉不残留", async () => {
    await restartWith({
      rows: [{ id: "g1", status: "sent" }],
      runningBatch: { batchId: "batch-ab12cd34", startedAt: new Date().toISOString() },
    });
    expect(S.claimInterruptedBatch()?.batchId).toBe("batch-ab12cd34");

    expect(S.getSendStatus().data!.isRunning).toBe(false);
    expect(h.cfg.runningBatch).toBeNull();
  });
});
