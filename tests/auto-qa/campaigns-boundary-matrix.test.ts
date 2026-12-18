import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  startSend: vi.fn(() => ({ success: true, data: { queued: 2 } })),
  startDynamicSend: vi.fn(() => ({ success: true, data: { queued: 1 } })),
  pauseSend: vi.fn(() => ({ success: true, data: undefined })),
  resumeSend: vi.fn(() => ({ success: true, data: undefined })),
  cancelSend: vi.fn(() => ({ success: true, data: undefined })),
  getSendStatus: vi.fn(() => ({ success: true, data: { isPaused: false } })),
  getQueueItems: vi.fn(() => ({ success: true, data: [] })),
  resumeQueue: vi.fn(() => ({ success: true, data: { resumed: 1 } })),
  getInterruptedBatchStatus: vi.fn(() => ({ success: true, data: null })),
  resumeInterruptedBatch: vi.fn(() => ({ success: true, data: { resumed: 1 } })),
  getTimeBuckets: vi.fn(() => ({ success: true, data: [] })),
  getStageBuckets: vi.fn(() => ({ success: true, data: [] })),
  getSendTimeBuckets: vi.fn(() => ({ success: true, data: [] })),
  getPickerStats: vi.fn(() => ({ success: true, data: {} })),
  getQuotaStatus: vi.fn(() => ({ remaining: 7 })),
  previewSentence: vi.fn(() => ({ success: true, data: { subject: "s" } })),
  buildQueue: vi.fn(() => ({ success: true, data: [] })),
  buildAdaptiveQueue: vi.fn(() => ({ success: true, data: [] })),
  previewTemplate: vi.fn(() => ({ success: true, data: { subject: "s", body: "b" } })),
  isValidEmail: vi.fn((value: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)),
  getCampaignDetail: vi.fn(() => ({ success: true, data: { id: "c1" } })),
  setCampaignStatus: vi.fn(() => ({ success: true, data: undefined })),
  restartCampaign: vi.fn(() => ({ success: true, data: undefined })),
  scanDueCampaigns: vi.fn(),
  createCampaign: vi.fn(() => ({ success: true, data: { id: "c1" } })),
  updateCampaignDraft: vi.fn(() => ({ success: true, data: { id: "c1" } })),
  deleteCampaign: vi.fn(() => ({ success: true, data: undefined })),
  previewCampaign: vi.fn(() => ({ success: true, data: { total: 2 } })),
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
  startSend: mocks.startSend, startDynamicSend: mocks.startDynamicSend,
  pauseSend: mocks.pauseSend, resumeSend: mocks.resumeSend, cancelSend: mocks.cancelSend,
  getSendStatus: mocks.getSendStatus, getQueueItems: mocks.getQueueItems, resumeQueue: mocks.resumeQueue,
  getInterruptedBatchStatus: mocks.getInterruptedBatchStatus, resumeInterruptedBatch: mocks.resumeInterruptedBatch,
  getTimeBuckets: mocks.getTimeBuckets, getStageBuckets: mocks.getStageBuckets, getSendTimeBuckets: mocks.getSendTimeBuckets,
  getPickerStats: mocks.getPickerStats, getQuotaStatus: mocks.getQuotaStatus,
  previewSentence: mocks.previewSentence, buildQueue: mocks.buildQueue, buildAdaptiveQueue: mocks.buildAdaptiveQueue,
  previewTemplate: mocks.previewTemplate, isValidEmail: mocks.isValidEmail,
}));
vi.mock("../../src/main/services/campaign.service", () => ({
  getCampaignOverview: vi.fn(() => ({ total: 0 })),
  getCampaignDetail: mocks.getCampaignDetail,
  setCampaignStatus: mocks.setCampaignStatus,
  restartCampaign: mocks.restartCampaign,
  scanDueCampaigns: mocks.scanDueCampaigns,
  createCampaign: mocks.createCampaign,
  updateCampaignDraft: mocks.updateCampaignDraft,
  deleteCampaign: mocks.deleteCampaign,
  previewCampaign: mocks.previewCampaign,
}));

import { registerSendIPC } from "../../src/main/transport/send.ipc";

const handler = (channel: string) => mocks.handlers.get(channel)!;

const writes = () => [
  mocks.startSend, mocks.startDynamicSend, mocks.createCampaign, mocks.updateCampaignDraft, mocks.deleteCampaign,
  mocks.setCampaignStatus, mocks.restartCampaign, mocks.previewCampaign, mocks.previewTemplate,
  mocks.buildQueue, mocks.buildAdaptiveQueue,
];

