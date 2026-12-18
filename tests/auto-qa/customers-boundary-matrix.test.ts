import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../src/main/contract";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getContactById: vi.fn(async (id: number) => ({ success: true, data: { id } })),
  upsertContact: vi.fn(async () => ({ success: true, data: { id: 1 } })),
  deleteContact: vi.fn(async () => ({ success: true, data: undefined })),
  deleteContactsBatch: vi.fn(async () => ({ success: true, data: { deleted: 2 } })),
  getContactInteractions: vi.fn(async () => ({ success: true, data: [] })),
  importContacts: vi.fn(async () => ({ success: true, data: { totalRows: 1 } })),
  getCompanyById: vi.fn(async (id: number) => ({ success: true, data: { id } })),
  listCompaniesWithCounts: vi.fn(async () => ({ success: true, data: { items: [], total: 0 } })),
  getCompanyDetail: vi.fn(async (companyId: number) => ({ success: true, data: { companyId } })),
  upsertCompany: vi.fn(async () => ({ success: true, data: { id: 1 } })),
  deleteCompany: vi.fn(async () => ({ success: true, data: undefined })),
  listPipeline: vi.fn(async () => ({ success: true, data: [] })),
  setStage: vi.fn(async () => ({ success: true, data: undefined })),
  setReminder: vi.fn(async () => ({ success: true, data: undefined })),
  clearReminder: vi.fn(async () => ({ success: true, data: undefined })),
  addNote: vi.fn(async () => ({ success: true, data: { id: 3 } })),
  getDetail: vi.fn(async () => ({ success: true, data: { contactId: 1 } })),
  checkReminders: vi.fn(async () => ({ success: true, data: [] })),
  updateNote: vi.fn(async () => ({ success: true, data: undefined })),
  deleteNote: vi.fn(async () => ({ success: true, data: undefined })),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); }, removeHandler: vi.fn() },
}));
vi.mock("../../src/main/logger", () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../src/main/services/contact.service", () => ({
  getContactById: mocks.getContactById, upsertContact: mocks.upsertContact, deleteContact: mocks.deleteContact,
  deleteContactsBatch: mocks.deleteContactsBatch, getContactInteractions: mocks.getContactInteractions,
  importContacts: mocks.importContacts, listContacts: vi.fn(async () => ({ success: true, data: { items: [], total: 0 } })),
  listContactsForMatch: vi.fn(async () => []), listContactIds: vi.fn(async () => []), exportContacts: vi.fn(),
}));
vi.mock("../../src/main/services/inbox.service", () => ({ listInboxCenterMatchContacts: vi.fn(async () => null) }));
vi.mock("../../src/main/services/company.service", () => ({
  getCompanyById: mocks.getCompanyById, listCompaniesWithCounts: mocks.listCompaniesWithCounts,
  getCompanyDetail: mocks.getCompanyDetail, upsertCompany: mocks.upsertCompany, deleteCompany: mocks.deleteCompany,
}));
vi.mock("../../src/main/services/crm.service", () => ({
  listPipeline: mocks.listPipeline, setStage: mocks.setStage, setReminder: mocks.setReminder,
  clearReminder: mocks.clearReminder, addNote: mocks.addNote, getDetail: mocks.getDetail,
  checkReminders: mocks.checkReminders, updateNote: mocks.updateNote, deleteNote: mocks.deleteNote,
}));

import { registerContactIPC } from "../../src/main/transport/contact.ipc";
import { registerCompanyIPC } from "../../src/main/transport/company.ipc";
import { registerCrmIPC } from "../../src/main/transport/crm.ipc";

const handler = (channel: string) => mocks.handlers.get(channel)!;

const writes = () => [
  mocks.upsertContact, mocks.deleteContact, mocks.deleteContactsBatch, mocks.importContacts,
  mocks.upsertCompany, mocks.deleteCompany, mocks.setStage, mocks.setReminder, mocks.clearReminder,
  mocks.addNote, mocks.updateNote, mocks.deleteNote,
];

