import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showItemInFolder: vi.fn(),
  insideArtifact: vi.fn(() => true),
  stop: vi.fn(() => ({ success: true, data: undefined })),
  getMessages: vi.fn(() => ({ success: true, data: [] })),
  renameConversation: vi.fn(() => ({ success: true, data: undefined })),
  deleteConversation: vi.fn(() => ({ success: true, data: undefined })),
  archiveConversation: vi.fn(() => ({ success: true, data: undefined })),
  unarchiveConversation: vi.fn(() => ({ success: true, data: undefined })),
  deleteConversations: vi.fn(() => ({ success: true, data: undefined })),
  listToolCalls: vi.fn(() => ({ success: true, data: [] })),
  runAction: vi.fn(() => ({ success: true, data: undefined })),
  getTask: vi.fn(() => ({ success: true, data: null })),
  cancelTask: vi.fn(() => ({ success: true, data: null })),
  suggestions: vi.fn(() => ({ success: true, data: [] })),
  dismiss: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { showItemInFolder: mocks.showItemInFolder },
}));
vi.mock("../../src/main/services/agent.service", () => ({
  chat: vi.fn(), stop: mocks.stop, resolveApprovalRequest: vi.fn(() => ({ success: true, data: undefined })),
  status: vi.fn(async () => ({ success: false as const })), toolMeta: vi.fn(() => ({ success: true, data: {} })),
  listConversations: vi.fn(() => ({ success: true, data: [] })), getMessages: mocks.getMessages,
  renameConversation: mocks.renameConversation, deleteConversation: mocks.deleteConversation,
  archiveConversation: mocks.archiveConversation, unarchiveConversation: mocks.unarchiveConversation,
  listArchivedConversations: vi.fn(() => ({ success: true, data: [] })), deleteConversations: mocks.deleteConversations,
  listToolCalls: mocks.listToolCalls, runAction: mocks.runAction,
}));
vi.mock("../../src/main/services/bg-task.service", () => ({ getTask: mocks.getTask, cancelTask: mocks.cancelTask }));
vi.mock("../../src/main/services/diagnostics.service", () => ({ exportDiagnostics: vi.fn() }));
vi.mock("../../src/main/services/gap.service", () => ({ listGaps: vi.fn(() => ({ success: true, data: [] })) }));
vi.mock("../../src/main/services/suggestion.service", () => ({
  suggestions: mocks.suggestions, dismiss: mocks.dismiss, feed: vi.fn(() => ({ success: true, data: [] })),
}));
vi.mock("../../src/main/services/suggestion-bus", () => ({ initSuggestionBus: vi.fn() }));
vi.mock("../../src/main/services/artifact.service", () => ({ isInsideArtifactDir: mocks.insideArtifact }));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerAgentIPC } from "../../src/main/transport/agent.ipc";
import * as Agent from "../../src/main/services/agent.service";

const handler = (channel: string) => mocks.handlers.get(channel)!;

