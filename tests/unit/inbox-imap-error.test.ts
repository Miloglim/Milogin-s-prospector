import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  created: [] as Array<EventEmitter & { usable: boolean; idling: boolean; logout: () => Promise<void> }>,
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock("../../src/main/logger", () => ({
  Log: { debug: vi.fn(), info: h.info, warn: h.warn, error: vi.fn() },
}));

vi.mock("imapflow", async () => {
  const { EventEmitter: FakeEmitter } = await import("node:events");
  class FakeImapFlow extends FakeEmitter {
    usable = true;
    idling = false;
    constructor(public options: Record<string, unknown>) {
      super();
      h.created.push(this);
    }
    async connect(): Promise<void> {}
    async logout(): Promise<void> {
      this.usable = false;
      this.emit("close");
    }
    async noop(): Promise<void> {}
  }
  return { ImapFlow: FakeImapFlow };
});

const { attachImapGuards, withSharedImapClient, closeSharedImapClients } =
  await import("../../src/main/services/inbox-net.service");

const account = {
  id: 7,
  email: "imap@example.com",
  imapHost: "imap.example.com",
  imapPort: 993,
} as Parameters<typeof withSharedImapClient>[0];

async function reset(): Promise<void> {
  await closeSharedImapClients();
  h.created.length = 0;
  h.warn.mockClear();
  h.info.mockClear();
}

beforeEach(reset);
afterEach(reset);

describe("IMAP 连接监听", () => {
  it("error 事件不抛出，并清理当前 lane", () => {
    const client = new EventEmitter() as EventEmitter & { usable: boolean };
    client.usable = false;
    const onDrop = vi.fn();
    attachImapGuards("7:sync", client as never, "imap@example.com", onDrop);

    expect(() => client.emit("error", new Error("Socket timeout"))).not.toThrow();
    expect(onDrop).toHaveBeenCalledWith("7:sync");
    expect(h.warn).toHaveBeenCalledWith("inbox.imap", expect.stringContaining("Socket timeout"));
  });

  it("close 事件不抛出，并清理当前 lane", () => {
    const client = new EventEmitter() as EventEmitter & { usable: boolean };
    const onDrop = vi.fn();
    attachImapGuards("7:interactive", client as never, "imap@example.com", onDrop);

    expect(() => client.emit("close")).not.toThrow();
    expect(onDrop).toHaveBeenCalledWith("7:interactive");
    expect(h.info).toHaveBeenCalledWith("inbox.imap", expect.stringContaining("连接已关闭"));
  });

  it("socket 超时清理后，同一 lane 再次调用会新建连接", async () => {
    const first = await withSharedImapClient(account, "pw", "interactive", async () => "first");
    expect(first).toBe("first");
    expect(h.created).toHaveLength(1);
    const oldClient = h.created[0]!;

    expect(() => oldClient.emit("error", new Error("Socket timeout"))).not.toThrow();
    await Promise.resolve();

    const second = await withSharedImapClient(account, "pw", "interactive", async () => "second");
    expect(second).toBe("second");
    expect(h.created).toHaveLength(2);
    expect(h.created[1]).not.toBe(oldClient);
  });

  it("close 清理后，同一 lane 再次调用会新建连接", async () => {
    await withSharedImapClient(account, "pw", "interactive", async () => "first");
    const oldClient = h.created[0]!;

    expect(() => oldClient.emit("close")).not.toThrow();
    await Promise.resolve();

    await withSharedImapClient(account, "pw", "interactive", async () => "second");
    expect(h.created).toHaveLength(2);
    expect(h.created[1]).not.toBe(oldClient);
  });
});

describe("IMAP 空闲周期与断线重连", () => {
  it("IDLE 周期设在阿里 5 分钟断开上限之内", async () => {
    await withSharedImapClient(account, "pw", "sync", async () => "ok");
    const maxIdleTime = h.created[0]!.options.maxIdleTime as number;
    expect(maxIdleTime).toBe(4 * 60_000);
    expect(maxIdleTime).toBeLessThan(5 * 60_000);
  });

  it("连接不可用时换新连接重试一次并返回结果", async () => {
    let calls = 0;
    const value = await withSharedImapClient(account, "pw", "interactive", async () => {
      calls++;
      if (calls === 1) throw new Error("Connection not available");
      return "retried";
    });

    expect(value).toBe("retried");
    expect(h.created).toHaveLength(2);
    expect(h.info).toHaveBeenCalledWith("inbox.imap", expect.stringContaining("换新连接重试一次"));
  });

  it("重试后仍失败只重试一次，第二次错误照常上抛", async () => {
    let calls = 0;
    await expect(withSharedImapClient(account, "pw", "interactive", async () => {
      calls++;
      throw new Error("Connection not available");
    })).rejects.toThrow("Connection not available");

    expect(calls).toBe(2);
    expect(h.created).toHaveLength(2);
  });

  it("业务错误不触发重连", async () => {
    let calls = 0;
    await expect(withSharedImapClient(account, "pw", "interactive", async () => {
      calls++;
      throw new Error("Mailbox does not exist");
    })).rejects.toThrow("Mailbox does not exist");

    expect(calls).toBe(1);
    expect(h.created).toHaveLength(1);
  });

  it("isImapConnectionLost 只把连接类错误判为可重连", async () => {
    const { isImapConnectionLost } = await import("../../src/main/services/inbox-net.service");
    expect(isImapConnectionLost(new Error("Connection not available"))).toBe(true);
    expect(isImapConnectionLost(new Error("Socket timeout"))).toBe(true);
    expect(isImapConnectionLost(new Error("ECONNRESET"))).toBe(true);
    expect(isImapConnectionLost(new Error("Mailbox does not exist"))).toBe(false);
    expect(isImapConnectionLost("Command failed")).toBe(false);
  });
});
