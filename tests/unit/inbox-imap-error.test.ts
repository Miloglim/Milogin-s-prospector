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
