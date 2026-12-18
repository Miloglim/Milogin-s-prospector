import { describe, expect, it, vi } from "vitest";
import { createOnlineCrmService } from "../../src/main/services/online-crm.service";

describe("online:account-profile", () => {
  it("有中心画像时返回资料，未接通时返回明确不可用", async () => {
    const request = vi.fn();
    const profile = { displayName: "张三", avatarUrl: null, bio: "海外代理", alias: null };
    const port = { request, accountProfile: vi.fn(async () => ({ ok: true as const, data: profile })) } as never;
    const service = createOnlineCrmService(port);
    // qa-daily:2026-12-03
    expect(await service.accountProfile()).toEqual({ ok: true, data: profile });

    const offline = createOnlineCrmService({ request } as never);
    expect(await offline.accountProfile()).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
  });
});

describe("online:contact-shares", () => {
  it("共享列表拼查询条件并要求中心回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { items: [], total: 0 } }));
    const service = createOnlineCrmService({ request } as never);
    // qa-daily:2026-12-05
    expect(await service.contactShares({ view: "incoming", limit: 20, offset: 0 } as never)).toEqual({ ok: true, data: { items: [], total: 0 } });
    expect(request).toHaveBeenLastCalledWith("GET", "/api/crm/contact-shares?view=incoming&limit=20&offset=0", undefined, true);
  });
});

describe("online:contact-share-create", () => {
  it("创建共享要求中心回执并透传授权字段", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { shareId: "s1" } }));
    const service = createOnlineCrmService({ request } as never);
    const input = {
      contactId: 1, customerId: "11111111-1111-1111-1111-111111111111",
      expectedVersion: 1, targetUserId: "22222222-2222-2222-2222-222222222222",
      editableFields: [], canFollowup: true, canChangeStage: false, idempotencyKey: "k1",
    };
    // qa-daily:2026-12-05
    expect(await service.createContactShare(input as never)).toEqual({ ok: true, data: { shareId: "s1" } });
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/contact-shares", input, true);
  });
});

describe("online:contact-share-decide", () => {
  it("接受共享走分享 ID 动作路径并要求回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { shareId: "s1", status: "accepted" } }));
    const service = createOnlineCrmService({ request } as never);
    const input = { action: "accept", shareId: "11111111-1111-1111-1111-111111111111", expectedVersion: 1, idempotencyKey: "k1" };
    // qa-daily:2026-12-06
    await service.decideContactShare(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/contact-shares/11111111-1111-1111-1111-111111111111/accept", expect.objectContaining({ shareId: input.shareId }), true);
  });
});

describe("online:contact-share-update", () => {
  it("更新共享权限走 update 路径并要求回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { shareId: "s1" } }));
    const service = createOnlineCrmService({ request } as never);
    const input = {
      shareId: "11111111-1111-1111-1111-111111111111", expectedVersion: 2, idempotencyKey: "k2",
      editableFields: [], canFollowup: false, canChangeStage: false,
    };
    // qa-daily:2026-12-06
    await service.updateContactShare(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/contact-shares/11111111-1111-1111-1111-111111111111/update", input, true);
  });
});

describe("online:contact-share-team", () => {
  it("共享给团队走 team 路径并要求回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { shared: 1 } }));
    const service = createOnlineCrmService({ request } as never);
    const input = {
      contactId: 1, customerId: "11111111-1111-1111-1111-111111111111",
      expectedVersion: 1, idempotencyKey: "k3",
    };
    // qa-daily:2026-12-07
    await service.shareContactWithTeam(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/contact-shares/team", input, true);
  });
});

describe("online:contact-share-members", () => {
  it("共享成员列表要求中心回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: [] }));
    const service = createOnlineCrmService({ request } as never);
    // qa-daily:2026-12-07
    expect(await service.contactShareMembers()).toEqual({ ok: true, data: [] });
    expect(request).toHaveBeenLastCalledWith("GET", "/api/crm/contact-shares/members", undefined, true);
  });
});

describe("online:contact-delete", () => {
  it("批量删除联系人 POST 到删除路由并要求回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { deleted: 1 } }));
    const service = createOnlineCrmService({ request } as never);
    const input = {
      contacts: [{ contactId: 1, customerId: "11111111-1111-1111-1111-111111111111", expectedVersion: 1 }],
      idempotencyKey: "k4",
    };
    // qa-daily:2026-12-08
    await service.deleteContacts(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", expect.stringContaining("/api/crm/contacts"), input, true);
  });
});

