import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<[string, unknown]>,
  snapshot: vi.fn(() => ({ reminders: [], settings: { enabled: true }, due: false })),
  queue: vi.fn(async () => [{ reminderId: "queue:1" }]),
  run: vi.fn(async () => ({ reminders: [], ran: true })),
  dismiss: vi.fn(() => ({ reminders: [] })),
  completeQueueItem: vi.fn(async () => []),
  deleteQueueItem: vi.fn(async () => []),
  updateSettings: vi.fn(() => ({ reminders: [], settings: { enabled: true } })),
  claimNotifications: vi.fn(() => []),
  notifications: [] as Array<{ title: string; body: string; click?: () => void; shown: boolean }>,
  loading: false,
  webOnce: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), webContents: { send: (channel: string, data: unknown) => mocks.sent.push([channel, data]), isLoading: () => mocks.loading, once: mocks.webOnce } }],
    getFocusedWindow: () => null,
  },
  Notification: class {
    static isSupported() { return true; }
    private readonly record: { title: string; body: string; click?: () => void; shown: boolean };
    constructor(options: { title: string; body: string }) {
      this.record = { ...options, shown: false };
      mocks.notifications.push(this.record);
    }
    once(event: string, handler: () => void) { if (event === 'click') this.record.click = handler; }
    show() { this.record.shown = true; }
  },
}));
vi.mock("../../src/main/core/assistant-storage", () => ({ claimAssistantReminderNotifications: mocks.claimNotifications }));
vi.mock("../../src/main/services/assistant-check.service", () => ({
  createAssistantService: () => ({
    snapshot: mocks.snapshot, queue: mocks.queue, run: mocks.run, dismiss: mocks.dismiss,
    completeQueueItem: mocks.completeQueueItem, deleteQueueItem: mocks.deleteQueueItem, updateSettings: mocks.updateSettings,
  }),
}));
vi.mock("../../src/main/services/assistant-bus", () => ({ initAssistantBus: vi.fn(), wakeAssistant: vi.fn() }));
vi.mock("../../src/main/transport/online-crm.ipc", () => ({ onOnlineResponse: vi.fn(() => () => undefined) }));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerAssistantIPC } from "../../src/main/transport/assistant.ipc";
import { EVENTS } from "../../src/main/events";

const handler = (channel: string) => mocks.handlers.get(channel)!;

