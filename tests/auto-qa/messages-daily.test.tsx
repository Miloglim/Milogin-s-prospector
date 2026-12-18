// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MessagesPage } from "../../src/renderer/pages/messages/MessagesPage";

vi.mock("../../src/renderer/IdentityContext", () => ({ useOptionalIdentity: () => ({ identity: { userId: "u1", crmRoles: ["sales"] }, refresh: vi.fn() }) }));
vi.mock("../../src/renderer/NotificationContext", () => ({ useOptionalNotifications: () => ({ items: [], unread: 0, error: "", loading: false, refresh: vi.fn(), read: vi.fn(), readAll: vi.fn(), open: vi.fn() }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

describe("messages 路由", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(<MessagesPage />); await new Promise(resolve => setTimeout(resolve, 30)); });
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it("没有消息时显示消息中心和空态", () => {
    // qa-daily:2026-12-05
    expect(host.textContent).toContain("消息中心");
    expect(host.textContent).toContain("暂无消息");
  });

  it("切到未读筛选显示未读空态", async () => {
    // qa-daily:2026-12-06
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLElement>(".ant-segmented-item")).find(item => item.textContent === "未读")!.click();
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    expect(host.textContent).toContain("暂无未读消息");
  });

  it("没有未读消息时全部已读按钮禁用", () => {
    // qa-daily:2026-12-07
    const button = host.querySelector<HTMLButtonElement>('[aria-label="一键已读全部消息"]')!;
    expect(button.disabled).toBe(true);
  });
});
