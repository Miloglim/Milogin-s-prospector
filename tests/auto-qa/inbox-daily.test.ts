import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  refreshInboxHistory: vi.fn(),
  deleteMessage: vi.fn(),
  deleteAllBounce: vi.fn(),
  deleteInboxLabel: vi.fn(),
  inboxSyncSnapshot: vi.fn(),
  suggestInboxFolders: vi.fn(),
  setInboxMessagePinned: vi.fn(),
  setInboxMessagesPinnedBatch: vi.fn(),
  bounceMatchStats: vi.fn(),
  markRead: vi.fn(),
  todayMailBrief: vi.fn(() => ({ success: true, data: { total: 1 } })),
  listInbox: vi.fn(),
  inboxSummary: vi.fn(),
  saveInboxQuoteFollowup: vi.fn(),
  saveQuoteFollowup: vi.fn(),
  refreshInbox: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../src/main/services/inbox.service", () => ({
  setInboxNetworkAllowed: vi.fn(), setImapFetchFn: vi.fn(), setImapFetchBodyFn: vi.fn(), setInboxPushFn: vi.fn(),
  setPostFetchAdapters: vi.fn(), setInboxAfterFetchAnalysis: vi.fn(), startAutoFetch: vi.fn(),
  setInboxBodyRecoveredFn: vi.fn(),
  refreshInboxHistory: mocks.refreshInboxHistory,
  deleteMessage: mocks.deleteMessage,
  deleteAllBounce: mocks.deleteAllBounce,
  deleteInboxLabel: mocks.deleteInboxLabel,
  inboxSyncSnapshot: mocks.inboxSyncSnapshot,
  suggestInboxFolders: mocks.suggestInboxFolders,
  setInboxMessagePinned: mocks.setInboxMessagePinned,
  setInboxMessagesPinnedBatch: mocks.setInboxMessagesPinnedBatch,
  bounceMatchStats: mocks.bounceMatchStats,
  markRead: mocks.markRead,
  listInbox: mocks.listInbox,
  inboxSummary: mocks.inboxSummary,
  saveInboxQuoteFollowup: mocks.saveInboxQuoteFollowup,
  refreshInbox: mocks.refreshInbox,
}));
vi.mock("../../src/main/services/mail-brief.service", () => ({ todayMailBrief: mocks.todayMailBrief }));
vi.mock("../../src/main/services/send.service", () => ({ startQueue: vi.fn() }));
vi.mock("../../src/main/adapters/smtp.adapter", () => ({ sendBcc: vi.fn() }));
vi.mock("../../src/main/services/campaign.service", () => ({
  setCampaignNetworkAllowed: vi.fn(), setCampaignQueueFn: vi.fn(), startCampaignScheduler: vi.fn(),
}));
vi.mock("../../src/main/services/inbox-analysis.service", () => ({
  createInboxAnalysisService: () => ({ stop: vi.fn(), enqueueRecent: vi.fn(), status: () => ({ enabled: true, pending: 2, ready: 1, failed: 0 }) }),
}));
vi.mock("../../src/main/services/inquiry-quote.service", () => ({
  createInquiryQuoteService: () => ({
    analyze: vi.fn(async () => ({ messageId: 7, candidates: [] })),
    draft: vi.fn(async () => ({ subject: "Quote", body: "Body" })),
  }),
}));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../src/main/core/inbox-ai-mode", () => ({ currentMailAiMode: () => "off" }));
vi.mock("../../src/main/core/reply-attachments", () => ({ replyAttachments: vi.fn() }));
vi.mock("../../src/main/services/assistant-bus", () => ({ wakeAssistant: vi.fn() }));
vi.mock("../../src/main/core/inquiry-quote-storage", () => ({ saveInboxQuoteFollowup: mocks.saveQuoteFollowup }));
vi.mock("../../src/main/services/inbox-net.service", () => ({
  isPop3Port: vi.fn(() => false), doFetch: vi.fn(), fetchBody: vi.fn(), backfillBounceDeep: vi.fn(),
  detectSent: vi.fn(), setNetPushFn: vi.fn(), closeSharedImapClients: vi.fn(),
}));

