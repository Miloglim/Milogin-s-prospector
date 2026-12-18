import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  deleteAccount: vi.fn(async () => ({ success: true as const, data: undefined })),
  validateAccount: vi.fn(async (id: number) => ({ success: true, data: { id, ok: true } })),
  resetSendCircuit: vi.fn(() => ({ success: true as const, data: undefined })),
  pushCircuitChanged: vi.fn(),
  exportContactsToExcel: vi.fn(async () => ({ success: true as const, data: { path: "/tmp/contacts.xlsx" } })),
  exportNotesToCsv: vi.fn(async () => ({ success: true as const, data: { path: "/tmp/notes.csv" } })),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
}));
vi.mock("../../src/main/services/account.service", () => ({
  listAccounts: vi.fn(async () => ({ success: true as const, data: [{ id: 1, email: "sales@example.invalid" }] })), upsertAccount: vi.fn(async () => ({ success: true as const, data: { id: 2, email: "new@example.invalid" } })), deleteAccount: mocks.deleteAccount, validateAccount: mocks.validateAccount,
}));
vi.mock("../../src/main/services/sender-block.service", () => ({ resetSendCircuit: mocks.resetSendCircuit }));
vi.mock("../../src/main/services/send.service", () => ({ pushCircuitChanged: mocks.pushCircuitChanged }));
vi.mock("../../src/main/services/inbox.service", () => ({ refreshInbox: vi.fn(async () => undefined) }));
vi.mock("../../src/main/services/export.service", () => ({ exportContactsToExcel: mocks.exportContactsToExcel, exportNotesToCsv: mocks.exportNotesToCsv }));
vi.mock("../../src/main/updater", () => ({ checkForUpdate: vi.fn(async () => ({ success: true, data: { available: false } })), downloadUpdate: vi.fn(), installUpdate: vi.fn(), getUpdateState: vi.fn(), previewUpdateState: vi.fn(() => ({ phase: "downloading" })) }));

import { registerAccountIPC } from "../../src/main/transport/account.ipc";
import { registerExportIPC } from "../../src/main/transport/export.ipc";
import { registerSystemRestartIPC } from "../../src/main/transport/system.ipc";
import { registerUpdateIPC } from "../../src/main/transport/update.ipc";

describe("accounts:validate", () => {
  it("有效 id 触发账号校验，非法 id 不碰服务", async () => {
    registerAccountIPC();
    const validate = mocks.handlers.get(IPC.ACCOUNTS.VALIDATE)!;
    // qa-daily:2026-12-03
    expect(await validate({}, 7)).toEqual({ success: true, data: { id: 7, ok: true } });
    expect(mocks.validateAccount).toHaveBeenCalledWith(7);

    const invalid = await validate({}, 0);
    expect(invalid).toMatchObject({ success: false });
    expect(mocks.validateAccount).toHaveBeenCalledTimes(1);
  });

  it("非法 ID 不调用账号校验", async () => {
    registerAccountIPC();
    const validate = mocks.handlers.get(IPC.ACCOUNTS.VALIDATE)!;
    mocks.validateAccount.mockClear();
    // qa-daily:2026-12-16
    expect(await validate({}, null)).toMatchObject({ success: false });
    expect(mocks.validateAccount).not.toHaveBeenCalled();
  });

  it("字符串 ID 同样不触达账号校验", async () => {
    registerAccountIPC();
    const validate = mocks.handlers.get(IPC.ACCOUNTS.VALIDATE)!;
    mocks.validateAccount.mockClear();
    // qa-daily:2026-12-17
    expect(await validate({}, "5")).toMatchObject({ success: false });
    expect(mocks.validateAccount).not.toHaveBeenCalled();
  });
});

describe("accounts:delete", () => {
  it("合法 id 交给删除服务，非法 id 不触发删除", async () => {
    registerAccountIPC();
    const remove = mocks.handlers.get(IPC.ACCOUNTS.DELETE)!;
    // qa-daily:2026-12-04
    expect(await remove({}, 12)).toEqual({ success: true, data: undefined });
    expect(mocks.deleteAccount).toHaveBeenCalledWith(12);

    for (const bad of [0, -3, 2.5, "12", null]) {
      expect(await remove({}, bad)).toMatchObject({ success: false });
    }
    expect(mocks.deleteAccount).toHaveBeenCalledTimes(1);
  });
});

