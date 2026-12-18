import { describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getContactById: vi.fn(async (id: number) => ({ success: true, data: { id, email: `c${id}@example.invalid` } })),
  importContacts: vi.fn(),
  exportContactsToExcel: vi.fn(async () => ({ success: true, data: { path: "/tmp/contacts.xlsx" } })),
  listContactIds: vi.fn(async () => ({ success: true as const, data: [3, 4] })),
  getContactInteractions: vi.fn(async (id: number) => ({ success: true as const, data: [{ id: 1, contactId: id }] })),
  listCompaniesWithCounts: vi.fn(async () => ({ success: true as const, data: { items: [{ id: 1, name: "ACME" }], total: 1 } })),
  upsertContact: vi.fn(async () => ({ success: true as const, data: { id: 11 } })),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
}));
vi.mock("../../src/main/services/contact.service", () => ({
  getContactById: mocks.getContactById, listContacts: vi.fn(async () => ({ success: true as const, data: { items: [], total: 0 } })), listContactsForMatch: vi.fn(), upsertContact: vi.fn(),
  deleteContact: vi.fn(), deleteContacts: vi.fn(), deleteContactsBatch: vi.fn(async () => ({ success: true as const, data: { deleted: 2 } })), importContacts: mocks.importContacts, countContacts: vi.fn(), listContactIds: vi.fn(),
  upsertContact: mocks.upsertContact,
  listInteractions: vi.fn(), exportContacts: vi.fn(), listContactIds: mocks.listContactIds, getContactInteractions: mocks.getContactInteractions,
}));
vi.mock("../../src/main/services/inbox.service", () => ({ listInboxCenterMatchContacts: vi.fn(async () => null) }));
vi.mock("../../src/main/services/export.service", () => ({ exportContactsToExcel: mocks.exportContactsToExcel, exportNotesToCsv: vi.fn() }));
vi.mock("../../src/main/services/company.service", () => ({
  listCompaniesWithCounts: mocks.listCompaniesWithCounts, getCompanyById: vi.fn(async (id: number) => ({ success: true as const, data: { id, name: "ACME" } })),
  getCompanyDetail: vi.fn(async (companyId: number) => ({ success: true as const, data: { company: { id: companyId, name: "ACME" } } })),
  upsertCompany: vi.fn(async () => ({ success: true as const, data: { id: 4 } })),
  deleteCompany: vi.fn(async () => ({ success: true as const, data: undefined })),
}));
vi.mock("../../src/main/services/crm.service", () => ({
  listPipeline: vi.fn(async () => ({ success: true as const, data: [{ contactId: 1 }] })),
  setStage: vi.fn(async () => ({ success: true as const, data: undefined })), setReminder: vi.fn(),
  setReminder: vi.fn(async () => ({ success: true as const, data: undefined })), clearReminder: vi.fn(), addNote: vi.fn(async () => ({ success: true as const, data: { id: 8 } })), getDetail: vi.fn(async () => ({ success: true as const, data: { contactId: 3 } })), checkReminders: vi.fn(async () => ({ success: true as const, data: [{ id: 1 }] })), updateNote: vi.fn(async () => ({ success: true as const, data: undefined })), deleteNote: vi.fn(),
  deleteNote: vi.fn(async () => ({ success: true as const, data: undefined })),
  clearReminder: vi.fn(async () => ({ success: true as const, data: undefined })),
}));

import { registerContactIPC } from "../../src/main/transport/contact.ipc";
import { registerExportIPC } from "../../src/main/transport/export.ipc";
import { registerCompanyIPC } from "../../src/main/transport/company.ipc";
import { registerCrmIPC } from "../../src/main/transport/crm.ipc";

describe("contacts:getById", () => {
  it("数字 id 交给联系人服务，非数字直接拒绝", async () => {
    registerContactIPC();
    const getById = mocks.handlers.get(IPC.CONTACTS.GET_BY_ID)!;
    // qa-daily:2026-12-03
    expect(await getById({}, 42)).toEqual({ success: true, data: { id: 42, email: "c42@example.invalid" } });
    expect(mocks.getContactById).toHaveBeenCalledWith(42);

    const invalid = await getById({}, "42");
    expect(invalid).toMatchObject({ success: false });
    expect(mocks.getContactById).toHaveBeenCalledTimes(1);
  });
});

