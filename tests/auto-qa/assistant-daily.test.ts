import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  run: vi.fn(async () => ({ reminders: [{ reminderId: "r1" }], ran: true })),
  dismiss: vi.fn(() => ({ reminders: [] })),
  updateSettings: vi.fn((patch: unknown) => ({ reminders: [], settings: patch })),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../src/main/services/assistant-check.service", () => ({
  createAssistantService: () => ({
    snapshot: vi.fn(() => ({ reminders: [] })), queue: vi.fn(async () => []), run: mocks.run,
    dismiss: mocks.dismiss, completeQueueItem: vi.fn(async () => []), deleteQueueItem: vi.fn(async () => []), updateSettings: mocks.updateSettings,
  }),
}));
vi.mock("../../src/main/services/assistant-bus", () => ({ initAssistantBus: vi.fn(), wakeAssistant: vi.fn() }));
vi.mock("../../src/main/transport/online-crm.ipc", () => ({ onOnlineResponse: vi.fn(() => () => undefined) }));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerAssistantIPC } from "../../src/main/transport/assistant.ipc";

describe("assistant:run", () => {
  it("强制巡检返回最新提醒并包成统一结构", async () => {
    registerAssistantIPC();
    const run = mocks.handlers.get(IPC.ASSISTANT.RUN)!;
    // qa-daily:2026-12-05
    expect(await run({}, true)).toEqual({ success: true, data: { reminders: [{ reminderId: "r1" }], ran: true } });
    expect(mocks.run).toHaveBeenCalledWith(true);
  });
});

describe("assistant:dismiss", () => {
  it("关闭提醒后返回最新快照", async () => {
    registerAssistantIPC();
    const dismiss = mocks.handlers.get(IPC.ASSISTANT.DISMISS)!;
    // qa-daily:2026-12-06
    expect(await dismiss({}, "r1")).toEqual({ success: true, data: { reminders: [] } });
    expect(mocks.dismiss).toHaveBeenCalledWith("r1");
  });
});

describe("assistant:settingsUpdate", () => {
  it("保存巡检设置返回新快照", async () => {
    registerAssistantIPC();
    const update = mocks.handlers.get(IPC.ASSISTANT.SETTINGS_UPDATE)!;
    // qa-daily:2026-12-07
    const result = await update({}, { enabled: false }) as { success?: boolean; data?: { settings?: unknown } };
    expect(result.success).toBe(true);
    expect(result.data?.settings).toEqual({ enabled: false });
    expect(mocks.updateSettings).toHaveBeenCalledWith({ enabled: false });
  });
});

describe("assistant:queue", () => {
  it("工作队列返回提醒列表", async () => {
    registerAssistantIPC();
    const queue = mocks.handlers.get(IPC.ASSISTANT.QUEUE)!;
    // qa-daily:2026-12-13
    expect(await queue({})).toEqual({ success: true, data: [] });
  });
});
