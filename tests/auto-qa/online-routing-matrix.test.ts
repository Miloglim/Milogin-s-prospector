import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOnlineCrmService, type OnlineCrmPort } from "../../src/main/services/online-crm.service";
import { TEAM_ROUTES } from "../../server/core/teams";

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

describe("online 合法请求路由", () => {
  beforeEach(() => {
    mocks.request.mockClear();
    mocks.requestLive.mockClear();
  });

  it("bootstrap 走 GET /api/crm/bootstrap", async () => {
    await service.bootstrap();
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/bootstrap");
  });

  it("批量导入要求中心回执", async () => {
    const input = { rows: [] } as never;
    await service.importRows(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/imports", input, true);
  });

  it("发布导入批次编码 ID 并透传正文", async () => {
    const input = { publish: true } as never;
    await service.publish("imp 1", input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/imports/imp%201/publish", input);
  });

  it("线索列表把筛选条件拼进查询串", async () => {
    await service.list({ view: "all", search: "acme", limit: 20, offset: 0 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/leads?view=all&search=acme&limit=20&offset=0");
  });

  it("线索详情编码 ID", async () => {
    await service.detail("c 1");
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/leads/c%201");
  });

  it("新建客户 POST 到线索集合", async () => {
    const input = { companyName: "ACME" } as never;
    await service.createCustomer(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/leads", input);
  });

  it("更新客户编码 ID 并透传正文", async () => {
    const input = { customerId: "c 1", note: "改" } as never;
    await service.updateCustomer(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/leads/c%201/update", input);
  });

  it("商机列表把客户和分页拼进查询串", async () => {
    await service.opportunities({ customerId: "c1", limit: 10, offset: 0 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/opportunities?customerId=c1&limit=10&offset=0");
  });

  it("新建商机 POST 到商机集合", async () => {
    const input = { customerId: "c1", title: "首单" } as never;
    await service.createOpportunity(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/opportunities", input);
  });

  it("商机详情编码 ID", async () => {
    await service.opportunityDetail("o 1");
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/opportunities/o%201");
  });

  it("商机推进走阶段动作路径", async () => {
    const input = { opportunityId: "o1", stage: "won" } as never;
    await service.opportunityStage(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", expect.stringContaining("/api/crm/opportunities/o1/"), input);
  });

  it("客户状态走实时端口", async () => {
    await service.customerStatus("c1");
    expect(mocks.requestLive).toHaveBeenLastCalledWith("GET", expect.stringContaining("/customer-status/c1"));
  });

  it("客户状态纠错走实时端口", async () => {
    const input = { customerId: "c1", status: "won" } as never;
    await service.customerStatusCorrect(input);
    expect(mocks.requestLive).toHaveBeenLastCalledWith("POST", expect.stringContaining("/correct"), input);
  });

  it("客户状态恢复走实时端口", async () => {
    const input = { customerId: "c1" } as never;
    await service.customerStatusResume(input);
    expect(mocks.requestLive).toHaveBeenLastCalledWith("POST", expect.stringContaining("/resume-ai"), input);
  });

  it("团队上下文 GET 固定路由", async () => {
    await service.teamContext();
    expect(mocks.request).toHaveBeenLastCalledWith("GET", TEAM_ROUTES.context);
  });

  it("团队详情编码团队 ID", async () => {
    await service.teamDetail("t 1");
    expect(mocks.request).toHaveBeenLastCalledWith("GET", `${TEAM_ROUTES.teams}/t%201`);
  });

  it("团队候选人查询带角色和单位类型", async () => {
    await service.teamCandidates({ search: "张", limit: 10, offset: 0 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith(
      "GET",
      `${TEAM_ROUTES.candidates}?search=%E5%BC%A0&limit=10&offset=0&role=member&unitType=sales_team`,
    );
  });

  it("创建团队 POST 到团队集合", async () => {
    const input = { name: "华东组" } as never;
    await service.teamCreate(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.teams, input);
  });

  it("邀请成员走团队邀请路径", async () => {
    const input = { userIds: ["u1"] } as never;
    await service.teamInvite("t1", input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", `${TEAM_ROUTES.teams}/t1/invitations`, input);
  });

  it("团队消息查询带成员与分页", async () => {
    await service.teamMessages({ memberUserId: "u1", limit: 20 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", `${TEAM_ROUTES.messages}?memberUserId=u1&limit=20`);
  });

  it("发送团队消息要求中心回执", async () => {
    const input = { teamId: "t1", memberUserId: "u1", body: "hi" } as never;
    await service.teamSendMessage(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.messages, input, true);
  });

  it("会话列表带分页", async () => {
    await service.teamConversations({ limit: 20 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", `${TEAM_ROUTES.conversations}?limit=20`);
  });

  it("团队目录带分页", async () => {
    await service.teamDirectory({ limit: 20 } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", `${TEAM_ROUTES.directory}?limit=20`);
  });

  it("在线状态 POST 到状态路由", async () => {
    const input = { status: "online" } as never;
    await service.teamPresence(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.presence, input);
  });

  it("归档会话要求中心回执", async () => {
    const input = { conversationId: "c1" } as never;
    await service.teamArchive(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.archive, input, true);
  });

  it("消息已读 POST 到已读路由", async () => {
    const input = { memberUserId: "u1", messageIds: [1] } as never;
    await service.teamMessageRead(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.messagesRead, input);
  });

  it("消息未读 POST 到未读路由", async () => {
    const input = { memberUserId: "u1", messageIds: [1] } as never;
    await service.teamMessageUnread(input);
    expect(mocks.request).toHaveBeenLastCalledWith("POST", TEAM_ROUTES.messagesUnread, input);
  });

  it("冲突决策查询拼来源和幂等键", async () => {
    await service.leadIngressDecision({ source: "manual", idempotencyKey: "k1" } as never);
    expect(mocks.request).toHaveBeenLastCalledWith("GET", "/api/crm/lead-ingress/decision?source=manual&idempotencyKey=k1");
  });

  it("单条通知已读 POST 并带空对象正文", async () => {
    await service.read("n 1");
    expect(mocks.request).toHaveBeenLastCalledWith("POST", "/api/crm/notifications/n%201/read", {});
  });
});