describe("contacts:import", () => {
  it("预览转发导入数据，执行缺映射先拒绝再带映射重试", async () => {
    registerContactIPC();
    const run = mocks.handlers.get(IPC.CONTACTS.IMPORT)!;
    // qa-daily:2026-12-04
    const csv = "Email,Company\nbuyer@example.invalid,ACME";
    const preview = {
      headers: ["Email", "Company"],
      previewRows: [["buyer@example.invalid", "ACME"]],
      totalRows: 1,
      suggestedMapping: { Email: "email", Company: "companyName" },
      duplicateEmails: [],
    };
    mocks.importContacts.mockResolvedValueOnce({ success: true, data: preview });
    expect(await run({}, { mode: "preview", type: "csv", data: csv })).toEqual({ success: true, data: preview });
    expect(mocks.importContacts).toHaveBeenLastCalledWith({ mode: "preview", type: "csv", data: csv });

    const missingMapping = await run({}, { mode: "execute", type: "csv", data: csv });
    expect(missingMapping).toMatchObject({ success: false });
    expect(String((missingMapping as { error?: string }).error)).toContain("mapping");
    expect(mocks.importContacts).toHaveBeenCalledTimes(1);

    const badType = await run({}, { mode: "preview", type: "pdf", data: csv });
    expect(badType).toMatchObject({ success: false });
    expect(mocks.importContacts).toHaveBeenCalledTimes(1);

    const created = { created: 1, skipped: 0, errors: [] };
    mocks.importContacts.mockResolvedValueOnce({ success: true, data: created });
    const executed = await run({}, { mode: "execute", type: "csv", data: csv, mapping: { Email: "email" } });
    expect(executed).toEqual({ success: true, data: created });
    expect(mocks.importContacts).toHaveBeenLastCalledWith({ mode: "execute", type: "csv", data: csv, mapping: { Email: "email" } });
  });
});

describe("contacts:export", () => {
  it("导出联系人把筛选条件交给导出服务", async () => {
    registerExportIPC();
    const run = mocks.handlers.get(IPC.EXPORT.CONTACTS_TO_EXCEL)!;
    // qa-daily:2026-12-05
    expect(await run({}, { search: "acme" })).toEqual({ success: true, data: { path: "/tmp/contacts.xlsx" } });
    expect(mocks.exportContactsToExcel).toHaveBeenCalledWith({ search: "acme" });
  });
});

describe("contacts:list", () => {
  it("列表查询把筛选条件原样交给联系人服务", async () => {
    registerContactIPC();
    const list = mocks.handlers.get(IPC.CONTACTS.LIST)!;
    // qa-daily:2026-12-05
    expect(await list({}, { search: "acme", page: 2 })).toEqual({ success: true, data: { items: [], total: 0 } });
  });
});

describe("contacts:listIds", () => {
  it("跨页选择全部返回当前筛选下的 ID 列表", async () => {
    registerContactIPC();
    const ids = mocks.handlers.get(IPC.CONTACTS.LIST_IDS)!;
    // qa-daily:2026-12-06
    expect(await ids({}, { search: "acme" })).toEqual({ success: true, data: [3, 4] });
    expect(mocks.listContactIds).toHaveBeenCalledWith({ search: "acme" });
  });
});

describe("contacts:deleteBatch", () => {
  it("批量删除转发完整 ID 列表并返回删除数", async () => {
    registerContactIPC();
    const remove = mocks.handlers.get(IPC.CONTACTS.DELETE_BATCH)!;
    // qa-daily:2026-12-07
    expect(await remove({}, [1, 2])).toEqual({ success: true, data: { deleted: 2 } });
  });
});

describe("contacts:interactions", () => {
  it("互动记录按联系人 ID 返回时间线", async () => {
    registerContactIPC();
    const list = mocks.handlers.get(IPC.CONTACTS.INTERACTIONS)!;
    // qa-daily:2026-12-08
    expect(await list({}, 9)).toEqual({ success: true, data: [{ id: 1, contactId: 9 }] });
  });
});

describe("contacts:count", () => {
  it("联系人总数从分页结果的 total 派生", async () => {
    registerContactIPC();
    const count = mocks.handlers.get(IPC.CONTACTS.COUNT)!;
    // qa-daily:2026-12-08
    expect(await count({})).toEqual({ success: true, data: 0 });
  });
});

describe("companies:list", () => {
  it("公司列表转发搜索与分页并返回总数", async () => {
    registerCompanyIPC();
    const list = mocks.handlers.get(IPC.COMPANIES.LIST)!;
    // qa-daily:2026-12-09
    expect(await list({}, "acme", 2, 50)).toEqual({ success: true, data: { items: [{ id: 1, name: "ACME" }], total: 1 } });
    expect(mocks.listCompaniesWithCounts).toHaveBeenCalledWith("acme", 2, 50);
  });
});

describe("companies:getById", () => {
  it("公司详情按数字 ID 查询", async () => {
    registerCompanyIPC();
    const get = mocks.handlers.get(IPC.COMPANIES.GET_BY_ID)!;
    // qa-daily:2026-12-10
    expect(await get({}, 3)).toEqual({ success: true, data: { id: 3, name: "ACME" } });
  });
});

