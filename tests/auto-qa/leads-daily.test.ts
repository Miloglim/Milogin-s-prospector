import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
}));

import { registerLeadSourceIpc } from "../../src/main/transport/lead-source.ipc";
import { registerWebsiteBrowserIpc } from "../../src/main/transport/website-browser.ipc";
import { WEBSITE_BROWSER_CHANNELS } from "../../src/shared/websites";

describe("leadSource:tradesparq-search", () => {
  it("原样转发查询条件，服务抛错时转成可读失败", async () => {
    const search = vi.fn(async (input: unknown) => ({ ok: true as const, data: { input } }));
    registerLeadSourceIpc({ search });
    const handler = mocks.handlers.get(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH)!;
    // qa-daily:2026-12-03
    const query = { product: "SHIPCO", country: "US", page: 1 };
    expect(await handler({}, query)).toEqual({ ok: true, data: { input: query } });
    expect(search).toHaveBeenCalledWith(query);

    search.mockRejectedValueOnce(new Error("upstream boom"));
    expect(await handler({}, query)).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
  });

  it("下游返回参数错误时原样透传", async () => {
    const search = vi.fn(async () => ({ ok: false as const, error: { code: "INVALID_INPUT", message: "查询参数无效" } }));
    registerLeadSourceIpc({ search });
    const handler = mocks.handlers.get(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH)!;
    // qa-daily:2026-12-18
    expect(await handler({}, { product: "" })).toEqual({ ok: false, error: { code: "INVALID_INPUT", message: "查询参数无效" } });
  });
});

describe("websiteBrowser:open", () => {
  it("非对象、空白标识、缺失或错误区域参数都拒绝，且不触碰控制器", async () => {
    const open = vi.fn(() => ({ ok: true as const, data: { siteId: "wca" } }));
    registerWebsiteBrowserIpc({ open } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.open)!;
    // qa-daily:2026-12-04
    const validBounds = { x: 0, y: 0, width: 900, height: 600 };
    for (const payload of [
      ["wca"],
      "websiteBrowser:open",
      null,
      { siteId: "   ", bounds: validBounds },
      { siteId: "wca", bounds: null },
      { siteId: "wca", bounds: { ...validBounds, height: "600" } },
    ]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(open).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:activateTab", () => {
  it("缺失或空白标签 ID 直接拒绝，且不激活标签", async () => {
    const activateTab = vi.fn((tabId: string) => ({ ok: true as const, data: { activeTabId: tabId } }));
    registerWebsiteBrowserIpc({ activateTab } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.activateTab)!;
    // qa-daily:2026-12-05
    for (const payload of [undefined, null, {}, { tabId: "" }, { tabId: "   " }, { tabId: 42 }]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(activateTab).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:closeTab", () => {
  it("缺失或空白标签 ID 直接拒绝，且不关闭标签", async () => {
    const closeTab = vi.fn((tabId: string) => ({ ok: true as const, data: { activeTabId: null, closed: tabId } }));
    registerWebsiteBrowserIpc({ closeTab } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.closeTab)!;
    // qa-daily:2026-12-06
    for (const payload of [undefined, null, {}, { tabId: "" }, { tabId: "  " }, { tabId: 42 }]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(closeTab).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:setBounds", () => {
  it("缺失或类型错误的区域参数直接拒绝，且不调整视图", async () => {
    const setBounds = vi.fn((bounds: unknown) => ({ ok: true as const, data: bounds }));
    registerWebsiteBrowserIpc({ setBounds } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.setBounds)!;
    // qa-daily:2026-12-07
    for (const payload of [undefined, null, "800", { width: "800" }, { height: false }]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(setBounds).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:setVisible", () => {
  it("缺失或非布尔的显示参数直接拒绝", async () => {
    const setVisible = vi.fn((visible: boolean) => ({ ok: true as const, data: { visible } }));
    registerWebsiteBrowserIpc({ setVisible } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.setVisible)!;
    // qa-daily:2026-12-08
    for (const payload of [undefined, null, {}, { visible: "true" }, { visible: 1 }]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(setVisible).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:command", () => {
  it("未知浏览命令直接拒绝，且不操作视图", async () => {
    const command = vi.fn((value: string) => ({ ok: true as const, data: { command: value } }));
    registerWebsiteBrowserIpc({ command } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.command)!;
    // qa-daily:2026-12-09
    for (const payload of [undefined, null, {}, { command: "execute" }, { command: 42 }]) {
      expect(await handler({}, payload)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
    expect(command).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:readContacts", () => {
  it("缺失网站标识拒绝，不支持的站点明确拒绝且不读取", async () => {
    const readContacts = vi.fn(async () => ({ contacts: [] }));
    registerWebsiteBrowserIpc({ readContacts } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.readContacts)!;
    // qa-daily:2026-12-10
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await handler({}, { siteId: "not-supported" })).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(readContacts).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:startContactWatch", () => {
  it("缺失标识或不支持的站点不启动联系人监听", async () => {
    const startContactWatch = vi.fn((siteId: string) => ({ ok: true as const, data: undefined }));
    registerWebsiteBrowserIpc({ startContactWatch } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.startContactWatch)!;
    // qa-daily:2026-12-11
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await handler({}, { siteId: "not-supported" })).toMatchObject({ ok: false, error: { code: "NOT_SUPPORTED" } });
    expect(startContactWatch).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:stopContactWatch", () => {
  it("缺失网站标识时不停止监听", async () => {
    const stopContactWatch = vi.fn();
    registerWebsiteBrowserIpc({ stopContactWatch } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.stopContactWatch)!;
    // qa-daily:2026-12-12
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(stopContactWatch).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:close", () => {
  it("关闭视图异常时转成可读失败", async () => {
    const close = vi.fn(() => { throw new Error("view gone"); });
    registerWebsiteBrowserIpc({ close } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.close)!;
    // qa-daily:2026-12-13
    expect(await handler({})).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("websiteBrowser:openExternal", () => {
  it("缺失网站标识或未知站点时不交给系统浏览器", async () => {
    const openExternal = vi.fn(async () => undefined);
    registerWebsiteBrowserIpc({ openExternal } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.openExternal)!;
    // qa-daily:2026-12-14
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await handler({}, { siteId: "not-in-catalog" })).toMatchObject({ ok: false, error: { code: "UNKNOWN_SITE" } });
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:loginStatus", () => {
  it("缺失网站标识时不查询登录态", async () => {
    const loginStatus = vi.fn((siteId: string) => ({ ok: true as const, data: { siteId, loggedIn: false } }));
    registerWebsiteBrowserIpc({ loginStatus } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.loginStatus)!;
    // qa-daily:2026-12-15
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(loginStatus).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:saveLogin", () => {
  it("缺失网站标识时不保存登录态", async () => {
    const saveLogin = vi.fn();
    registerWebsiteBrowserIpc({ saveLogin } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.saveLogin)!;
    // qa-daily:2026-12-16
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(saveLogin).not.toHaveBeenCalled();
  });
});

describe("websiteBrowser:clearLogin", () => {
  it("缺失网站标识时不清理登录态", async () => {
    const clearLogin = vi.fn();
    registerWebsiteBrowserIpc({ clearLogin } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0]);
    const handler = mocks.handlers.get(WEBSITE_BROWSER_CHANNELS.clearLogin)!;
    // qa-daily:2026-12-17
    expect(await handler({}, {})).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(clearLogin).not.toHaveBeenCalled();
  });
});