type BadCase = [string, string, string, unknown];
const badCases: BadCase[] = [
  ["start", "缺发送参数", "发送对象", undefined],
  ["start", "目标为空", "发送对象", { keys: [] }],
  ["start", "keys 非数组", "发送对象", { keys: "bucket:1" }],
  ["preview", "预览缺参数", "模板不完整", undefined],
  ["preview", "预览空目标", "发送对象", { keys: [] }],
  ["preview", "单模板缺正文", "模板不完整", { subject: "hi" }],
  ["dynamic", "动态发送缺联系人", "联系人", {}],
  ["dynamic", "动态发送缺主题", "主题必填", { contactIds: [1] }],
  ["dynamic", "动态发送缺正文", "正文必填", { contactIds: [1], subject: "s" }],
  ["dynamic", "抄送格式错误", "抄送邮箱格式错误", { contactIds: [1], subject: "s", body: "b", cc: "bad@@x" }],
  ["campaignControl", "动作非法", "action", { action: "explode" }],
  ["campaignControl", "暂停缺任务 id", "任务 id", { action: "pause" }],
  ["campaignControl", "恢复空白任务 id", "任务 id", { action: "resume", campaignId: "  " }],
  ["campaignDetail", "详情缺任务 id", "任务 id", ""],
  ["campaignDelete", "删除空白任务 id", "任务 id", " "],
  ["campaignUpdateDraft", "草稿缺任务 id", "任务 id", { campaignId: " " }],
  ["campaignPreview", "预览名单非数组", "名单", { contactIds: "1,2" }],
  ["campaignCreate", "创建缺参数", "任务参数", undefined],
  ["test", "测试信缺收件人", "收件人", { to: "", accountId: 1 }],
  ["test", "测试信缺账号", "发件账号", { to: "a@b.com" }],
];

const channelOf: Record<string, string> = {
  start: IPC.SEND.START, preview: IPC.SEND.PREVIEW, dynamic: IPC.SEND.DYNAMIC,
  campaignControl: IPC.SEND.CAMPAIGN_CONTROL, campaignDetail: IPC.SEND.CAMPAIGN_DETAIL,
  campaignDelete: IPC.SEND.CAMPAIGN_DELETE, campaignUpdateDraft: IPC.SEND.CAMPAIGN_UPDATE_DRAFT,
  campaignPreview: IPC.SEND.CAMPAIGN_PREVIEW, campaignCreate: IPC.SEND.CAMPAIGN_CREATE, test: IPC.SEND.TEST,
};

describe("campaigns 参数边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerSendIPC();
  });

  it.each(badCases)("%s %s 返回失败且不写队列", async (key, _name, fragment, payload) => {
    const result = await handler(channelOf[key])({}, payload) as { success?: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain(fragment);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });
});