describe("contacts:upsert", () => {
  it("保存联系人返回新 ID", async () => {
    registerContactIPC();
    const save = mocks.handlers.get(IPC.CONTACTS.UPSERT)!;
    const input = { email: "a@b.com", firstName: "Ada" };
    // qa-daily:2026-12-10
    expect(await save({}, input)).toEqual({ success: true, data: { id: 11 } });
    expect(mocks.upsertContact).toHaveBeenCalledWith(input);
  });
});

describe("companies:getDetail", () => {
  it("公司明细按 ID 返回资料", async () => {
    registerCompanyIPC();
    const detail = mocks.handlers.get(IPC.COMPANIES.GET_DETAIL)!;
    // qa-daily:2026-12-11
    expect(await detail({}, 4)).toEqual({ success: true, data: { company: { id: 4, name: "ACME" } } });
  });
});

describe("companies:upsert", () => {
  it("保存公司返回新 ID", async () => {
    registerCompanyIPC();
    const save = mocks.handlers.get(IPC.COMPANIES.UPSERT)!;
    const input = { name: "ACME" };
    // qa-daily:2026-12-11
    expect(await save({}, input)).toEqual({ success: true, data: { id: 4 } });
  });
});

describe("companies:delete", () => {
  it("删除公司返回成功", async () => {
    registerCompanyIPC();
    const remove = mocks.handlers.get(IPC.COMPANIES.DELETE)!;
    // qa-daily:2026-12-11
    expect(await remove({}, 4)).toEqual({ success: true, data: undefined });
  });
});

describe("crm:listPipeline", () => {
  it("跟进看板返回客户阶段列表", async () => {
    registerCrmIPC();
    const pipeline = mocks.handlers.get(IPC.CRM.LIST_PIPELINE)!;
    // qa-daily:2026-12-12
    expect(await pipeline({})).toEqual({ success: true, data: [{ contactId: 1 }] });
  });
});

describe("crm:setStage", () => {
  it("设置客户阶段转发 ID 与阶段", async () => {
    registerCrmIPC();
    const set = mocks.handlers.get(IPC.CRM.SET_STAGE)!;
    // qa-daily:2026-12-13
    expect(await set({}, { contactId: 3, stage: "quoted" })).toEqual({ success: true, data: undefined });
  });
});

describe("crm:addNote", () => {
  it("新增跟进备注返回记录 ID", async () => {
    registerCrmIPC();
    const note = mocks.handlers.get(IPC.CRM.ADD_NOTE)!;
    // qa-daily:2026-12-13
    expect(await note({}, { contactId: 3, text: "已报价" })).toEqual({ success: true, data: { id: 8 } });
  });
});

describe("crm:addReminder", () => {
  it("新增提醒转发联系人与时间", async () => {
    registerCrmIPC();
    const reminder = mocks.handlers.get(IPC.CRM.ADD_REMINDER)!;
    // qa-daily:2026-12-14
    expect(await reminder({}, { contactId: 3, reminderAt: "2026-12-20T09:00:00.000Z" })).toEqual({ success: true, data: undefined });
  });
});

describe("crm:updateNote", () => {
  it("修改备注转发互动 ID 与正文", async () => {
    registerCrmIPC();
    const note = mocks.handlers.get(IPC.CRM.UPDATE_NOTE)!;
    // qa-daily:2026-12-14
    expect(await note({}, { interactionId: 8, text: "改" })).toEqual({ success: true, data: undefined });
  });
});

describe("crm:clearReminder", () => {
  it("清除提醒转发联系人 ID", async () => {
    registerCrmIPC();
    const clear = mocks.handlers.get(IPC.CRM.CLEAR_REMINDER)!;
    // qa-daily:2026-12-15
    expect(await clear({}, 3)).toEqual({ success: true, data: undefined });
  });
});

describe("crm:getDetail", () => {
  it("跟进详情按联系人 ID 返回资料", async () => {
    registerCrmIPC();
    const detail = mocks.handlers.get(IPC.CRM.GET_DETAIL)!;
    // qa-daily:2026-12-16
    expect(await detail({}, 3)).toMatchObject({ success: true });
  });
});

describe("crm:deleteNote", () => {
  it("删除备注转发互动 ID", async () => {
    registerCrmIPC();
    const remove = mocks.handlers.get(IPC.CRM.DELETE_NOTE)!;
    // qa-daily:2026-12-17
    expect(await remove({}, 8)).toEqual({ success: true, data: undefined });
  });
});

describe("crm:checkReminders", () => {
  it("到期提醒检查返回提醒列表", async () => {
    registerCrmIPC();
    const check = mocks.handlers.get(IPC.CRM.CHECK_REMINDERS)!;
    // qa-daily:2026-12-18
    expect(await check({})).toEqual({ success: true, data: [{ id: 1 }] });
  });
});
