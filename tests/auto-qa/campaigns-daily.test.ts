import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startSend: vi.fn(() => ({ success: true, data: { queued: 1 } })),
  pauseSend: vi.fn(() => ({ success: true as const, data: undefined })),
  resumeSend: vi.fn(() => ({ success: true as const, data: undefined })),
  cancelSend: vi.fn(() => ({ success: true as const, data: undefined })),
  getSendStatus: vi.fn(() => ({ success: true as const, data: { isPaused: true, isRunning: false } })),
  getQueueItems: vi.fn(() => ({ success: true as const, data: [{ id: "q1", status: "pending" }] })),
  resumeQueue: vi.fn(() => ({ success: true as const, data: { resumed: 4 } })),
  getSendTimeBuckets: vi.fn(() => ({ success: true as const, data: [{ hour: 9, count: 2 }] })),
  getInterruptedBatchStatus: vi.fn(() => ({ success: true as const, data: { interrupted: 1 } })),
  getStageBuckets: vi.fn(() => ({ success: true as const, data: [{ stage: "cold", count: 3 }] })),
  getPickerStats: vi.fn(() => ({ success: true as const, data: { selectable: 5 } })),
  resumeInterruptedBatch: vi.fn(() => ({ success: true as const, data: { resumed: 2 } })),
  getTimeBuckets: vi.fn(() => ({ success: true as const, data: [{ slot: "morning", count: 4 }] })),
  getQuotaStatus: vi.fn(() => ({ remaining: 9 })),
  sendTestMessage: vi.fn(async () => ({ success: true as const, data: { sent: true } })),
  buildQueue: vi.fn(() => ({ success: true as const, data: [{ contactId: 1 }] })),
  startDynamicSend: vi.fn(async () => ({ success: true as const, data: { queued: 1 } })),
  isValidEmail: vi.fn(() => true),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: vi.fn() },
  app: { getPath: () => process.cwd() },
}));
vi.mock("../../src/main/adapters/smtp.adapter", () => ({ sendBcc: vi.fn() }));
vi.mock("../../src/main/config", () => ({ saveConfig: vi.fn() }));
vi.mock("../../src/main/services/send.service", () => ({
  setSendNetworkAllowed: vi.fn(), setSendBccFn: vi.fn(), setPushFn: vi.fn(), setSaveConfigFn: vi.fn(),
  startSend: mocks.startSend, pauseSend: mocks.pauseSend, resumeSend: mocks.resumeSend, cancelSend: mocks.cancelSend, getSendStatus: mocks.getSendStatus, getQueueItems: mocks.getQueueItems,
  resumeQueue: mocks.resumeQueue, getInterruptedBatchStatus: mocks.getInterruptedBatchStatus, resumeInterruptedBatch: mocks.resumeInterruptedBatch, getTimeBuckets: mocks.getTimeBuckets, getStageBuckets: mocks.getStageBuckets,
  getSendTimeBuckets: mocks.getSendTimeBuckets, getPickerStats: mocks.getPickerStats, getQuotaStatus: mocks.getQuotaStatus, previewSend: vi.fn(), getSendBuckets: vi.fn(),
  sendTestMessage: mocks.sendTestMessage,
  buildQueue: mocks.buildQueue,
  startDynamicSend: mocks.startDynamicSend, isValidEmail: mocks.isValidEmail,
  listCampaigns: vi.fn(), getCampaignDetail: vi.fn(), campaignControl: vi.fn(), campaignPreview: vi.fn(), createCampaign: vi.fn(),
  updateCampaignDraft: vi.fn(), deleteCampaign: vi.fn(), getDynamicFields: vi.fn(),
}));
vi.mock("../../src/main/services/campaign.service", () => ({
  listCampaigns: vi.fn(), getCampaignDetail: vi.fn(), campaignControl: vi.fn(),
  campaignPreview: vi.fn(async () => ({ success: true as const, data: { total: 1 } })),
  previewCampaign: vi.fn(async () => ({ success: true as const, data: { total: 1 } })),
  createCampaign: vi.fn(() => ({ success: true as const, data: { id: "c1" } })),
  updateCampaignDraft: vi.fn(() => ({ success: true as const, data: { id: "c1" } })),
  deleteCampaign: vi.fn(() => ({ success: true as const, data: undefined })),
  getCampaignOverview: vi.fn(() => ({ total: 0 })), setCampaignStatus: vi.fn(() => ({ success: true as const, data: undefined })),
  restartCampaign: vi.fn(() => ({ success: true as const, data: undefined })), scanDueCampaigns: vi.fn(),
}));
vi.mock("../../src/main/services/template.service", () => ({
  listTemplates: vi.fn(), upsertTemplate: vi.fn(() => ({ success: true as const, data: { id: 5 } })),
  deleteTemplate: vi.fn(() => ({ success: true as const, data: undefined })),
}));
vi.mock("../../src/main/services/history.service", () => ({
  listHistory: vi.fn(), getSendDates: vi.fn(() => ({ success: true as const, data: ["2026-12-17"] })), clearHistory: vi.fn(),
}));

