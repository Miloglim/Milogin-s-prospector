import { describe, expect, it, vi } from "vitest";

// 这些用例只走参数校验；一旦碰数据库就说明校验漏了，直接抛错让用例失败。
vi.mock("../../src/main/db", () => ({
  getDb: () => { throw new Error("db should not be touched"); },
  getRawDb: () => { throw new Error("db should not be touched"); },
  saveDatabase: vi.fn(),
}));
vi.mock("../../src/main/logger", () => ({
  Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../src/main/services/suggestion-bus", () => ({ nudge: vi.fn() }));

const Inbox = await import("../../src/main/services/inbox.service");

type Result = { success: boolean; error?: string };
type Case = [string, string, () => Result];

const longText = "x".repeat(10_000);

const cases: Case[] = [
  ["列表", "请求非对象", () => Inbox.listInbox("inbox" as never)],
  ["列表", "请求是数组", () => Inbox.listInbox([] as never)],
  ["列表", "附带邮件 ID 为 0", () => Inbox.listInbox({ includeId: 0 })],
  ["列表", "中心邮件编号空白", () => Inbox.listInbox({ centerMessageKey: "   " })],
  ["分页", "缺请求", () => Inbox.listInboxPage(undefined as never)],
  ["分页", "请求是数组", () => Inbox.listInboxPage([] as never)],
  ["分页", "未知参数", () => Inbox.listInboxPage({ page: 2 } as never)],
  ["分页", "附带邮件 ID 为 0", () => Inbox.listInboxPage({ includeId: 0 })],
  ["分页", "数量为 0", () => Inbox.listInboxPage({ limit: 0 })],
  ["分页", "数量超上限", () => Inbox.listInboxPage({ limit: 9999 })],
  ["分页", "搜索条件过长", () => Inbox.listInboxPage({ search: longText })],
  ["分页", "分类空白", () => Inbox.listInboxPage({ classification: "  " })],
  ["分页", "账号为 0", () => Inbox.listInboxPage({ accountId: 0 })],
  ["分页", "起始时间非法", () => Inbox.listInboxPage({ startAt: "not-a-date" })],
  ["分页", "游标非法", () => Inbox.listInboxPage({ cursor: "bad-cursor" })],
  ["汇总", "请求非对象", () => Inbox.inboxSummary("all" as never)],
  ["汇总", "请求是数组", () => Inbox.inboxSummary([] as never)],
  ["汇总", "未知参数", () => Inbox.inboxSummary({ range: "7d" } as never)],
  ["汇总", "账号为 0", () => Inbox.inboxSummary({ accountId: 0 })],
  ["汇总", "开始时间非法", () => Inbox.inboxSummary({ startAt: "yesterday" })],
  ["历史同步", "请求为 null", () => Inbox.refreshInboxHistory(null as never) as never],
  ["历史同步", "请求是数组", () => Inbox.refreshInboxHistory([] as never) as never],
  ["历史同步", "月份为 0", () => Inbox.refreshInboxHistory({ months: 0 }) as never],
  ["历史同步", "月份超上限", () => Inbox.refreshInboxHistory({ months: 999 }) as never],
  ["历史同步", "账号为 0", () => Inbox.refreshInboxHistory({ accountId: 0 }) as never],
  ["待办", "缺请求", () => Inbox.setInboxTodoState(undefined as never)],
  ["待办", "邮件 ID 为 0", () => Inbox.setInboxTodoState({ messageId: 0, state: "open", idempotencyKey: "k1" })],
  ["待办", "状态非法", () => Inbox.setInboxTodoState({ messageId: 1, state: "maybe" as never, idempotencyKey: "k1" })],
  ["待办", "请求编号为空", () => Inbox.setInboxTodoState({ messageId: 1, state: "open", idempotencyKey: "" })],
  ["批量待办", "缺请求", () => Inbox.setInboxTodoStateBatch(undefined as never)],
  ["批量待办", "邮件列表非数组", () => Inbox.setInboxTodoStateBatch({ messageIds: "1,2" as never, state: "open", idempotencyKey: "k1" })],
  ["批量待办", "状态非法", () => Inbox.setInboxTodoStateBatch({ messageIds: [1], state: "maybe" as never, idempotencyKey: "k1" })],
  ["批量待办", "请求编号为空", () => Inbox.setInboxTodoStateBatch({ messageIds: [1], state: "open", idempotencyKey: "" })],
  ["批量待办", "空列表", () => Inbox.setInboxTodoStateBatch({ messageIds: [], state: "open", idempotencyKey: "k1" })],
  ["批量待办", "超过单批上限", () => Inbox.setInboxTodoStateBatch({ messageIds: Array.from({ length: 5001 }, (_, index) => index + 1), state: "open", idempotencyKey: "k1" })],
  ["批量待办", "含非法邮件 ID", () => Inbox.setInboxTodoStateBatch({ messageIds: [1, 0], state: "done", idempotencyKey: "k1" })],
  ["已读状态", "缺请求", () => Inbox.setInboxReadState(undefined as never)],
  ["已读状态", "邮件列表非数组", () => Inbox.setInboxReadState({ messageIds: 1 as never, read: true, idempotencyKey: "k1" })],
  ["已读状态", "read 非布尔", () => Inbox.setInboxReadState({ messageIds: [1], read: "yes" as never, idempotencyKey: "k1" })],
  ["已读状态", "请求编号为空", () => Inbox.setInboxReadState({ messageIds: [1], read: true, idempotencyKey: "" })],
];

describe("inbox 参数边界", () => {
  it.each(cases)("%s %s 直接拒绝且不碰数据库", async (_scope, _name, run) => {
    const result = (await run()) as Result;
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
