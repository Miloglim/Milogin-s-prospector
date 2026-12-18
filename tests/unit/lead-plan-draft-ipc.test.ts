import { describe, expect, it, vi } from 'vitest';
import { IPC } from '../../src/main/contract';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  generate: vi.fn(async () => ({ success: true as const, data: 'SUBJECT: Hello {{company}}\n\nHi {{firstName}}, welcome to {{country}}.' })),
  resolve: vi.fn(() => ({ success: true as const, data: [
    { language: 'ES', companyName: 'Acme', country: 'Chile' },
    { language: 'ES', companyName: 'Beta', country: 'Peru' },
  ] })),
}));

vi.mock('electron', () => ({ ipcMain: {
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => { mocks.handlers.set(channel, handler); },
  removeHandler: vi.fn((channel: string) => { mocks.handlers.delete(channel); }),
} }));
vi.mock('../../src/main/services/lead-plan.service', () => ({ buildLeadPlan: vi.fn() }));
vi.mock('../../src/main/services/ai.service', () => ({ generateGroupEmailDraft: mocks.generate }));
vi.mock('../../src/main/services/center-send.service', () => ({ resolveCenterSendContacts: mocks.resolve }));
vi.mock('../../src/main/transport/online-crm.ipc', () => ({ getOnlineCrmAdapter: () => ({ request: vi.fn(async () => ({ ok: false })) }) }));
vi.mock('../../src/main/logger', () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { registerLeadPlanIPC } from '../../src/main/transport/lead-plan.ipc';

describe('leadPlan:draft', () => {
  it('parses a subject/body template from authorized contacts', async () => {
    registerLeadPlanIPC();
    const draft = mocks.handlers.get(IPC.LEAD_PLAN.draft)!;
    const refs = [
      { contactId: 7, customerId: 'customer-7' },
      { contactId: 8, customerId: 'customer-8' },
    ];
    expect(await draft({}, { refs })).toEqual({
      success: true,
      data: { subject: 'Hello {{company}}', body: 'Hi {{firstName}}, welcome to {{country}}.', language: 'ES', sampleCount: 2 },
    });
    expect(mocks.resolve).toHaveBeenCalledWith(refs);
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ language: 'ES', companies: ['Acme', 'Beta'], countries: ['Chile', 'Peru'], count: 2 }));
  });

  it('rejects missing refs without calling the model', async () => {
    registerLeadPlanIPC();
    const draft = mocks.handlers.get(IPC.LEAD_PLAN.draft)!;
    mocks.generate.mockClear();
    expect(await draft({}, { refs: [] })).toMatchObject({ success: false });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('rejects a model draft that drops merge variables', async () => {
    registerLeadPlanIPC();
    const draft = mocks.handlers.get(IPC.LEAD_PLAN.draft)!;
    mocks.generate.mockResolvedValueOnce({ success: true, data: 'SUBJECT: Hello\n\nHi there.' });
    expect(await draft({}, { refs: [{ contactId: 7, customerId: 'customer-7' }] })).toMatchObject({
      success: false,
      error: 'AI 返回的开发信缺少合并变量，请重试',
    });
  });
});
