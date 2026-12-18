// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { message } from "antd";
import { HistoryPage } from "../../src/renderer/pages/history/HistoryPage";

const sleep = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const row = {
  id: 1, contactId: 9, email: "buyer@example.invalid", firstName: "Ada", lastName: "Chen",
  companyName: "ACME", subject: "Quote follow-up", accountEmail: "sales@example.invalid",
  sentAt: "2026-12-03T02:00:00.000Z",
};
const bounce = {
  id: 2, contactId: 10, email: "bounce@example.invalid", firstName: "Bo", lastName: "Li",
  companyName: "Beta", subject: "Intro", reason: "mailbox full", detectedAt: "2026-12-03T03:00:00.000Z",
};

describe("历史页状态", () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;
  let client: QueryClient;

  const mount = async () => {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><HistoryPage /></QueryClientProvider>);
      await sleep(60);
    });
  };
  const flush = async () => act(async () => { await sleep(60); });
  const clickText = async (text: string) => act(async () => {
    Array.from(document.querySelectorAll<HTMLElement>("button, .ant-tabs-tab")).find(item => item.textContent?.replace(/\s/g, "").includes(text))!.click();
    await sleep(40);
  });

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    invoke = vi.fn(async (channel: string) => {
      if (channel === "history:list") return { success: true, data: [row] };
      if (channel === "bounce:list") return { success: true, data: [bounce] };
      if (channel === "accounts:list") return { success: true, data: [{ id: 1, email: "sales@example.invalid" }] };
      if (channel === "history:clear") return { success: true, data: 1 };
      return { success: true, data: [] };
    });
    Object.defineProperty(window, "api", { configurable: true, value: { invoke } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await mount();
    await flush();
    await flush();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    await act(async () => { message.destroy(); await sleep(10); });
    vi.unstubAllGlobals();
  });

  it("打开页面显示发送历史数量", async () => {
    expect(host.textContent).toContain("发送历史 (1)");
    expect(host.textContent).toContain("共 1 条记录");
  });

  it("退信标签显示数量", async () => {
    expect(host.textContent).toContain("退信日志 (1)");
  });

  it("历史行渲染公司、邮箱和主题", async () => {
    expect(host.textContent).toContain("ACME");
    expect(host.textContent).toContain("buyer@example.invalid");
    expect(host.textContent).toContain("Quote follow-up");
  });

  it("切到退信页显示退信原因", async () => {
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLElement>(".ant-tabs-tab")).find(tab => tab.textContent?.includes("退信日志"))!.click();
      await sleep(50);
    });
    expect(host.textContent).toContain("mailbox full");
    expect(host.textContent).toContain("bounce@example.invalid");
  });

  it("搜索条件进入查询参数", async () => {
    const input = host.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "acme");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(80);
    });
    expect(invoke.mock.calls.some(call => call[0] === "history:list" && (call[1] as { q?: string })?.q === "acme")).toBe(true);
  });

  it("账号筛选加载账号选项", async () => {
    expect(invoke).toHaveBeenCalledWith("accounts:list");
    expect(host.textContent).toContain("按发件账号筛选");
  });

  it("历史接口失败时按空列表展示", async () => {
    invoke.mockImplementation(async (channel: string) => channel === "history:list" ? { success: false, error: "db down" } : { success: true, data: [] });
    await client.invalidateQueries();
    await flush();
    expect(host.textContent).toContain("发送历史 (0)");
  });

  it("清空历史需要二次确认后才调用接口", async () => {
    await clickText("清空发送历史");
    expect(invoke).not.toHaveBeenCalledWith("history:clear");
    const confirm = Array.from(document.querySelectorAll<HTMLElement>("button"))
      .find(button => button.textContent?.replace(/\s/g, "") === "清空");
    expect(confirm).toBeTruthy();
    await act(async () => { confirm!.click(); await sleep(60); });
    expect(invoke).toHaveBeenCalledWith("history:clear");
  });
});