describe("campaigns 路由转发", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerSendIPC();
  });

  it("start 只带 keys 时按默认自动开始转发", async () => {
    expect(await handler(IPC.SEND.START)({}, { keys: ["b:1"] })).toEqual({ success: true, data: { queued: 2 } });
    expect(mocks.startSend).toHaveBeenCalledWith(["b:1"], undefined, true, undefined, undefined);
  });

  it("start 只带联系人和 autoStart=false 时保留两份参数", async () => {
    await handler(IPC.SEND.START)({}, { keys: [], contactIds: [3, 4], autoStart: false });
    expect(mocks.startSend).toHaveBeenCalledWith([], undefined, false, [3, 4], undefined);
  });

  it("pause 原样返回服务结果", async () => {
    expect(await handler(IPC.SEND.PAUSE)({})).toEqual({ success: true, data: undefined });
  });

  it("cancel 原样返回服务结果", async () => {
    expect(await handler(IPC.SEND.CANCEL)({})).toEqual({ success: true, data: undefined });
  });

  it("quota 查询包成统一返回结构", async () => {
    expect(await handler(IPC.SEND.GET_QUOTA)({})).toEqual({ success: true, data: { remaining: 7 } });
  });

  it("任务详情去掉 id 两端空白再查", async () => {
    await handler(IPC.SEND.CAMPAIGN_DETAIL)({}, "  c1  ");
    expect(mocks.getCampaignDetail).toHaveBeenCalledWith("c1");
  });

  it("删除任务去掉 id 两端空白", async () => {
    await handler(IPC.SEND.CAMPAIGN_DELETE)({}, " c1 ");
    expect(mocks.deleteCampaign).toHaveBeenCalledWith("c1");
  });

  it("暂停动作大小写和空白都被归一", async () => {
    await handler(IPC.SEND.CAMPAIGN_CONTROL)({}, { campaignId: " c1 ", action: " PAUSE " });
    expect(mocks.setCampaignStatus).toHaveBeenCalledWith("c1", "paused");
    expect(mocks.scanDueCampaigns).not.toHaveBeenCalled();
  });

  it("恢复后立即扫一轮到期触点", async () => {
    await handler(IPC.SEND.CAMPAIGN_CONTROL)({}, { campaignId: "c1", action: "resume" });
    expect(mocks.setCampaignStatus).toHaveBeenCalledWith("c1", "running");
    expect(mocks.scanDueCampaigns).toHaveBeenCalledTimes(1);
  });

  it("终止动作只改状态不扫触点", async () => {
    await handler(IPC.SEND.CAMPAIGN_CONTROL)({}, { campaignId: "c1", action: "stop" });
    expect(mocks.setCampaignStatus).toHaveBeenCalledWith("c1", "stopped");
    expect(mocks.scanDueCampaigns).not.toHaveBeenCalled();
  });

  it("重启走专用服务并在成功后扫触点", async () => {
    await handler(IPC.SEND.CAMPAIGN_CONTROL)({}, { campaignId: "c1", action: "restart" });
    expect(mocks.restartCampaign).toHaveBeenCalledWith("c1");
    expect(mocks.scanDueCampaigns).toHaveBeenCalledTimes(1);
  });

  it("草稿更新解包 id 并标记来源 ui", async () => {
    await handler(IPC.SEND.CAMPAIGN_UPDATE_DRAFT)({}, { campaignId: " c1 ", name: "任务A", contactIds: [1] });
    expect(mocks.updateCampaignDraft).toHaveBeenCalledWith("c1", { name: "任务A", contactIds: [1], createdBy: "ui" });
  });

  it("名单预览支持纯数组入参", async () => {
    await handler(IPC.SEND.CAMPAIGN_PREVIEW)({}, [1, 2]);
    expect(mocks.previewCampaign).toHaveBeenCalledWith([1, 2], undefined);
  });

  it("名单预览支持中心联系人引用", async () => {
    const refs = [{ contactId: 5, customerId: "11111111-1111-1111-1111-111111111111" }];
    await handler(IPC.SEND.CAMPAIGN_PREVIEW)({}, { contactIds: [5], centerContactRefs: refs });
    expect(mocks.previewCampaign).toHaveBeenCalledWith([5], refs);
  });

  it("创建草稿(startNow=false)不触发扫描", async () => {
    await handler(IPC.SEND.CAMPAIGN_CREATE)({}, { name: "任务A", startNow: false });
    expect(mocks.createCampaign).toHaveBeenCalledWith({ name: "任务A", startNow: false, createdBy: "ui" });
    expect(mocks.scanDueCampaigns).not.toHaveBeenCalled();
  });

  it("创建即运行时立即扫触点", async () => {
    await handler(IPC.SEND.CAMPAIGN_CREATE)({}, { name: "任务A" });
    expect(mocks.scanDueCampaigns).toHaveBeenCalledTimes(1);
  });

  it("动态发送透传抄送和中心引用", async () => {
    const refs = [{ contactId: 6, customerId: "11111111-1111-1111-1111-111111111111" }];
    await handler(IPC.SEND.DYNAMIC)({}, { contactIds: [6], subject: "s", body: "b", cc: "cc@example.com", centerContactRefs: refs });
    expect(mocks.startDynamicSend).toHaveBeenCalledWith([6], "s", "b", true, "cc@example.com", undefined, refs);
  });

  it("句库预览走 previewSentence", async () => {
    await handler(IPC.SEND.PREVIEW)({}, { lang: "en", clientType: "forwarder", stage: "first" });
    expect(mocks.previewSentence).toHaveBeenCalledWith("en", "forwarder", "first");
  });

  it("有模板时走 buildQueue", async () => {
    const templates = [{ id: "t1" }];
    await handler(IPC.SEND.PREVIEW)({}, { keys: ["b:1"], templates });
    expect(mocks.buildQueue).toHaveBeenCalledWith(["b:1"], templates, undefined, undefined);
  });

  it("单模板预览走 previewTemplate", async () => {
    await handler(IPC.SEND.PREVIEW)({}, { subject: "s", body: "b" });
    expect(mocks.previewTemplate).toHaveBeenCalledWith({ subject: "s", body: "b" });
  });
});