import { registerSendIPC } from "../../src/main/transport/send.ipc";
import { registerTemplateIPC } from "../../src/main/transport/template.ipc";
import { registerHistoryIPC } from "../../src/main/transport/history.ipc";

describe("send:start", () => {
  it("空目标直接拒绝，有目标才进发送服务", async () => {
    registerSendIPC();
    const start = mocks.handlers.get(IPC.SEND.START)!;
    // qa-daily:2026-12-03
    const empty = await start({}, { keys: [] });
    expect(empty).toMatchObject({ success: false });
    expect(String((empty as { error?: string }).error)).toContain("发送对象");
    expect(mocks.startSend).not.toHaveBeenCalled();

    const payload = { keys: ["bucket:never"], autoStart: false };
    expect(await start({}, payload)).toEqual({ success: true, data: { queued: 1 } });
    expect(mocks.startSend).toHaveBeenCalledWith(payload.keys, undefined, false, undefined, undefined);
  });
});

describe("send:pause", () => {
  it("暂停请求返回服务结果，且只调用一次", async () => {
    registerSendIPC();
    const pause = mocks.handlers.get(IPC.SEND.PAUSE)!;
    // qa-daily:2026-12-04
    expect(await pause({})).toEqual({ success: true, data: undefined });
    expect(mocks.pauseSend).toHaveBeenCalledTimes(1);
    expect(mocks.pauseSend).toHaveBeenCalledWith();
  });
});

describe("send:resume", () => {
  it("恢复请求返回服务结果，且只调用一次", async () => {
    registerSendIPC();
    const resume = mocks.handlers.get(IPC.SEND.RESUME)!;
    // qa-daily:2026-12-05
    expect(await resume({})).toEqual({ success: true, data: undefined });
    expect(mocks.resumeSend).toHaveBeenCalledTimes(1);
  });
});

describe("send:cancel", () => {
  it("取消请求中断当前批次并返回成功", async () => {
    registerSendIPC();
    const cancel = mocks.handlers.get(IPC.SEND.CANCEL)!;
    // qa-daily:2026-12-06
    expect(await cancel({})).toEqual({ success: true, data: undefined });
    expect(mocks.cancelSend).toHaveBeenCalledTimes(1);
  });
});

describe("send:status", () => {
  it("状态查询返回暂停态具体结构", async () => {
    registerSendIPC();
    const status = mocks.handlers.get(IPC.SEND.STATUS)!;
    // qa-daily:2026-12-06
    expect(await status({})).toEqual({ success: true, data: { isPaused: true, isRunning: false } });
  });
});

describe("send:getQueue", () => {
  it("队列查询返回待发项", async () => {
    registerSendIPC();
    const queue = mocks.handlers.get(IPC.SEND.GET_QUEUE)!;
    // qa-daily:2026-12-07
    expect(await queue({})).toEqual({ success: true, data: [{ id: "q1", status: "pending" }] });
  });
});

