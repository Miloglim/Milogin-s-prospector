import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  buildLeadPlan: vi.fn(() => ({ success: true as const, data: { buckets: [], total: 0 } })),
  resolveCenterSendContacts: vi.fn(() => ({ success: false as const, error: "中心联系人不可用" })),
  request: vi.fn(async () => ({ ok: false, error: { code: "UNAVAILABLE", message: "offline" } })),
}));

vi.mock("electron", () => ({ ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn((channel: string) => { mocks.handlers.delete(channel); }) } }));
vi.mock("../../src/main/services/lead-plan.service", () => ({ buildLeadPlan: mocks.buildLeadPlan }));
vi.mock("../../src/main/transport/online-crm.ipc", () => ({ getOnlineCrmAdapter: () => ({ request: mocks.request }) }));
vi.mock("../../src/main/services/center-send.service", () => ({ resolveCenterSendContacts: mocks.resolveCenterSendContacts }));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerLeadPlanIPC } from "../../src/main/transport/lead-plan.ipc";

describe("leadPlan:get", () => {
  it("读取计划忽略多余入参且失败时回退为空安排", async () => {
    registerLeadPlanIPC();
    const get = mocks.handlers.get(IPC.LEAD_PLAN.get)!;
    // qa-daily:2026-12-05
    const result = await get({}, { unexpected: true }, "garbage") as { success?: boolean; data?: unknown };
    expect(result.success).toBe(false);
    expect((result as { error?: string }).error).toBe("任务状态暂不可用，暂不生成线索编排");
    expect(mocks.buildLeadPlan).not.toHaveBeenCalled();
  });

  it("编排异常时返回可读失败而不是裸异常", async () => {
    registerLeadPlanIPC();
    const get = mocks.handlers.get(IPC.LEAD_PLAN.get)!;
    mocks.request.mockResolvedValueOnce({ ok: true, data: { customerIds: [], tasks: [] } } as never);
    mocks.buildLeadPlan.mockImplementationOnce(() => { throw new Error("boom"); });
    // qa-daily:2026-12-06
    expect(await get({})).toEqual({ success: false, error: "线索编排暂不可用" });
  });

  it("draft 空名单直接拒绝", async () => {
    registerLeadPlanIPC();
    const draft = mocks.handlers.get(IPC.LEAD_PLAN.draft)!;
    // qa-daily:2026-12-09
    expect(await draft({}, { refs: [] })).toEqual({ success: false, error: "请选择 1-50 位客户生成开发信" });
  });

  it("draft 下游联系人不可用时返回可读失败", async () => {
    registerLeadPlanIPC();
    const draft = mocks.handlers.get(IPC.LEAD_PLAN.draft)!;
    const refs = [{ contactId: 1, customerId: "11111111-1111-1111-1111-111111111111" }];
    // qa-daily:2026-12-10
    expect(await draft({}, { refs })).toEqual({ success: false, error: "中心联系人不可用" });
  });
});