describe("accounts:resetCircuit", () => {
  it("解除熔断后立即播报状态变化", async () => {
    registerAccountIPC();
    const reset = mocks.handlers.get(IPC.ACCOUNTS.RESET_CIRCUIT)!;
    // qa-daily:2026-12-05
    expect(await reset({}, 5)).toEqual({ success: true, data: undefined });
    expect(mocks.resetSendCircuit).toHaveBeenCalledWith(5);
    expect(mocks.pushCircuitChanged).toHaveBeenCalledWith({ accountId: 5, reason: "reset" });
  });

  it("非法账号 ID 不解除熔断", async () => {
    registerAccountIPC();
    const reset = mocks.handlers.get(IPC.ACCOUNTS.RESET_CIRCUIT)!;
    mocks.resetSendCircuit.mockClear();
    // qa-daily:2026-12-12
    expect(await reset({}, 0)).toMatchObject({ success: false });
    expect(mocks.resetSendCircuit).not.toHaveBeenCalled();
  });
});

describe("export:contactsToExcel", () => {
  it("联系人导出返回文件路径并透传筛选条件", async () => {
    registerExportIPC();
    const run = mocks.handlers.get(IPC.EXPORT.CONTACTS_TO_EXCEL)!;
    // qa-daily:2026-12-06
    expect(await run({}, { search: "acme" })).toEqual({ success: true, data: { path: "/tmp/contacts.xlsx" } });
    expect(mocks.exportContactsToExcel).toHaveBeenCalledWith({ search: "acme" });
  });
});

describe("export:notesToCsv", () => {
  it("备注导出返回 CSV 文件路径", async () => {
    registerExportIPC();
    const run = mocks.handlers.get(IPC.EXPORT.NOTES_TO_CSV)!;
    // qa-daily:2026-12-07
    expect(await run({})).toEqual({ success: true, data: { path: "/tmp/notes.csv" } });
  });
});

describe("accounts:list", () => {
  it("账号列表返回邮箱和 ID", async () => {
    registerAccountIPC();
    const list = mocks.handlers.get(IPC.ACCOUNTS.LIST)!;
    // qa-daily:2026-12-09
    expect(await list({})).toEqual({ success: true, data: [{ id: 1, email: "sales@example.invalid" }] });
  });
});

describe("accounts:upsert", () => {
  it("缺少发信服务器时直接拒绝", async () => {
    registerAccountIPC();
    const save = mocks.handlers.get(IPC.ACCOUNTS.UPSERT)!;
    // qa-daily:2026-12-10
    expect(await save({}, { email: "a@b.com" })).toMatchObject({ success: false });
  });

  it("邮箱和发信服务器齐全时保存账号", async () => {
    registerAccountIPC();
    const save = mocks.handlers.get(IPC.ACCOUNTS.UPSERT)!;
    const input = { email: "new@example.invalid", smtpHost: "smtp.example.invalid" };
    // qa-daily:2026-12-11
    expect(await save({}, input)).toEqual({ success: true, data: { id: 2, email: "new@example.invalid" } });
  });

  it("缺邮箱时直接拒绝", async () => {
    registerAccountIPC();
    const save = mocks.handlers.get(IPC.ACCOUNTS.UPSERT)!;
    // qa-daily:2026-12-18
    expect(await save({}, { smtpHost: "smtp.example.invalid" })).toMatchObject({ success: false });
  });
});

describe("system:restartConfirm", () => {
  it("重启确认把布尔值交给受控回调", async () => {
    const confirm = vi.fn();
    registerSystemRestartIPC(confirm);
    const restart = mocks.handlers.get(IPC.SYSTEM.RESTART_CONFIRM)!;
    // qa-daily:2026-12-13
    expect(await restart({}, true)).toEqual({ success: true, data: undefined });
    expect(confirm).toHaveBeenCalledWith(true);
  });
});

describe("update:check", () => {
  it("更新检查返回可用状态", async () => {
    registerUpdateIPC();
    const check = mocks.handlers.get(IPC.UPDATE.CHECK)!;
    // qa-daily:2026-12-14
    expect(await check({})).toEqual({ success: true, data: { available: false } });
  });
});

describe("update:preview", () => {
  it("更新阶段预览返回状态", async () => {
    registerUpdateIPC();
    const preview = mocks.handlers.get(IPC.UPDATE.PREVIEW)!;
    // qa-daily:2026-12-15
    expect(await preview({}, "downloading")).toEqual({ phase: "downloading" });
  });
});