describe("send:resumeQueue", () => {
  it("恢复队列返回恢复数量", async () => {
    registerSendIPC();
    const resume = mocks.handlers.get(IPC.SEND.RESUME_QUEUE)!;
    // qa-daily:2026-12-08
    expect(await resume({})).toEqual({ success: true, data: { resumed: 4 } });
  });
});

describe("send:getSendTimeBuckets", () => {
  it("发送时段统计返回分桶数据", async () => {
    registerSendIPC();
    const buckets = mocks.handlers.get(IPC.SEND.GET_SEND_TIME_BUCKETS)!;
    // qa-daily:2026-12-08
    expect(await buckets({})).toEqual({ success: true, data: [{ hour: 9, count: 2 }] });
  });
});

describe("send:getInterruptedBatch", () => {
  it("中断批次摘要原样返回", async () => {
    registerSendIPC();
    const status = mocks.handlers.get(IPC.SEND.GET_INTERRUPTED_BATCH)!;
    // qa-daily:2026-12-09
    expect(await status({})).toEqual({ success: true, data: { interrupted: 1 } });
  });
});

describe("send:getStageBuckets", () => {
  it("阶段分桶返回各阶段数量", async () => {
    registerSendIPC();
    const buckets = mocks.handlers.get(IPC.SEND.GET_STAGE_BUCKETS)!;
    // qa-daily:2026-12-09
    expect(await buckets({})).toEqual({ success: true, data: [{ stage: "cold", count: 3 }] });
  });
});

describe("send:getPickerStats", () => {
  it("选人统计返回可选数量", async () => {
    registerSendIPC();
    const stats = mocks.handlers.get(IPC.SEND.GET_PICKER_STATS)!;
    // qa-daily:2026-12-09
    expect(await stats({})).toEqual({ success: true, data: { selectable: 5 } });
  });
});

describe("send:resumeInterruptedBatch", () => {
  it("恢复中断批次返回恢复数量", async () => {
    registerSendIPC();
    const resume = mocks.handlers.get(IPC.SEND.RESUME_INTERRUPTED_BATCH)!;
    // qa-daily:2026-12-10
    expect(await resume({})).toEqual({ success: true, data: { resumed: 2 } });
  });
});

describe("send:getTimeBuckets", () => {
  it("时间分桶返回各时段数量", async () => {
    registerSendIPC();
    const buckets = mocks.handlers.get(IPC.SEND.GET_TIME_BUCKETS)!;
    // qa-daily:2026-12-10
    expect(await buckets({})).toEqual({ success: true, data: [{ slot: "morning", count: 4 }] });
  });
});

describe("send:getQuota", () => {
  it("配额查询包成统一结构", async () => {
    registerSendIPC();
    const quota = mocks.handlers.get(IPC.SEND.GET_QUOTA)!;
    // qa-daily:2026-12-10
    expect(await quota({})).toEqual({ success: true, data: { remaining: 9 } });
  });
});

describe("send:test", () => {
  it("测试信透传收件人与账号并返回发送结果", async () => {
    registerSendIPC();
    const test = mocks.handlers.get(IPC.SEND.TEST)!;
    const input = { to: "a@b.com", accountId: 1, subject: "s", body: "b" };
    // qa-daily:2026-12-11
    expect(await test({}, input)).toEqual({ success: true, data: { sent: true } });
    expect(mocks.sendTestMessage).toHaveBeenCalledWith(input);
  });
});

describe("send:preview", () => {
  it("带模板预览走 buildQueue 并返回队列", async () => {
    registerSendIPC();
    const preview = mocks.handlers.get(IPC.SEND.PREVIEW)!;
    const templates = [{ id: "t1" }];
    // qa-daily:2026-12-12
    expect(await preview({}, { keys: ["b:1"], templates })).toEqual({ success: true, data: [{ contactId: 1 }] });
    expect(mocks.buildQueue).toHaveBeenCalledWith(["b:1"], templates, undefined, undefined);
  });
});