describe("online:company-list", () => {
  it("公司列表拼搜索、范围和分页并要求回执", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { items: [], total: 0 } }));
    const service = createOnlineCrmService({ request } as never);
    // qa-daily:2026-12-08
    await service.companies({ search: "acme", scope: "all", limit: 20, offset: 0 } as never);
    expect(request).toHaveBeenLastCalledWith("GET", "/api/crm/companies?search=acme&scope=all&limit=20&offset=0", undefined, true);
  });
});

describe("online:company-detail", () => {
  it("公司详情编码 ID 并带范围参数", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { company: { id: 1 } } }));
    const service = createOnlineCrmService({ request } as never);
    // qa-daily:2026-12-09
    await service.companyDetail({ companyId: 1, scope: "all" } as never);
    expect(request).toHaveBeenLastCalledWith("GET", "/api/crm/companies/1?scope=all", undefined, true);
  });
});

describe("online:company-create", () => {
  it("新建公司 POST 并透传幂等键", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { id: 2 } }));
    const service = createOnlineCrmService({ request } as never);
    const input = { name: "ACME", domain: "acme.example", idempotencyKey: "k5" };
    // qa-daily:2026-12-09
    await service.createCompany(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/companies", input, true);
  });
});

describe("online:company-delete", () => {
  it("删除公司编码 ID 并透传版本与幂等键", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { companyId: 1 } }));
    const service = createOnlineCrmService({ request } as never);
    const input = { companyId: 1, expectedRevision: "r1", idempotencyKey: "k6" };
    // qa-daily:2026-12-10
    await service.deleteCompany(input as never);
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/companies/1/delete", input, true);
  });
});

describe("online:register", () => {
  it("注册委托给中心端口并返回账号", async () => {
    const register = vi.fn(async () => ({ ok: true as const, data: { userId: "u1", email: "a@b.com" } }));
    const service = createOnlineCrmService({ register } as never);
    // qa-daily:2026-12-10
    expect(await service.register({ email: "a@b.com", password: "x" } as never)).toEqual({ ok: true, data: { userId: "u1", email: "a@b.com" } });
  });
});

describe("online:login", () => {
  it("登录委托给中心端口并返回身份", async () => {
    const login = vi.fn(async () => ({ ok: true as const, data: { userId: "u1", email: "a@b.com", crmRoles: ["sales"] } }));
    const service = createOnlineCrmService({ login } as never);
    const input = { email: "a@b.com", password: "x" };
    // qa-daily:2026-12-11
    expect(await service.login(input as never)).toEqual({ ok: true, data: { userId: "u1", email: "a@b.com", crmRoles: ["sales"] } });
    expect(login).toHaveBeenCalledWith(input);
  });
});

describe("online:logout", () => {
  it("退出委托给中心端口", async () => {
    const logout = vi.fn(async () => ({ ok: true as const, data: undefined }));
    const service = createOnlineCrmService({ logout } as never);
    // qa-daily:2026-12-11
    expect(await service.logout()).toEqual({ ok: true, data: undefined });
  });
});

describe("online:status", () => {
  it("身份状态委托给中心端口", async () => {
    const status = vi.fn(async () => ({ ok: true as const, data: { connection: "online", remembered: true } }));
    const service = createOnlineCrmService({ status } as never);
    // qa-daily:2026-12-12
    expect(await service.status()).toEqual({ ok: true, data: { connection: "online", remembered: true } });
  });
});

describe("online:restore", () => {
  it("恢复会话委托给中心端口", async () => {
    const restore = vi.fn(async () => ({ ok: true as const, data: { connection: "offline", remembered: true } }));
    const service = createOnlineCrmService({ restore } as never);
    // qa-daily:2026-12-12
    expect(await service.restore()).toEqual({ ok: true, data: { connection: "offline", remembered: true } });
  });
});

describe("online:password", () => {
  it("改密委托给中心端口", async () => {
    const changePassword = vi.fn(async () => ({ ok: true as const, data: undefined }));
    const service = createOnlineCrmService({ changePassword } as never);
    const input = { currentPassword: "old", newPassword: "new-value" };
    // qa-daily:2026-12-13
    expect(await service.changePassword(input as never)).toEqual({ ok: true, data: undefined });
    expect(changePassword).toHaveBeenCalledWith(input);
  });
});

describe("online:bootstrap", () => {
  it("启动数据 GET 固定路由", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { userId: "u1" } }));
    const service = createOnlineCrmService({ request } as never);
    // qa-daily:2026-12-13
    expect(await service.bootstrap()).toEqual({ ok: true, data: { userId: "u1" } });
    expect(request).toHaveBeenLastCalledWith("GET", "/api/crm/bootstrap");
  });
});

