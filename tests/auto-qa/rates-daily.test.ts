import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  navigatorStatus: vi.fn(async () => ({ ok: true as const, data: { authenticated: false } })),
  loginNavigator: vi.fn(),
  logoutNavigator: vi.fn(),
  ensureNavigatorPartnerKey: vi.fn(),
  saveNavigatorPartnerKey: vi.fn(),
  clearNavigatorPartnerKey: vi.fn(),
  fetchNavigatorImage: vi.fn(),
  fetchNavigatorOptions: vi.fn(),
  listQuotes: vi.fn(),
  openExternal: vi.fn(),
  partnerStatus: vi.fn(async () => ({ configured: false, baseUrl: "" })),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  shell: { openExternal: mocks.openExternal },
}));
vi.mock("../../src/main/adapters/navigator-quotes.adapter", () => ({ listQuotes: mocks.listQuotes }));
vi.mock("../../src/main/adapters/navigator-auth.adapter", () => ({
  navigatorStatus: mocks.navigatorStatus, loginNavigator: mocks.loginNavigator, logoutNavigator: mocks.logoutNavigator, fetchNavigatorImage: mocks.fetchNavigatorImage, fetchNavigatorOptions: mocks.fetchNavigatorOptions,
  requireNavigatorAuthorization: vi.fn(async () => ({ ok: true as const, data: { authenticated: true } })),
}));
vi.mock("../../src/main/adapters/navigator-partner.adapter", () => ({
  navigatorPartnerStatus: mocks.partnerStatus, ensureNavigatorPartnerKey: mocks.ensureNavigatorPartnerKey, saveNavigatorPartnerKey: mocks.saveNavigatorPartnerKey, clearNavigatorPartnerKey: mocks.clearNavigatorPartnerKey,
}));
vi.mock("../../src/main/services/rate-update.service", () => ({
  buildRateUpdatePlan: vi.fn(async () => ({ success: true as const, data: { id: "p1", groups: [] } })),
  planView: vi.fn(() => ({ id: "p1", groupCount: 0 })),
  pendingPlanRateUpdate: vi.fn(() => ({ groups: [{ key: "g1", pod: "SANTOS", language: "EN", subject: "s", bodyHtml: "<p>b</p>", customers: [], quotes: [] }] })),
  enqueueRateUpdatePlan: vi.fn(async () => ({ success: true as const, data: { queued: 1 } })),
}));
vi.mock("../../src/main/services/customer-ports", () => ({
  deriveCustomerPorts: vi.fn(() => [{ prefs: [{ port: "SANTOS", days: 30 }] }]),
}));

import { registerRatesIPC } from "../../src/main/transport/rates.ipc";
import { registerRateUpdateIPC } from "../../src/main/transport/rate-update.ipc";

describe("rates:navigatorStatus", () => {
  it("OAuth 未登录时用已配置的 Partner 凭证兜底为可用", async () => {
    registerRatesIPC();
    const status = mocks.handlers.get(IPC.RATES.NAVIGATOR_STATUS)!;
    // qa-daily:2026-12-03
    expect(await status({})).toEqual({ ok: true, data: { authenticated: false } });

    mocks.partnerStatus.mockResolvedValueOnce({ configured: true, baseUrl: "https://rates.example.invalid" });
    expect(await status({})).toEqual({ ok: true, data: { authenticated: true, baseUrl: "https://rates.example.invalid" } });
  });
});

describe("rates:navigatorLogin", () => {
  it("把授权结果原样返回，并透传拒绝原因", async () => {
    registerRatesIPC();
    const login = mocks.handlers.get(IPC.RATES.NAVIGATOR_LOGIN)!;
    // qa-daily:2026-12-04
    const authorized = {
      ok: true as const,
      data: { authenticated: true, baseUrl: "https://rates.example.invalid", user: { userId: "u-42", name: "张三" } },
    };
    mocks.loginNavigator.mockResolvedValueOnce(authorized);
    expect(await login({})).toEqual(authorized);
    expect(mocks.loginNavigator).toHaveBeenCalledTimes(1);

    const rejected = { ok: false as const, code: "AUTH_REJECTED", error: "Navigator 拒绝了授权" };
    mocks.loginNavigator.mockResolvedValueOnce(rejected);
    expect(await login({})).toEqual(rejected);
  });
});