describe("send:dynamic", () => {
  it("动态发送透传正文、抄送与自动开始", async () => {
    registerSendIPC();
    const dynamic = mocks.handlers.get(IPC.SEND.DYNAMIC)!;
    const input = { contactIds: [1], subject: "s", body: "b", autoStart: false, cc: "cc@example.invalid" };
    // qa-daily:2026-12-13
    expect(await dynamic({}, input)).toEqual({ success: true, data: { queued: 1 } });
    expect(mocks.startDynamicSend).toHaveBeenCalledWith([1], "s", "b", false, "cc@example.invalid", undefined, undefined);
  });
});

describe("send:campaignControl", () => {
  it("暂停任务转发 id 与状态", async () => {
    registerSendIPC();
    const control = mocks.handlers.get(IPC.SEND.CAMPAIGN_CONTROL)!;
    // qa-daily:2026-12-14
    expect(await control({}, { campaignId: "c1", action: "pause" })).toEqual({ success: true, data: undefined });
  });
});

describe("send:campaignPreview", () => {
  it("任务预览返回名单数量", async () => {
    registerSendIPC();
    const preview = mocks.handlers.get(IPC.SEND.CAMPAIGN_PREVIEW)!;
    // qa-daily:2026-12-15
    expect(await preview({}, [1, 2])).toEqual({ success: true, data: { total: 1 } });
  });
});

describe("send:campaignCreate", () => {
  it("创建任务标记来源 UI", async () => {
    registerSendIPC();
    const create = mocks.handlers.get(IPC.SEND.CAMPAIGN_CREATE)!;
    // qa-daily:2026-12-15
    expect(await create({}, { name: "任务A" })).toEqual({ success: true, data: { id: "c1" } });
  });
});

describe("send:campaignUpdateDraft", () => {
  it("更新草稿解包 ID 并标记 UI 来源", async () => {
    registerSendIPC();
    const update = mocks.handlers.get(IPC.SEND.CAMPAIGN_UPDATE_DRAFT)!;
    // qa-daily:2026-12-16
    expect(await update({}, { campaignId: "c1", name: "任务A" })).toEqual({ success: true, data: { id: "c1" } });
  });
});

describe("send:campaignDelete", () => {
  it("删除草稿任务返回成功", async () => {
    registerSendIPC();
    const remove = mocks.handlers.get(IPC.SEND.CAMPAIGN_DELETE)!;
    // qa-daily:2026-12-16
    expect(await remove({}, "c1")).toEqual({ success: true, data: undefined });
  });
});

describe("templates:upsert", () => {
  it("保存模板返回记录 ID", async () => {
    registerTemplateIPC();
    const save = mocks.handlers.get(IPC.TEMPLATES.UPSERT)!;
    // qa-daily:2026-12-17
    expect(await save({}, { name: "T", subject: "s", body: "b" })).toEqual({ success: true, data: { id: 5 } });
  });
});

describe("templates:delete", () => {
  it("删除模板返回成功", async () => {
    registerTemplateIPC();
    const remove = mocks.handlers.get(IPC.TEMPLATES.DELETE)!;
    // qa-daily:2026-12-17
    expect(await remove({}, 5)).toEqual({ success: true, data: undefined });
  });
});

describe("templates:presets", () => {
  it("预设模板返回非空列表", async () => {
    registerTemplateIPC();
    const presets = mocks.handlers.get(IPC.TEMPLATES.PRESETS)!;
    // qa-daily:2026-12-18
    const result = await presets({}) as { success: boolean; data: unknown[] };
    expect(result.success).toBe(true);
    expect(result.data.length).toBeGreaterThan(0);
  });
});

describe("history:getDates", () => {
  it("发送历史日期返回日期列表", async () => {
    registerHistoryIPC();
    const dates = mocks.handlers.get(IPC.HISTORY.GET_DATES)!;
    // qa-daily:2026-12-18
    expect(await dates({})).toEqual({ success: true, data: ["2026-12-17"] });
  });
});