describe("agent IPC 边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.insideArtifact.mockReturnValue(true);
    registerAgentIPC();
  });

  it("stop 缺会话 ID 直接拒绝", async () => {
    expect(await handler(IPC.AGENT.STOP)({}, "")).toEqual({ success: false, error: "缺少 conversationId" });
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("stop 原样转发会话 ID", async () => {
    await handler(IPC.AGENT.STOP)({}, "conv-1");
    expect(mocks.stop).toHaveBeenCalledWith("conv-1");
  });

  it("审批回填缺参数时用空对象兜底", async () => {
    await handler(IPC.AGENT.RESOLVE_APPROVAL)({}, null);
    expect(Agent.resolveApprovalRequest).toHaveBeenCalledWith(expect.any(Function), {});
  });

  it("读取会话把空 ID 原样交给服务", async () => {
    await handler(IPC.AGENT.GET_CONVERSATION)({}, "");
    expect(mocks.getMessages).toHaveBeenCalledWith("");
  });

  it("重命名缺字段时用空串兜底", async () => {
    await handler(IPC.AGENT.RENAME_CONVERSATION)({}, {});
    expect(mocks.renameConversation).toHaveBeenCalledWith("", "");
  });

  it("重命名原样转发 ID 和标题", async () => {
    await handler(IPC.AGENT.RENAME_CONVERSATION)({}, { conversationId: "c1", title: "报价跟进" });
    expect(mocks.renameConversation).toHaveBeenCalledWith("c1", "报价跟进");
  });

  it("删除会话原样转发 ID", async () => {
    await handler(IPC.AGENT.DELETE_CONVERSATION)({}, "c1");
    expect(mocks.deleteConversation).toHaveBeenCalledWith("c1");
  });

  it("归档会话原样转发 ID", async () => {
    await handler(IPC.AGENT.ARCHIVE_CONVERSATION)({}, "c1");
    expect(mocks.archiveConversation).toHaveBeenCalledWith("c1");
  });

  it("取消归档原样转发 ID", async () => {
    await handler(IPC.AGENT.UNARCHIVE_CONVERSATION)({}, "c1");
    expect(mocks.unarchiveConversation).toHaveBeenCalledWith("c1");
  });

  it("批量删除转发完整 ID 列表", async () => {
    await handler(IPC.AGENT.DELETE_CONVERSATIONS)({}, ["a", "b"]);
    expect(mocks.deleteConversations).toHaveBeenCalledWith(["a", "b"]);
  });

  it("工具调用查询转发条数上限", async () => {
    await handler(IPC.AGENT.TOOL_CALLS)({}, 50);
    expect(mocks.listToolCalls).toHaveBeenCalledWith(50);
  });

  it("执行结果卡动作转发动作 ID", async () => {
    await handler(IPC.AGENT.RUN_ACTION)({}, "action-9");
    expect(mocks.runAction).toHaveBeenCalledWith("action-9");
  });

  it("打开产物缺路径直接拒绝", async () => {
    expect(await handler(IPC.AGENT.OPEN_PATH)({}, { path: "   " })).toEqual({ success: false, error: "缺少文件路径" });
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it("打开产物超出目录直接拒绝", async () => {
    mocks.insideArtifact.mockReturnValueOnce(false);
    expect(await handler(IPC.AGENT.OPEN_PATH)({}, { path: "../secret.txt" })).toEqual({ success: false, error: "只允许打开助手生成的产物文件" });
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it("打开合法产物路径交给系统文件管理器", async () => {
    expect(await handler(IPC.AGENT.OPEN_PATH)({}, { path: " outputs/agent/a.md " })).toEqual({ success: true, data: undefined });
    expect(mocks.showItemInFolder).toHaveBeenCalledWith("outputs/agent/a.md");
  });

  it("系统文件管理器失败时转成可读错误", async () => {
    mocks.showItemInFolder.mockImplementationOnce(() => { throw new Error("no shell"); });
    expect(await handler(IPC.AGENT.OPEN_PATH)({}, { path: "outputs/agent/a.md" })).toEqual({ success: false, error: "打开失败：no shell" });
  });

  it("后台任务查询缺 ID 时用空串", async () => {
    await handler(IPC.AGENT.GET_TASK)({}, {});
    expect(mocks.getTask).toHaveBeenCalledWith("");
  });

  it("后台任务取消缺 ID 时用空串", async () => {
    await handler(IPC.AGENT.CANCEL_TASK)({}, undefined);
    expect(mocks.cancelTask).toHaveBeenCalledWith("");
  });

  it("行动建议收到非法锚点和页码时归一为空与 0", async () => {
    await handler(IPC.AGENT.SUGGESTIONS)({}, 42, -1);
    expect(mocks.suggestions).toHaveBeenCalledWith(undefined, 0);
  });

  it("行动建议转发合法锚点和页码", async () => {
    await handler(IPC.AGENT.SUGGESTIONS)({}, "contact:12", 3);
    expect(mocks.suggestions).toHaveBeenCalledWith("contact:12", 3);
  });

  it("空建议键不落删除记录但仍返回成功", async () => {
    expect(await handler(IPC.AGENT.DISMISS_SUGGESTION)({}, "")).toEqual({ success: true, data: true });
    expect(mocks.dismiss).not.toHaveBeenCalled();
  });

  it("建议键转发给建议服务", async () => {
    await handler(IPC.AGENT.DISMISS_SUGGESTION)({}, "suggest-1");
    expect(mocks.dismiss).toHaveBeenCalledWith("suggest-1");
  });

  it("AI 状态原样返回", async () => {
    // qa-daily:2026-12-14
    expect(await handler(IPC.AGENT.STATUS)({})).toEqual({ success: false });
    expect(Agent.status).toHaveBeenCalled();
  });

  it("会话列表原样返回", async () => {
    // qa-daily:2026-12-14
    expect(await handler(IPC.AGENT.LIST_CONVERSATIONS)({})).toEqual({ success: true, data: [] });
  });

  it("重命名会话转发 ID 与标题", async () => {
    // qa-daily:2026-12-15
    await handler(IPC.AGENT.RENAME_CONVERSATION)({}, { conversationId: "c1", title: "新标题" });
    expect(mocks.renameConversation).toHaveBeenCalledWith("c1", "新标题");
  });

  it("删除会话转发 ID", async () => {
    // qa-daily:2026-12-15
    await handler(IPC.AGENT.DELETE_CONVERSATION)({}, "c1");
    expect(mocks.deleteConversation).toHaveBeenCalledWith("c1");
  });

  it("归档会话转发 ID", async () => {
    // qa-daily:2026-12-16
    await handler(IPC.AGENT.ARCHIVE_CONVERSATION)({}, "c1");
    expect(mocks.archiveConversation).toHaveBeenCalledWith("c1");
  });

  it("取消归档转发 ID", async () => {
    // qa-daily:2026-12-16
    await handler(IPC.AGENT.UNARCHIVE_CONVERSATION)({}, "c1");
    expect(mocks.unarchiveConversation).toHaveBeenCalledWith("c1");
  });

  it("归档会话列表原样返回", async () => {
    // qa-daily:2026-12-17
    expect(await handler(IPC.AGENT.LIST_ARCHIVED_CONVERSATIONS)({})).toEqual({ success: true, data: [] });
  });

  it("批量删除会话转发完整列表", async () => {
    // qa-daily:2026-12-17
    await handler(IPC.AGENT.DELETE_CONVERSATIONS)({}, ["a", "b"]);
    expect(mocks.deleteConversations).toHaveBeenCalledWith(["a", "b"]);
  });

  it("工具调用列表原样返回", async () => {
    // qa-daily:2026-12-18
    expect(await handler(IPC.AGENT.TOOL_CALLS)({}, 20)).toEqual({ success: true, data: [] });
  });

  it("执行结果卡动作转发动作 ID", async () => {
    // qa-daily:2026-12-18
    expect(await handler(IPC.AGENT.RUN_ACTION)({}, "act-1")).toEqual({ success: true, data: undefined });
    expect(mocks.runAction).toHaveBeenCalledWith("act-1");
  });
});