import { registerInboxIPC } from "../../src/main/transport/inbox.ipc";

describe("inbox:syncHistory", () => {
  it("转发历史区间参数，成功时返回邮件行数据", async () => {
    registerInboxIPC();
    const history = mocks.handlers.get(IPC.INBOX.SYNC_HISTORY)!;
    // qa-daily:2026-12-04
    const rows = [{ id: 9, subject: "Re: 报价", fromEmail: "buyer@example.invalid", receivedAt: "2026-11-02T00:00:00.000Z" }];
    mocks.refreshInboxHistory.mockResolvedValueOnce({ success: true, data: rows });
    expect(await history({}, { accountId: 3, months: 6 })).toEqual({ success: true, data: rows });
    expect(mocks.refreshInboxHistory).toHaveBeenLastCalledWith({ accountId: 3, months: 6 });

    mocks.refreshInboxHistory.mockResolvedValueOnce({ success: false, error: "请先完成最近邮件首次同步" });
    expect(await history({}, undefined)).toEqual({ success: false, error: "请先完成最近邮件首次同步" });
    expect(mocks.refreshInboxHistory).toHaveBeenLastCalledWith(undefined);
  });
});

describe("inbox:delete", () => {
  it("合法邮件 ID 交给删除服务，非法 ID 不落库", async () => {
    registerInboxIPC();
    const remove = mocks.handlers.get(IPC.INBOX.DELETE)!;
    // qa-daily:2026-12-05
    mocks.deleteMessage.mockResolvedValueOnce({ success: true, data: undefined });
    expect(await remove({}, 5)).toEqual({ success: true, data: undefined });
    expect(mocks.deleteMessage).toHaveBeenCalledWith(5);

    expect(await remove({}, 0)).toMatchObject({ success: false });
    expect(mocks.deleteMessage).toHaveBeenCalledTimes(1);
  });
});

describe("inbox:deleteBounce", () => {
  it("退信删除返回删除数量并包成统一结构", async () => {
    registerInboxIPC();
    const remove = mocks.handlers.get(IPC.INBOX.DELETE_BOUNCE)!;
    // qa-daily:2026-12-06
    mocks.deleteAllBounce.mockResolvedValueOnce({ success: true, data: { deleted: 3 } });
    expect(await remove({})).toEqual({ success: true, data: { deleted: 3 } });
    expect(mocks.deleteAllBounce).toHaveBeenCalledTimes(1);
  });
});

describe("inbox:labelDelete", () => {
  it("删除标签返回服务结果并转发请求", async () => {
    registerInboxIPC();
    const remove = mocks.handlers.get(IPC.INBOX.LABEL_DELETE)!;
    const input = { labelId: "l1" };
    // qa-daily:2026-12-07
    mocks.deleteInboxLabel.mockResolvedValueOnce({ success: true, data: { deleted: 1 } });
    expect(await remove({}, input)).toEqual({ success: true, data: { deleted: 1 } });
    expect(mocks.deleteInboxLabel).toHaveBeenCalledWith(input);
  });
});

describe("inbox:syncState", () => {
  it("同步状态直接返回快照", async () => {
    registerInboxIPC();
    const state = mocks.handlers.get(IPC.INBOX.SYNC_STATE)!;
    // qa-daily:2026-12-07
    mocks.inboxSyncSnapshot.mockReturnValueOnce({ accounts: [] });
    expect(await state({})).toEqual({ accounts: [] });
  });
});