describe("assistant IPC 边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.sent.length = 0;
    mocks.notifications.length = 0;
    mocks.loading = false;
    mocks.webOnce.mockReset();
    mocks.claimNotifications.mockReturnValue([]);
    registerAssistantIPC();
  });

  it("snapshot 成功时包成统一结构并返回提醒", async () => {
    const result = await handler(IPC.ASSISTANT.SNAPSHOT)({});
    expect(result).toEqual({ success: true, data: { reminders: [], settings: { enabled: true }, due: false } });
  });

  it("snapshot 读取异常时返回可读失败", async () => {
    mocks.snapshot.mockImplementationOnce(() => { throw new Error("db down"); });
    expect(await handler(IPC.ASSISTANT.SNAPSHOT)({})).toEqual({ success: false, error: "提醒暂不可用" });
  });

  it("queue 成功时返回队列", async () => {
    expect(await handler(IPC.ASSISTANT.QUEUE)({})).toEqual({ success: true, data: [{ reminderId: "queue:1" }] });
  });

  it("queue 失败时返回可读失败而不是裸异常", async () => {
    mocks.queue.mockRejectedValueOnce(new Error("boom"));
    expect(await handler(IPC.ASSISTANT.QUEUE)({})).toEqual({ success: false, error: "任务队列暂不可用" });
  });

  it("run 默认按非强制巡检调用", async () => {
    await handler(IPC.ASSISTANT.RUN)({}, undefined);
    expect(mocks.run).toHaveBeenCalledWith(false);
  });

  it("run 只在 force===true 时强制", async () => {
    await handler(IPC.ASSISTANT.RUN)({}, true);
    expect(mocks.run).toHaveBeenCalledWith(true);
    await handler(IPC.ASSISTANT.RUN)({}, "true");
    expect(mocks.run).toHaveBeenLastCalledWith(false);
  });

  it("run 成功后广播最新快照", async () => {
    await handler(IPC.ASSISTANT.RUN)({}, true);
    expect(mocks.sent).toEqual([[EVENTS.ASSISTANT_UPDATED, { reminders: [], ran: true }]]);
  });

  it("new business reminders produce one system notification and open its target", async () => {
    const reminder = {
      reminderId: "r1", kind: "mail", title: "客户在等回复：Buyer", detail: "回复客户报价",
      target: "inbox:9", priority: 1, source: "rule", createdAt: "2026-12-14T01:00:00.000Z",
    };
    const snapshot = { reminders: [reminder], settings: { enabled: true, systemNotifications: true }, due: true, ran: true };
    mocks.run.mockResolvedValueOnce(snapshot);
    mocks.claimNotifications.mockReturnValueOnce([reminder]);
    await handler(IPC.ASSISTANT.RUN)({}, true);
    expect(mocks.notifications).toHaveLength(1);
    expect(mocks.notifications[0]).toMatchObject({ title: "客户在等回复：Buyer", body: "回复客户报价", shown: true });
    mocks.notifications[0]!.click?.();
    expect(mocks.sent).toContainEqual([EVENTS.ASSISTANT_OPEN_TARGET, "inbox:9"]);
  });

  it("waits for a loading window before sending the notification target", async () => {
    const reminder = {
      reminderId: "r2", kind: "quote", title: "询价待补充：Buyer", detail: "等待补充运输需求",
      target: "inbox:10", priority: 1, source: "rule", createdAt: "2026-12-17T01:00:00.000Z",
    };
    mocks.loading = true;
    mocks.run.mockResolvedValueOnce({ reminders: [reminder], settings: { enabled: true, systemNotifications: true }, due: true, ran: true });
    mocks.claimNotifications.mockReturnValueOnce([reminder]);
    await handler(IPC.ASSISTANT.RUN)({}, true);
    mocks.notifications[0]!.click?.();

    expect(mocks.webOnce).toHaveBeenCalledWith("did-finish-load", expect.any(Function));
    expect(mocks.sent).not.toContainEqual([EVENTS.ASSISTANT_OPEN_TARGET, "inbox:10"]);
  });

  it("run 失败时不广播", async () => {
    mocks.run.mockRejectedValueOnce(new Error("down"));
    expect(await handler(IPC.ASSISTANT.RUN)({})).toEqual({ success: false, error: "巡检暂不可用" });
    expect(mocks.sent).toEqual([]);
  });

  it("dismiss 转发字符串提醒 ID", async () => {
    await handler(IPC.ASSISTANT.DISMISS)({}, "reminder-1");
    expect(mocks.dismiss).toHaveBeenCalledWith("reminder-1");
  });

  it("dismiss 收到非字符串时用空 ID 兜底", async () => {
    await handler(IPC.ASSISTANT.DISMISS)({}, 42);
    expect(mocks.dismiss).toHaveBeenCalledWith("");
  });

  it("dismiss 失败时返回可读失败", async () => {
    mocks.dismiss.mockImplementationOnce(() => { throw new Error("bad"); });
    expect(await handler(IPC.ASSISTANT.DISMISS)({}, "r1")).toEqual({ success: false, error: "提醒暂不可用" });
  });

  it("delete 收到数组时按空对象处理", async () => {
    await handler(IPC.ASSISTANT.DELETE)({}, [1, 2]);
    expect(mocks.deleteQueueItem).toHaveBeenCalledWith({});
  });

  it("complete 原样转发跟进 ID", async () => {
    const input = { followupId: "followup-9" };
    expect(await handler(IPC.ASSISTANT.COMPLETE)({}, input)).toEqual({ success: true, data: [] });
    expect(mocks.completeQueueItem).toHaveBeenCalledWith(input);
  });

  it("complete 失败时返回可读失败", async () => {
    mocks.completeQueueItem.mockRejectedValueOnce(new Error("db"));
    expect(await handler(IPC.ASSISTANT.COMPLETE)({}, { followupId: "followup-9" })).toEqual({ success: false, error: "完成失败，请稍后重试" });
  });

  it("delete 原样转发对象参数", async () => {
    const input = { messageId: 9, signature: "sig" };
    await handler(IPC.ASSISTANT.DELETE)({}, input);
    expect(mocks.deleteQueueItem).toHaveBeenCalledWith(input);
  });

  it("delete 失败时返回可读失败", async () => {
    mocks.deleteQueueItem.mockRejectedValueOnce(new Error("db"));
    expect(await handler(IPC.ASSISTANT.DELETE)({}, { messageId: 1 })).toEqual({ success: false, error: "删除失败，请稍后重试" });
  });

  it("settings 收到非对象时按空补丁处理", async () => {
    await handler(IPC.ASSISTANT.SETTINGS_UPDATE)({}, "enabled");
    expect(mocks.updateSettings).toHaveBeenCalledWith({});
  });

  it("settings 原样转发补丁", async () => {
    const patch = { enabled: false, intervalMinutes: 30 };
    await handler(IPC.ASSISTANT.SETTINGS_UPDATE)({}, patch);
    expect(mocks.updateSettings).toHaveBeenCalledWith(patch);
  });

  it("settings 保存失败时返回可读失败且不广播", async () => {
    mocks.updateSettings.mockImplementationOnce(() => { throw new Error("write"); });
    expect(await handler(IPC.ASSISTANT.SETTINGS_UPDATE)({}, { enabled: true })).toEqual({ success: false, error: "巡检设置保存失败" });
    expect(mocks.sent).toEqual([]);
  });

  it("settings 成功时广播最新快照", async () => {
    await handler(IPC.ASSISTANT.SETTINGS_UPDATE)({}, { enabled: false });
    expect(mocks.sent).toHaveLength(1);
  });
});
