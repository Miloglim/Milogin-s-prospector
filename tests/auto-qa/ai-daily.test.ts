import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
}));
const mocksAi = vi.hoisted(() => ({
  configured: true,
  getApiKeyStatus: vi.fn(() => ({ openai: true, anthropic: false })),
  setApiKey: vi.fn(() => ({ success: true as const, data: undefined })),
  generateEmailDraft: vi.fn(async () => ({ success: true as const, data: { subject: "Hi", body: "Body" } })),
  summarizeEmail: vi.fn(async () => ({ success: true as const, data: { summary: "重点" } })),
  suggestFollowUps: vi.fn(async () => ({ success: true as const, data: ["报价多少？", "交期几天？"] })),
}));
vi.mock("../../src/main/services/ai.service", () => ({
  isAiConfigured: vi.fn(() => mocksAi.configured), getApiKeyStatus: mocksAi.getApiKeyStatus, setApiKey: mocksAi.setApiKey,
  generateEmailDraft: mocksAi.generateEmailDraft, summarizeEmail: mocksAi.summarizeEmail, suggestFollowUps: mocksAi.suggestFollowUps,
}));
vi.mock("../../src/main/services/company.service", () => ({ getBackcheckReport: vi.fn(() => null) }));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerAiIPC } from "../../src/main/transport/ai.ipc";

describe("ai:status", () => {
  it("返回模型已配置状态", async () => {
    registerAiIPC();
    const status = mocks.handlers.get(IPC.AI.STATUS)!;
    // qa-daily:2026-12-07
    expect(await status({})).toEqual({ success: true, data: true });
  });
});

describe("ai:setKey invalid", () => {
  it("缺少密钥名时直接拒绝", async () => {
    registerAiIPC();
    const set = mocks.handlers.get(IPC.AI.SET_KEY)!;
    mocksAi.setApiKey.mockClear();
    // qa-daily:2026-12-12
    expect(await set({}, { value: "x" })).toEqual({ success: false, error: "缺少密钥名" });
    expect(mocksAi.setApiKey).not.toHaveBeenCalled();
  });
});

describe("ai:getKeys", () => {
  it("返回密钥状态映射且不含明文", async () => {
    registerAiIPC();
    const keys = mocks.handlers.get(IPC.AI.GET_KEYS)!;
    // qa-daily:2026-12-12
    expect(await keys({})).toEqual({ openai: true, anthropic: false });
  });
});

describe("ai:status unconfigured", () => {
  it("未配置模型时返回 false", async () => {
    mocksAi.configured = false;
    registerAiIPC();
    const status = mocks.handlers.get(IPC.AI.STATUS)!;
    // qa-daily:2026-12-13
    expect(await status({})).toEqual({ success: true, data: false });
    mocksAi.configured = true;
  });
});

describe("ai:generateDraft invalid", () => {
  it("缺公司名时直接拒绝", async () => {
    registerAiIPC();
    const generate = mocks.handlers.get(IPC.AI.GENERATE_DRAFT)!;
    // qa-daily:2026-12-13
    expect(await generate({}, { contactName: "Ada", language: "en" })).toEqual({ success: false, error: "公司名和联系人必填" });
  });
});

describe("ai:getKeys", () => {
  it("返回密钥配置状态但不含明文", async () => {
    registerAiIPC();
    const keys = mocks.handlers.get(IPC.AI.GET_KEYS)!;
    // qa-daily:2026-12-08
    expect(await keys({})).toEqual({ openai: true, anthropic: false });
  });
});

describe("ai:setKey", () => {
  it("写入密钥把名称和值交给服务", async () => {
    registerAiIPC();
    const set = mocks.handlers.get(IPC.AI.SET_KEY)!;
    // qa-daily:2026-12-08
    expect(await set({}, { name: "openai", value: "x" })).toEqual({ success: true, data: undefined });
    expect(mocksAi.setApiKey).toHaveBeenCalledWith("openai", "x");
  });
});

describe("ai:generateDraft", () => {
  it("开发信生成带上缺省背调结果并返回主题正文", async () => {
    registerAiIPC();
    const generate = mocks.handlers.get(IPC.AI.GENERATE_DRAFT)!;
    const input = { companyName: "ACME", contactName: "Ada", language: "en" };
    // qa-daily:2026-12-09
    expect(await generate({}, input)).toEqual({ success: true, data: { subject: "Hi", body: "Body" } });
    expect(mocksAi.generateEmailDraft).toHaveBeenCalledWith({ ...input, backcheck: null });
  });
});

describe("ai:summarizeEmail", () => {
  it("邮件摘要返回具体结果", async () => {
    registerAiIPC();
    const summarize = mocks.handlers.get(IPC.AI.SUMMARIZE_EMAIL)!;
    const input = { subject: "Quote", bodyPreview: "Please send rate" };
    // qa-daily:2026-12-10
    expect(await summarize({}, input)).toEqual({ success: true, data: { summary: "重点" } });
    expect(mocksAi.summarizeEmail).toHaveBeenCalledWith(input);
  });
});

describe("ai:followUps", () => {
  it("追问建议返回具体问题列表", async () => {
    registerAiIPC();
    const follow = mocks.handlers.get(IPC.AI.FOLLOW_UPS)!;
    // qa-daily:2026-12-11
    expect(await follow({}, { userText: "问价", aiText: "已报" })).toEqual({ success: true, data: ["报价多少？", "交期几天？"] });
    expect(mocksAi.suggestFollowUps).toHaveBeenCalledWith({ userText: "问价", aiText: "已报" });
  });
});

describe("ai:status", () => {
  it("模型端点已配置时返回 true", async () => {
    registerAiIPC();
    const status = mocks.handlers.get(IPC.AI.STATUS)!;
    // qa-daily:2026-12-11
    expect(await status({})).toEqual({ success: true, data: true });
  });
});
