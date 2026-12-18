import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOnlineCrmService, type OnlineCrmPort } from "../../src/main/services/online-crm.service";

const mocks = vi.hoisted(() => ({
  request: vi.fn(async () => ({ ok: true as const, data: {} })),
  requestLive: vi.fn(async () => ({ ok: true as const, data: {} })),
}));

const port = {
  request: mocks.request,
  requestLive: mocks.requestLive,
  login: vi.fn(),
  logout: vi.fn(),
  preview: vi.fn(),
} as unknown as OnlineCrmPort;

const service = createOnlineCrmService(port);

type Result = { ok: boolean; error?: { code?: string; message?: string } };
type InvalidCase = [string, () => Promise<unknown>];

const cases: InvalidCase[] = [
  ["团队监控缺查询", () => service.teamMonitoring(undefined as never)],
  ["团队监控 limit 为 0", () => service.teamMonitoring({ limit: 0, offset: 0, unitLimit: 10, unitOffset: 0 } as never)],
  ["团队监控 unitLimit 为 0", () => service.teamMonitoring({ limit: 10, offset: 0, unitLimit: 0, unitOffset: 0 } as never)],
  ["团队监控 teamId 非 UUID", () => service.teamMonitoring({ limit: 10, offset: 0, unitLimit: 10, unitOffset: 0, teamId: "not-a-uuid" } as never)],
  ["成员监控 userId 非 UUID", () => service.teamMonitoringMember("not-a-uuid" as never, 10, 0)],
  ["成员监控 limit 为 0", () => service.teamMonitoringMember("11111111-1111-1111-1111-111111111111", 0, 0)],
  ["联系人监控 contactId 为 0", () => service.teamMonitoringContact(0, "11111111-1111-1111-1111-111111111111", 10, 0)],
  ["联系人监控 customerId 非 UUID", () => service.teamMonitoringContact(1, "bad" as never, 10, 0)],
  ["联系人监控 offset 为负", () => service.teamMonitoringContact(1, "11111111-1111-1111-1111-111111111111", 10, -1)],
  ["邮件监控 eventId 非 UUID", () => service.teamMonitoringMail("bad" as never, 1, "11111111-1111-1111-1111-111111111111")],
  ["邮件监控 contactId 为 0", () => service.teamMonitoringMail("11111111-1111-1111-1111-111111111111", 0, "11111111-1111-1111-1111-111111111111")],
  ["邮件监控 customerId 非 UUID", () => service.teamMonitoringMail("11111111-1111-1111-1111-111111111111", 1, "bad" as never)],
  ["销售绩效缺查询", () => service.salesPerformance(undefined as never)],
  ["销售绩效起止时间相同", () => service.salesPerformance({ from: "2026-12-01", to: "2026-12-01", groupBy: "day", limit: 10, offset: 0 } as never)],
  ["销售绩效 groupBy 为空", () => service.salesPerformance({ from: "2026-12-01", to: "2026-12-02", groupBy: "", limit: 10, offset: 0 } as never)],
  ["销售绩效 limit 为 0", () => service.salesPerformance({ from: "2026-12-01", to: "2026-12-02", groupBy: "day", limit: 0, offset: 0 } as never)],
  ["销售绩效 teamId 非 UUID", () => service.salesPerformance({ from: "2026-12-01", to: "2026-12-02", groupBy: "day", limit: 10, offset: 0, teamId: "bad" } as never)],
  ["客户分级缺查询", () => service.salesPerformanceGrades(undefined as never)],
  ["客户分级 customerId 非 UUID", () => service.salesPerformanceGrades({ from: "2026-12-01", to: "2026-12-02", groupBy: "day", limit: 10, offset: 0, customerId: "bad" } as never)],
  ["客户分级 limit 为 0", () => service.salesPerformanceGrades({ from: "2026-12-01", to: "2026-12-02", groupBy: "day", limit: 0, offset: 0 } as never)],
  ["等级覆盖版本为负", () => service.setSalesPerformanceGrade({ customerId: "11111111-1111-1111-1111-111111111111", expectedVersion: -1, grade: "A", reason: "调整", idempotencyKey: "k1" } as never)],
  ["等级覆盖等级为空", () => service.setSalesPerformanceGrade({ customerId: "11111111-1111-1111-1111-111111111111", expectedVersion: 1, grade: "", reason: "调整", idempotencyKey: "k1" } as never)],
  ["等级覆盖原因为空白", () => service.setSalesPerformanceGrade({ customerId: "11111111-1111-1111-1111-111111111111", expectedVersion: 1, grade: "A", reason: "   ", idempotencyKey: "k1" } as never)],
  ["等级清除版本为 0", () => service.clearSalesPerformanceGrade({ customerId: "11111111-1111-1111-1111-111111111111", expectedVersion: 0, reason: "恢复", idempotencyKey: "k2" } as never)],
  ["销售 Case 列表 limit 为 0", () => service.salesCaseList({ limit: 0, offset: 0 })],
  ["销售 Case 详情为空 ID", () => service.salesCaseDetail("")],
  ["销售 Case 总览为空白 ID", () => service.salesCaseOverview("   ")],
  ["销售 Case 绑定 contactId 为 0", () => service.ensureSalesCase({ contactId: 0, customerId: "c1" })],
  ["销售 Case 绑定 customerId 为空白", () => service.ensureSalesCase({ contactId: 1, customerId: "  " })],
  ["销售 Case 推进缺 ID", () => service.transitionSalesCase("", { stage: "won" })],
  ["销售 Case 建议列表缺 ID", () => service.salesCaseProposalList("")],
  ["报价 Case 列表 limit 为 0", () => service.quoteCaseList({ limit: 0, offset: 0 })],
  ["报价 Case 详情缺 ID", () => service.quoteCaseDetail("")],
  ["报价 Case 写入缺字段", () => service.quoteCaseUpsert({} as never)],
  ["报价 Case 选择缺 ID", () => service.quoteCaseSelect("", {} as never)],
  ["报价 Case 重查缺 ID", () => service.quoteCaseRequery("", {})],
  ["报价审核 reviewerUserId 非字符串", () => service.quoteCaseReview("11111111-1111-1111-1111-111111111111", { reviewerUserId: 42 } as never)],
  ["报价审核列表 limit 超上限", () => service.quoteReviewList({ limit: 101, offset: 0 } as never)],
  ["报价审核动作非法", () => service.quoteReviewDecide("11111111-1111-1111-1111-111111111111", { action: "maybe" } as never)],
  ["联系人共享动作非法", () => service.decideContactShare({ action: "maybe" } as never)],
];

describe("online 参数与越权边界", () => {
  beforeEach(() => {
    mocks.request.mockClear();
    mocks.requestLive.mockClear();
  });

  it.each(cases)("%s 直接拒绝且不发中心请求", async (_name, run) => {
    const result = (await run()) as Result;
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_INPUT");
    expect(result.error?.message).toBeTruthy();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.requestLive).not.toHaveBeenCalled();
  });
});