describe("inbox:folderSuggest", () => {
  it("目录建议转发请求并返回建议列表", async () => {
    registerInboxIPC();
    const suggest = mocks.handlers.get(IPC.INBOX.FOLDER_SUGGEST)!;
    const input = { accountId: 1, folders: ["INBOX"] };
    // qa-daily:2026-12-08
    mocks.suggestInboxFolders.mockResolvedValueOnce({ success: true, data: [{ folder: "INBOX", count: 3 }] });
    expect(await suggest({}, input)).toEqual({ success: true, data: [{ folder: "INBOX", count: 3 }] });
    expect(mocks.suggestInboxFolders).toHaveBeenCalledWith(input);
  });
});

describe("inbox:pinMessage", () => {
  it("置顶消息转发请求并返回最新状态", async () => {
    registerInboxIPC();
    const pin = mocks.handlers.get(IPC.INBOX.PIN_MESSAGE)!;
    const input = { messageId: 7, pinned: true };
    // qa-daily:2026-12-09
    mocks.setInboxMessagePinned.mockResolvedValueOnce({ success: true, data: { messageId: 7, pinned: true } });
    expect(await pin({}, input)).toEqual({ success: true, data: { messageId: 7, pinned: true } });
    expect(mocks.setInboxMessagePinned).toHaveBeenCalledWith(input);
  });
});

describe("inbox:pinMessageBatch", () => {
  it("批量置顶转发 ID 列表并返回更新数", async () => {
    registerInboxIPC();
    const pin = mocks.handlers.get(IPC.INBOX.PIN_MESSAGE_BATCH)!;
    const input = { messageIds: [1, 2], pinned: true };
    // qa-daily:2026-12-10
    mocks.setInboxMessagesPinnedBatch.mockResolvedValueOnce({ success: true, data: { updated: 2 } });
    expect(await pin({}, input)).toEqual({ success: true, data: { updated: 2 } });
    expect(mocks.setInboxMessagesPinnedBatch).toHaveBeenCalledWith(input);
  });
});

describe("inbox:analysisStatus", () => {
  it("分析状态返回待处理与已完成数量", async () => {
    registerInboxIPC();
    const status = mocks.handlers.get(IPC.INBOX.ANALYSIS_STATUS)!;
    // qa-daily:2026-12-11
    expect(await status({})).toEqual({ success: true, data: { enabled: true, pending: 2, ready: 1, failed: 0 } });
  });
});

describe("inbox:quoteAnalyze", () => {
  it("报价分析返回询价卡", async () => {
    registerInboxIPC();
    const analyze = mocks.handlers.get(IPC.INBOX.QUOTE_ANALYZE)!;
    // qa-daily:2026-12-12
    expect(await analyze({}, 7)).toEqual({ success: true, data: { messageId: 7, candidates: [] } });
  });
});

describe("inbox:bounceMatchStats", () => {
  it("退信匹配统计返回服务结果", async () => {
    registerInboxIPC();
    const stats = mocks.handlers.get(IPC.INBOX.BOUNCE_MATCH_STATS)!;
    // qa-daily:2026-12-12
    mocks.bounceMatchStats.mockResolvedValueOnce({ success: true, data: { matched: 2, unmatched: 1 } });
    expect(await stats({})).toEqual({ success: true, data: { matched: 2, unmatched: 1 } });
  });
});

describe("inbox:quoteDraft", () => {
  it("报价起草返回主题正文", async () => {
    registerInboxIPC();
    const draft = mocks.handlers.get(IPC.INBOX.QUOTE_DRAFT)!;
    // qa-daily:2026-12-13
    expect(await draft({}, 7)).toEqual({ subject: "Quote", body: "Body" });
  });
});

describe("inbox:todayBrief", () => {
  it("今日概览返回只读快照", async () => {
    registerInboxIPC();
    const brief = mocks.handlers.get(IPC.INBOX.TODAY_BRIEF)!;
    // qa-daily:2026-12-14
    expect(await brief({})).toEqual({ success: true, data: { total: 1 } });
  });
});

describe("inbox:markRead", () => {
  it("标记已读转发邮件 ID", async () => {
    registerInboxIPC();
    const mark = mocks.handlers.get(IPC.INBOX.MARK_READ)!;
    // qa-daily:2026-12-14
    mocks.markRead.mockResolvedValueOnce({ success: true, data: { id: 3 } });
    expect(await mark({}, 3)).toEqual({ success: true, data: { id: 3 } });
  });
});