describe("rates:navigatorLogout", () => {
  it("退出授权结果原样返回", async () => {
    registerRatesIPC();
    const logout = mocks.handlers.get(IPC.RATES.NAVIGATOR_LOGOUT)!;
    // qa-daily:2026-12-05
    const result = { ok: true as const, data: { authenticated: false } };
    mocks.logoutNavigator.mockResolvedValueOnce(result);
    expect(await logout({})).toEqual(result);
    expect(mocks.logoutNavigator).toHaveBeenCalledTimes(1);
  });
});

describe("rates:partnerStatus", () => {
  it("Partner 凭证状态原样返回", async () => {
    registerRatesIPC();
    const status = mocks.handlers.get(IPC.RATES.PARTNER_STATUS)!;
    // qa-daily:2026-12-06
    mocks.partnerStatus.mockResolvedValueOnce({ configured: true, baseUrl: "https://rates.example.invalid" });
    expect(await status({})).toEqual({ configured: true, baseUrl: "https://rates.example.invalid" });
  });
});

describe("rates:partnerEnsure", () => {
  it("自动获取 Partner 凭证后返回可用地址", async () => {
    registerRatesIPC();
    const ensure = mocks.handlers.get(IPC.RATES.PARTNER_ENSURE)!;
    // qa-daily:2026-12-07
    mocks.ensureNavigatorPartnerKey.mockResolvedValueOnce("https://rates.example.invalid");
    expect(await ensure({})).toEqual({ ok: true, data: { configured: true, baseUrl: "https://rates.example.invalid" } });
  });
});

describe("rates:status", () => {
  it("镜像状态通道返回 Navigator 登录态", async () => {
    registerRatesIPC();
    const status = mocks.handlers.get(IPC.RATES.STATUS)!;
    // qa-daily:2026-12-13
    expect(await status({})).toEqual({ ok: true, data: { authenticated: false } });
  });
});

describe("rates:openBoard", () => {
  it("已登录时打开当前 Navigator 地址", async () => {
    registerRatesIPC();
    const open = mocks.handlers.get(IPC.RATES.OPEN_BOARD)!;
    // qa-daily:2026-12-14
    mocks.navigatorStatus.mockResolvedValueOnce({ ok: true, data: { authenticated: true, baseUrl: "https://rates.example.invalid" } });
    expect(await open({})).toEqual({ success: true, data: undefined });
    expect(mocks.openExternal).toHaveBeenCalledWith("https://rates.example.invalid");
  });
});

describe("rateUpdate:plan", () => {
  it("运价更新方案返回列表投影", async () => {
    registerRateUpdateIPC();
    const plan = mocks.handlers.get(IPC.RATE_UPDATE.PLAN)!;
    // qa-daily:2026-12-15
    expect(await plan({}, {})).toEqual({ success: true, data: { id: "p1", groupCount: 0 } });
  });
});

describe("rateUpdate:groupBody", () => {
  it("分组正文返回 HTML 与客户明细", async () => {
    registerRateUpdateIPC();
    const body = mocks.handlers.get(IPC.RATE_UPDATE.GROUP_BODY)!;
    // qa-daily:2026-12-16
    expect(await body({}, "p1", "g1")).toMatchObject({ success: true, data: { key: "g1", bodyHtml: "<p>b</p>" } });
  });
});

describe("rateUpdate:enqueue", () => {
  it("运价更新只入队并返回排队数量", async () => {
    registerRateUpdateIPC();
    const enqueue = mocks.handlers.get(IPC.RATE_UPDATE.ENQUEUE)!;
    // qa-daily:2026-12-17
    expect(await enqueue({}, "p1", ["g1"], false)).toEqual({ success: true, data: { queued: 1 } });
  });
});

