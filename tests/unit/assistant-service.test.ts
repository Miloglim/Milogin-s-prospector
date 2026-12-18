import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true },
  lastCheckedAt: null as string | null,
  reminders: [] as Array<Record<string, unknown>>,
  aiConfigured: false,
  chatCalls: 0,
  markCalls: [] as Array<{ status: string; error: string | null }>,
  saveSources: [] as string[],
}));

vi.mock('../../src/main/db', () => ({
  getRawDb: () => ({
    prepare: (sql: string) => ({
      all: () => sql.includes('FROM inbox_quote_cards') ? []
        : sql.includes('FROM inbox_messages WHERE received_at>=') ? [{
          id: 1, fromEmail: 'buyer@example.test', toList: '', subject: 'RFQ', receivedAt: '2026-11-18T09:00:00Z', classification: 'replied',
        }]
          : [{
            messageId: 1, priority: 'urgent', summary: '客户在等报价', nextAction: '回复客户',
            dueHint: null, updatedAt: '2026-11-18T09:00:00Z', subject: 'RFQ', fromName: 'Buyer', fromEmail: 'buyer@example.test',
          }],
    }),
  }),
}));

vi.mock('../../src/main/core/assistant-storage', () => ({
  assistantSettings: () => state.settings,
  assistantState: () => ({ lastCheckedAt: state.lastCheckedAt, lastError: null }),
  listAssistantReminders: () => state.reminders,
  saveAssistantReminders: (items: Array<Record<string, unknown>>, source: string) => {
    state.reminders = items.map((item, index) => ({ ...item, source, reminderId: state.reminders[index]?.reminderId ?? `r-${index}` }));
    state.saveSources.push(source);
    return state.reminders;
  },
  markAssistantRun: (status: string, error: string | null) => { state.markCalls.push({ status, error }); state.lastCheckedAt = '2026-11-18T10:00:00Z'; },
  dismissAssistantReminder: () => undefined,
}));

vi.mock('../../src/main/services/ai.service', () => ({
  isAiConfigured: () => state.aiConfigured,
  chatJson: async () => {
    state.chatCalls++;
    return { success: true, data: { items: [{ id: 'mail-1', title: '客户催报价', detail: '尽快回复' }] } };
  },
}));

vi.mock('../../src/main/services/sales-workflow-client.service', () => ({ salesWorkflowClient: () => null }));
vi.mock('../../src/main/services/campaign.service', () => ({
  hasActiveDevelopmentTask: () => false,
  activeDevelopmentContactIds: () => new Set<number>(),
}));

import { createAssistantService } from '../../src/main/services/assistant-check.service';