describe("customers 参数边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerContactIPC();
    registerCompanyIPC();
    registerCrmIPC();
  });

  const cases: Array<[string, string, string, unknown]> = [
    [IPC.CONTACTS.GET_BY_ID, "联系人详情 id 非数字", "id 必须是数字", "5"],
    [IPC.CONTACTS.UPSERT, "联系人缺邮箱", "email 必填", {}],
    [IPC.CONTACTS.DELETE, "联系人 id 为 0", "无效的 id", 0],
    [IPC.CONTACTS.DELETE_BATCH, "批量删除空列表", "ids 不能为空", []],
    [IPC.CONTACTS.DELETE_BATCH, "批量删除非数组", "ids 不能为空", "1,2"],
    [IPC.CONTACTS.INTERACTIONS, "互动记录 id 为 0", "无效的 id", 0],
    [IPC.CONTACTS.IMPORT, "导入模式非法", "mode 必填", { mode: "merge", type: "csv", data: "a" }],
    [IPC.CONTACTS.IMPORT, "导入类型非法", "type 和 data 必填", { mode: "preview", type: "pdf", data: "a" }],
    [IPC.CONTACTS.IMPORT, "执行导入缺映射", "mapping 必填", { mode: "execute", type: "csv", data: "Email\na@b.com" }],
    [IPC.COMPANIES.GET_BY_ID, "公司详情 id 非数字", "id 必须是数字", "1"],
    [IPC.COMPANIES.GET_DETAIL, "公司明细缺 ID", "companyId 必填", 0],
    [IPC.COMPANIES.UPSERT, "公司缺名称", "name 必填", {}],
    [IPC.COMPANIES.DELETE, "公司 id 为 0", "无效的 id", 0],
    [IPC.CRM.SET_STAGE, "阶段缺客户 ID", "contactId 和 stage 必填", { stage: "cold" }],
    [IPC.CRM.ADD_REMINDER, "提醒缺时间", "contactId 和 reminderAt 必填", { contactId: 1 }],
    [IPC.CRM.CLEAR_REMINDER, "清除提醒缺 ID", "contactId 必填", 0],
    [IPC.CRM.ADD_NOTE, "跟进备注缺内容", "contactId 和 text 必填", { contactId: 1 }],
    [IPC.CRM.GET_DETAIL, "跟进详情缺 ID", "contactId 必填", 0],
    [IPC.CRM.UPDATE_NOTE, "修改备注缺 ID", "interactionId 和 text 必填", { text: "改" }],
    [IPC.CRM.DELETE_NOTE, "删除备注缺 ID", "interactionId 必填", 0],
  ];

  it.each(cases)("%s %s 返回失败且不写业务表", async (channel, _name, fragment, payload) => {
    const result = await handler(channel)({}, payload) as { success?: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain(fragment);
    for (const write of writes()) expect(write).not.toHaveBeenCalled();
  });
});