describe("inbox:list invalid", () => {
  it("列表服务失败时原样返回错误", async () => {
    registerInboxIPC();
    const list = mocks.handlers.get(IPC.INBOX.LIST)!;
    // qa-daily:2026-12-15
    mocks.listInbox.mockResolvedValueOnce({ success: false, error: "无效的邮件列表请求" });
    expect(await list({}, [])).toEqual({ success: false, error: "无效的邮件列表请求" });
  });
});

describe("inbox:summary invalid", () => {
  it("汇总服务失败时原样返回错误", async () => {
    registerInboxIPC();
    const summary = mocks.handlers.get(IPC.INBOX.SUMMARY)!;
    // qa-daily:2026-12-15
    mocks.inboxSummary.mockResolvedValueOnce({ success: false, error: "无效的邮件汇总请求" });
    expect(await summary({}, [])).toEqual({ success: false, error: "无效的邮件汇总请求" });
  });
});

describe("inbox:quoteFollowup", () => {
  it("保存报价跟进返回任务引用", async () => {
    registerInboxIPC();
    const save = mocks.handlers.get(IPC.INBOX.QUOTE_FOLLOWUP)!;
    // qa-daily:2026-12-16
    mocks.saveQuoteFollowup.mockReturnValueOnce({ taskId: 9 });
    expect(await save({}, { messageId: 7, title: "跟进", dueAt: "2026-12-20T09:00:00.000Z", operationKey: "k1" })).toEqual({ success: true, data: { taskId: 9 } });
  });
});

describe("inbox:fetch invalid", () => {
  it("抓取失败时原样返回错误", async () => {
    registerInboxIPC();
    const fetch = mocks.handlers.get(IPC.INBOX.FETCH)!;
    // qa-daily:2026-12-16
    mocks.refreshInbox.mockResolvedValueOnce({ success: false, error: "当前离线，无法刷新邮件。" });
    expect(await fetch({}, 1)).toEqual({ success: false, error: "当前离线，无法刷新邮件。" });
  });
});

describe("inbox:syncState invalid", () => {
  it("同步状态忽略多余入参并返回快照", async () => {
    registerInboxIPC();
    const state = mocks.handlers.get(IPC.INBOX.SYNC_STATE)!;
    // qa-daily:2026-12-17
    mocks.inboxSyncSnapshot.mockReturnValueOnce({ accounts: [] });
    expect(await state({}, { bad: true })).toEqual({ accounts: [] });
  });
});

describe("inbox:syncHistory invalid", () => {
  it("历史同步失败时原样返回错误", async () => {
    registerInboxIPC();
    const history = mocks.handlers.get(IPC.INBOX.SYNC_HISTORY)!;
    // qa-daily:2026-12-17
    mocks.refreshInboxHistory.mockResolvedValueOnce({ success: false, error: "历史同步月份无效" });
    expect(await history({}, { months: 0 })).toEqual({ success: false, error: "历史同步月份无效" });
  });
});

describe("inbox:classify invalid", () => {
  it("缺邮件 ID 或分类直接拒绝", async () => {
    registerInboxIPC();
    const classify = mocks.handlers.get(IPC.INBOX.CLASSIFY)!;
    // qa-daily:2026-12-18
    expect(await classify({}, {})).toEqual({ success: false, error: "参数错误" });
  });
});

describe("inbox:markRead invalid", () => {
  it("非法邮件 ID 不调用已读服务", async () => {
    registerInboxIPC();
    const mark = mocks.handlers.get(IPC.INBOX.MARK_READ)!;
    mocks.markRead.mockClear();
    // qa-daily:2026-12-18
    expect(await mark({}, 0)).toEqual({ success: false, error: "参数错误" });
    expect(mocks.markRead).not.toHaveBeenCalled();
  });
});