describe("online:handoff-begin", () => {
  it("换机开始委托给中心端口", async () => {
    const beginHandoff = vi.fn(async () => ({ ok: true as const, data: { handoffId: "h1" } }));
    const service = createOnlineCrmService({ beginHandoff } as never);
    // qa-daily:2026-12-14
    expect(await service.beginHandoff({} as never)).toEqual({ ok: true, data: { handoffId: "h1" } });
  });
});

describe("online:handoff-status", () => {
  it("换机状态委托给中心端口", async () => {
    const handoffStatus = vi.fn(async () => ({ ok: true as const, data: { state: "ready" } }));
    const service = createOnlineCrmService({ handoffStatus } as never);
    // qa-daily:2026-12-14
    expect(await service.handoffStatus({ handoffId: "h1" } as never)).toEqual({ ok: true, data: { state: "ready" } });
  });
});

describe("online:handoff-complete", () => {
  it("换机完成委托给中心端口", async () => {
    const completeHandoff = vi.fn(async () => ({ ok: true as const, data: { userId: "u1" } }));
    const service = createOnlineCrmService({ completeHandoff } as never);
    // qa-daily:2026-12-15
    expect(await service.completeHandoff({ handoffId: "h1" } as never)).toEqual({ ok: true, data: { userId: "u1" } });
  });
});

describe("online:handoff-takeover", () => {
  it("接管旧设备委托给中心端口", async () => {
    const takeoverHandoff = vi.fn(async () => ({ ok: true as const, data: { userId: "u2" } }));
    const service = createOnlineCrmService({ takeoverHandoff } as never);
    // qa-daily:2026-12-15
    expect(await service.takeoverHandoff({ handoffId: "h1" } as never)).toEqual({ ok: true, data: { userId: "u2" } });
  });
});

describe("online:handoff-cancel", () => {
  it("取消换机委托给中心端口", async () => {
    const cancelHandoff = vi.fn(async () => ({ ok: true as const, data: undefined }));
    const service = createOnlineCrmService({ cancelHandoff } as never);
    // qa-daily:2026-12-16
    expect(await service.cancelHandoff({ handoffId: "h1" } as never)).toEqual({ ok: true, data: undefined });
  });
});

describe("online:account-list", () => {
  it("已保存账号列表委托给中心端口", async () => {
    const accounts = vi.fn(async () => ({ ok: true as const, data: [{ accountId: "a1" }] }));
    const service = createOnlineCrmService({ accounts } as never);
    // qa-daily:2026-12-16
    expect(await service.accounts()).toEqual({ ok: true, data: [{ accountId: "a1" }] });
  });
});

describe("online:account-login", () => {
  it("切换已保存账号委托给中心端口", async () => {
    const loginAccount = vi.fn(async () => ({ ok: true as const, data: { userId: "u1" } }));
    const service = createOnlineCrmService({ loginAccount } as never);
    // qa-daily:2026-12-17
    expect(await service.loginAccount({ accountId: "a1" } as never)).toEqual({ ok: true, data: { userId: "u1" } });
  });
});

describe("online:account-remove", () => {
  it("移除已保存账号委托给中心端口", async () => {
    const removeAccount = vi.fn(async () => ({ ok: true as const, data: undefined }));
    const service = createOnlineCrmService({ removeAccount } as never);
    // qa-daily:2026-12-17
    expect(await service.removeAccount("a1")).toEqual({ ok: true, data: undefined });
  });
});

describe("online:status", () => {
  it("身份状态委托给中心端口", async () => {
    const status = vi.fn(async () => ({ ok: true as const, data: { connection: "online" } }));
    const service = createOnlineCrmService({ status } as never);
    // qa-daily:2026-12-18
    expect(await service.status()).toEqual({ ok: true, data: { connection: "online" } });
  });
});

describe("online:publish", () => {
  it("发布导入批次编码 ID 并透传正文", async () => {
    const request = vi.fn(async () => ({ ok: true as const, data: { published: 3 } }));
    const service = createOnlineCrmService({ request } as never);
    const input = { publish: true } as never;
    // qa-daily:2026-12-18
    expect(await service.publish("imp 2", input)).toEqual({ ok: true, data: { published: 3 } });
    expect(request).toHaveBeenLastCalledWith("POST", "/api/crm/imports/imp%202/publish", input);
  });
});