describe("customers 路由转发", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerContactIPC();
    registerCompanyIPC();
    registerCrmIPC();
  });

  it("联系人详情按数字 id 查询", async () => {
    await handler(IPC.CONTACTS.GET_BY_ID)({}, 7);
    expect(mocks.getContactById).toHaveBeenCalledWith(7);
  });

  it("联系人保存原样转发输入", async () => {
    const input = { email: "a@b.com", firstName: "A" };
    await handler(IPC.CONTACTS.UPSERT)({}, input);
    expect(mocks.upsertContact).toHaveBeenCalledWith(input);
  });

  it("联系人删除按 id 转发", async () => {
    await handler(IPC.CONTACTS.DELETE)({}, 7);
    expect(mocks.deleteContact).toHaveBeenCalledWith(7);
  });

  it("联系人批量删除转发完整列表", async () => {
    await handler(IPC.CONTACTS.DELETE_BATCH)({}, [1, 2]);
    expect(mocks.deleteContactsBatch).toHaveBeenCalledWith([1, 2]);
  });

  it("互动记录按联系人 id 查询", async () => {
    await handler(IPC.CONTACTS.INTERACTIONS)({}, 7);
    expect(mocks.getContactInteractions).toHaveBeenCalledWith(7);
  });

  it("导入预览只转发 mode/type/data", async () => {
    await handler(IPC.CONTACTS.IMPORT)({}, { mode: "preview", type: "csv", data: "Email\na@b.com", mapping: { Email: "email" } });
    expect(mocks.importContacts).toHaveBeenCalledWith({ mode: "preview", type: "csv", data: "Email\na@b.com" });
  });

  it("执行导入带上字段映射", async () => {
    const mapping = { Email: "email" };
    await handler(IPC.CONTACTS.IMPORT)({}, { mode: "execute", type: "csv", data: "Email\na@b.com", mapping });
    expect(mocks.importContacts).toHaveBeenCalledWith({ mode: "execute", type: "csv", data: "Email\na@b.com", mapping });
  });

  it("公司列表转发搜索与分页", async () => {
    await handler(IPC.COMPANIES.LIST)({}, "acme", 2, 50);
    expect(mocks.listCompaniesWithCounts).toHaveBeenCalledWith("acme", 2, 50);
  });

  it("公司明细按 id 查询", async () => {
    await handler(IPC.COMPANIES.GET_DETAIL)({}, 7);
    expect(mocks.getCompanyDetail).toHaveBeenCalledWith(7);
  });

  it("公司保存原样转发输入", async () => {
    const input = { name: "ACME" };
    await handler(IPC.COMPANIES.UPSERT)({}, input);
    expect(mocks.upsertCompany).toHaveBeenCalledWith(input);
  });

  it("公司删除按 id 转发", async () => {
    await handler(IPC.COMPANIES.DELETE)({}, 7);
    expect(mocks.deleteCompany).toHaveBeenCalledWith(7);
  });

  it("设置客户阶段转发 id 与阶段", async () => {
    await handler(IPC.CRM.SET_STAGE)({}, { contactId: 3, stage: "quoted" });
    expect(mocks.setStage).toHaveBeenCalledWith(3, "quoted");
  });

  it("添加提醒转发时间与备注", async () => {
    await handler(IPC.CRM.ADD_REMINDER)({}, { contactId: 3, reminderAt: "2026-12-10T09:00:00.000Z", note: "回访" });
    expect(mocks.setReminder).toHaveBeenCalledWith(3, "2026-12-10T09:00:00.000Z", "回访");
  });

  it("清除提醒转发联系人 id", async () => {
    await handler(IPC.CRM.CLEAR_REMINDER)({}, 3);
    expect(mocks.clearReminder).toHaveBeenCalledWith(3);
  });

  it("添加跟进备注转发正文", async () => {
    await handler(IPC.CRM.ADD_NOTE)({}, { contactId: 3, text: "已报价" });
    expect(mocks.addNote).toHaveBeenCalledWith(3, "已报价");
  });

  it("跟进详情按联系人 id 查询", async () => {
    await handler(IPC.CRM.GET_DETAIL)({}, 3);
    expect(mocks.getDetail).toHaveBeenCalledWith(3);
  });

  it("修改备注转发互动 id 与正文", async () => {
    await handler(IPC.CRM.UPDATE_NOTE)({}, { interactionId: 9, text: "改" });
    expect(mocks.updateNote).toHaveBeenCalledWith(9, "改");
  });

  it("删除备注转发互动 id", async () => {
    await handler(IPC.CRM.DELETE_NOTE)({}, 9);
    expect(mocks.deleteNote).toHaveBeenCalledWith(9);
  });

  it("跟进看板直接调用服务", async () => {
    await handler(IPC.CRM.LIST_PIPELINE)({});
    expect(mocks.listPipeline).toHaveBeenCalledTimes(1);
  });

  it("到期提醒检查直接调用服务", async () => {
    await handler(IPC.CRM.CHECK_REMINDERS)({});
    expect(mocks.checkReminders).toHaveBeenCalledTimes(1);
  });
});