describe('assistant service refresh modes', () => {
  beforeEach(() => {
    state.settings = { enabled: true, intervalMinutes: 60, checks: { mail: true, task: false, quoteReview: false, stalled: false }, systemNotifications: true };
    state.lastCheckedAt = '2026-11-18T09:30:00Z';
    state.reminders = [];
    state.aiConfigured = true;
    state.chatCalls = 0;
    state.markCalls = [];
    state.saveSources = [];
  });

  it('refreshes source changes with rules before the model interval is due', async () => {
    const service = createAssistantService({ now: () => Date.parse('2026-11-18T10:00:00Z') });
    const result = await service.wake();
    expect(result.ran).toBe(true);
    expect(state.chatCalls).toBe(0);
    expect(state.markCalls).toEqual([]);
    expect(state.reminders[0]).toMatchObject({ title: '客户在等回复：Buyer' });
    expect(state.saveSources).toEqual(['rule']);
  });

  it('uses the model when a source wake crosses the configured interval', async () => {
    state.lastCheckedAt = '2026-11-18T08:00:00Z';
    const service = createAssistantService({ now: () => Date.parse('2026-11-18T10:00:00Z') });
    const result = await service.wake();
    expect(result.ran).toBe(true);
    expect(state.chatCalls).toBe(1);
    expect(state.markCalls).toEqual([{ status: 'ai', error: null }]);
    expect(state.reminders[0]).toMatchObject({ title: '客户催报价' });
    expect(state.saveSources).toEqual(['ai']);
  });

  it('does not run the normal schedule before it is due', async () => {
    const service = createAssistantService({ now: () => Date.parse('2026-11-18T10:00:00Z') });
    expect(await service.run(false)).toMatchObject({ ran: false });
    expect(state.chatCalls).toBe(0);
  });

  it('does not report an unchanged source refresh as an update', async () => {
    state.reminders = [{
      reminderId: 'existing', kind: 'mail', title: '客户在等回复：Buyer', detail: '回复客户', target: 'inbox:1', priority: 1, source: 'rule',
      facts: { messageId: 1, senderEmail: 'buyer@example.test', customerName: 'Buyer', subject: 'RFQ', waitedHours: null, receivedAt: null, lastAction: '回复客户', analysis: '客户在等报价\n回复客户', mailExcerpt: null },
    }];
    const service = createAssistantService({ now: () => Date.parse('2026-11-18T10:00:00Z') });
    expect(await service.wake()).toMatchObject({ ran: false });
    expect(state.chatCalls).toBe(0);
  });

  it('keeps previous reminders when an enabled center source fails', async () => {
    state.settings = { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true };
    state.lastCheckedAt = '2026-11-18T08:00:00Z';
    state.reminders = [{ reminderId: 'existing', kind: 'mail', title: '保留', detail: '旧提醒', target: 'inbox:1', priority: 1, source: 'rule' }];
    const request = vi.fn(async () => ({ ok: false, error: { code: 'UNAVAILABLE', message: 'center down' } }));
    const service = createAssistantService({ port: { request } as never, now: () => Date.parse('2026-11-18T10:00:00Z') });
    await service.wake();
    expect(state.saveSources).toEqual([]);
    expect(state.markCalls).toEqual([{ status: 'failed', error: '部分提醒来源暂不可用，已保留上次提醒' }]);
  });

  it('builds a follow-up task card plan and customer profile from sales cases', async () => {
    const request = vi.fn(async (_method: string, path: string) => {
      if (path.startsWith('/api/crm/tasks')) return { ok: true, data: { items: [], total: 0 } };
      if (path.startsWith('/api/crm/quote-cases/reviews')) return { ok: true, data: { items: [], total: 0 } };
      if (path.startsWith('/api/crm/sales-cases')) return { ok: true, data: [{
        caseId: 'case-1', customerId: 'customer-1', contactId: 7, ownerUserId: 'u1', state: 'active', source: 'assignment_accept',
        verifiedAt: null, latestMessageKey: null, latestSummary: '上次报价后客户没有回复', nextAction: '重启跟进',
        nextActionAt: null, stopReason: null, version: 1, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      }] };
      if (path.startsWith('/api/crm/contacts')) return { ok: true, data: { items: [{
        contactId: 7, customerId: 'customer-1', companyName: 'Customer One', email: 'buyer@example.test', country: 'Italy', language: 'EN',
        sourceDetail: '管理员分配', source: 'import', contactVersion: 1, customerVersion: 1, touchStatus: 'uncontacted',
        createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', lastFollowupAt: null,
      }], total: 1 } };
      return { ok: true, data: [] };
    });
    const service = createAssistantService({ port: { request } as never, now: () => Date.parse('2026-12-14T10:00:00Z') });
    const followup = (await service.queue()).find(item => item.kind === 'followup');
    expect(followup?.facts).toMatchObject({
      total: 1,
      plan: {
        channel: '邮件', stage: '重启跟进', language: 'EN', recipients: 1,
        pacing: {
          jitterMinSeconds: 20, jitterMaxSeconds: 40, minimumAverageIntervalSeconds: 30,
          globalHourlyHard: 120, accountHourly: 80, domainHourly: 20,
        },
      },
      distribution: {
        countries: [{ label: 'Italy', count: 1 }],
        languages: [{ label: 'EN', count: 1 }],
        methods: [{ label: '管理员分配', count: 1 }],
      },
    });
    expect(followup?.facts?.decisionBasis?.join(' ')).toContain('1 个客户有可用邮箱');
  });

  it('routes task cards to the source inbox message instead of customer detail', async () => {
    const request = vi.fn(async (_method: string, path: string) => {
      if (path.startsWith('/api/crm/tasks')) return { ok: true, data: { items: [{
        taskId: 'task-101', customerId: 'customer-101', sourceContactId: 7, status: 'open', sourceMessageKey: 'center-message-101',
        version: 1, title: '处理 RFQ', dueAt: '2026-12-14T09:00:00.000Z', createdAt: '2026-12-13T01:00:00.000Z',
      }], total: 1 } };
      if (path.startsWith('/api/crm/quote-cases/reviews')) return { ok: true, data: { items: [], total: 0 } };
      if (path.startsWith('/api/crm/sales-cases')) return { ok: true, data: [] };
      if (path.startsWith('/api/crm/contacts')) return { ok: true, data: { items: [], total: 0 } };
      return { ok: true, data: [] };
    });
    const service = createAssistantService({ port: { request } as never, now: () => Date.parse('2026-12-14T10:00:00Z') });
    const task = (await service.queue()).find(item => item.kind === 'task');
    expect(task).toMatchObject({ target: 'inbox-center:center-message-101|7|customer-101' });
    expect(task?.facts?.items?.[0]).toMatchObject({ title: '处理 RFQ', target: 'inbox-center:center-message-101|7|customer-101' });
  });
});