describe("rateUpdate:ports", () => {
  it("客户港口偏好返回推导结果", async () => {
    registerRateUpdateIPC();
    const ports = mocks.handlers.get(IPC.RATE_UPDATE.PORTS)!;
    // qa-daily:2026-12-18
    expect(await ports({}, 3, 30)).toEqual({ success: true, data: [{ port: "SANTOS", days: 30 }] });
  });
});

describe("rates:partnerSave", () => {
  it("保存 Partner 凭证后返回可用地址", async () => {
    registerRatesIPC();
    const save = mocks.handlers.get(IPC.RATES.PARTNER_SAVE)!;
    // qa-daily:2026-12-08
    mocks.saveNavigatorPartnerKey.mockResolvedValueOnce("https://rates.example.invalid");
    expect(await save({}, "key-1")).toEqual({ ok: true, data: { configured: true, baseUrl: "https://rates.example.invalid" } });
    expect(mocks.saveNavigatorPartnerKey).toHaveBeenCalledWith("key-1");
  });
});

describe("rates:partnerClear", () => {
  it("清除 Partner 凭证后返回未配置", async () => {
    registerRatesIPC();
    const clear = mocks.handlers.get(IPC.RATES.PARTNER_CLEAR)!;
    // qa-daily:2026-12-08
    expect(await clear({})).toEqual({ ok: true, data: { configured: false } });
  });
});

describe("rates:image", () => {
  it("图片代理原样返回 data URL", async () => {
    registerRatesIPC();
    const image = mocks.handlers.get(IPC.RATES.IMAGE)!;
    // qa-daily:2026-12-09
    mocks.fetchNavigatorImage.mockResolvedValueOnce({ ok: true, data: "data:image/png;base64,AAA" });
    expect(await image({}, "quote.png")).toEqual({ ok: true, data: "data:image/png;base64,AAA" });
    expect(mocks.fetchNavigatorImage).toHaveBeenCalledWith("quote.png");
  });
});

describe("rates:options", () => {
  it("运价选项原样返回港口与船司结构", async () => {
    registerRatesIPC();
    const options = mocks.handlers.get(IPC.RATES.OPTIONS)!;
    // qa-daily:2026-12-10
    mocks.fetchNavigatorOptions.mockResolvedValueOnce({ ok: true, data: { ports: ["SANTOS"], carriers: ["MSK"] } });
    expect(await options({})).toEqual({ ok: true, data: { ports: ["SANTOS"], carriers: ["MSK"] } });
  });
});

describe("rates:sync", () => {
  it("旧同步通道明确拒绝匿名镜像", async () => {
    registerRatesIPC();
    const sync = mocks.handlers.get(IPC.RATES.SYNC)!;
    // qa-daily:2026-12-11
    expect(await sync({})).toMatchObject({ success: false });
    expect(String((await sync({}) as { error?: string }).error)).toContain("登录后实时查询");
  });
});

describe("rates:list", () => {
  it("条件查价把筛选传给实时报价适配器", async () => {
    registerRatesIPC();
    const list = mocks.handlers.get(IPC.RATES.LIST)!;
    // qa-daily:2026-12-12
    mocks.listQuotes.mockResolvedValueOnce({ success: true, data: [{ oceanUsd: 1200 }] });
    expect(await list({}, { pod: "SANTOS" })).toEqual({ success: true, data: [{ oceanUsd: 1200 }] });
    expect(mocks.listQuotes).toHaveBeenCalledWith({ pod: "SANTOS" });
  });
});

describe("rates:partnerEnsure", () => {
  it("自动获取 Partner 凭证返回地址", async () => {
    registerRatesIPC();
    const ensure = mocks.handlers.get(IPC.RATES.PARTNER_ENSURE)!;
    // qa-daily:2026-12-12
    mocks.ensureNavigatorPartnerKey.mockResolvedValueOnce("https://rates.example.invalid");
    expect(await ensure({})).toEqual({ ok: true, data: { configured: true, baseUrl: "https://rates.example.invalid" } });
  });
});
