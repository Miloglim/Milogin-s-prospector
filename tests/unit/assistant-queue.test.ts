import { describe, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({ sql: [] as string[], reads: [] as string[], mailExists: true }));

const MAIL_ROWS = [
  { messageId: 43, priority: 'urgent', summary: '客户投诉延误', nextAction: '先确认原因', dueHint: '立即处理', updatedAt: '2026-11-23T00:46:00Z', subject: '[MOCK:complaint] Shipment delay', fromName: 'Diego Tan', fromEmail: 'diego.tan@pacific-cargo.mock', receivedAt: '2026-11-23T00:46:00Z', bodyPreview: 'delay', accountEmail: 'mock.inbox@example.test' },
  { messageId: 47, priority: 'important', summary: '同事请求确认', nextAction: '回复同事', dueHint: null, updatedAt: '2026-11-22T12:46:00Z', subject: '[MOCK:internal_request]', fromName: 'Internal Colleague', fromEmail: 'colleague@yqn.com', receivedAt: '2026-11-22T12:46:00Z', bodyPreview: 'rate', accountEmail: 'mock.inbox@example.test' },
  { messageId: 39, priority: 'important', summary: '客户确认船期', nextAction: '确认舱位', dueHint: null, updatedAt: '2026-11-21T15:10:00Z', subject: '[MOCK:schedule_request] Sailing', fromName: 'Jonas Berg', fromEmail: 'jonas.berg@nordic-freight.mock', receivedAt: '2026-11-21T15:10:00Z', bodyPreview: 'sailing', accountEmail: 'mock.inbox@example.test' },
  { messageId: 41, priority: 'important', summary: '客户追问订单', nextAction: '回复进度', dueHint: null, updatedAt: '2026-11-20T15:10:00Z', subject: '[MOCK:order_followup] Any update', fromName: 'Lena Fischer', fromEmail: 'lena.fischer@rhine-parts.mock', receivedAt: '2026-11-20T15:10:00Z', bodyPreview: 'update', accountEmail: 'mock.inbox@example.test' },
  { messageId: 48, priority: 'important', summary: '抄送邮件', nextAction: '知悉', dueHint: null, updatedAt: '2026-11-22T12:46:00Z', subject: '[MOCK:cc] FYI', fromName: 'Diego Tan', fromEmail: 'diego.tan@pacific-cargo.mock', receivedAt: '2026-11-22T12:46:00Z', bodyPreview: 'fyi', myRole: 'cc', accountEmail: 'mock.inbox@example.test' },
  { messageId: 49, priority: 'important', summary: '同事邮件', nextAction: '回复同事', dueHint: null, updatedAt: '2026-11-22T12:46:00Z', subject: '[MOCK:internal] Rate', fromName: 'Internal Colleague', fromEmail: 'colleague@example.test', receivedAt: '2026-11-22T12:46:00Z', bodyPreview: 'rate', accountEmail: 'mock.inbox@example.test' },
];
const TODO_ROWS = [
  { messageId: 37, priority: 'important', category: 'quote_request', summary: '询价', nextAction: '核对后回复报价', dueHint: '24 小时内', updatedAt: '2026-11-22T12:46:00Z', subject: '[MOCK:quote_request] RFQ', fromName: 'Amelia', fromEmail: 'amelia.route@jade-logistics.mock', receivedAt: '2026-11-22T12:46:00Z', bodyPreview: 'quote', myRole: 'to', accountEmail: 'mock.inbox@example.test' },
  { messageId: 39, priority: 'important', category: 'schedule_request', summary: '船期', nextAction: '确认舱位', dueHint: null, updatedAt: '2026-11-21T15:10:00Z', subject: '[MOCK:schedule_request] Sailing', fromName: 'Jonas Berg', fromEmail: 'jonas.berg@nordic-freight.mock', receivedAt: '2026-11-21T15:10:00Z', bodyPreview: 'sailing', myRole: 'to', accountEmail: 'mock.inbox@example.test' },
  { messageId: 41, priority: 'important', category: 'order_followup', summary: '订单', nextAction: '回复进度', dueHint: null, updatedAt: '2026-11-20T15:10:00Z', subject: '[MOCK:order_followup] Any update', fromName: 'Lena Fischer', fromEmail: 'lena.fischer@rhine-parts.mock', receivedAt: '2026-11-20T15:10:00Z', bodyPreview: 'update', myRole: 'to', accountEmail: 'mock.inbox@example.test' },
  { messageId: 43, priority: 'urgent', category: 'complaint', summary: '投诉', nextAction: '立即处理', dueHint: '立即处理', updatedAt: '2026-11-23T00:46:00Z', subject: '[MOCK:complaint] Shipment delay', fromName: 'Diego Tan', fromEmail: 'diego.tan@pacific-cargo.mock', receivedAt: '2026-11-23T00:46:00Z', bodyPreview: 'delay', myRole: 'to', accountEmail: 'mock.inbox@example.test' },
  { messageId: 45, priority: 'normal', category: 'cooperation', summary: '合作', nextAction: '回复合作意向', dueHint: null, updatedAt: '2026-11-22T12:46:00Z', subject: '[MOCK:cooperation] Agency partnership', fromName: 'Sofia Lopez', fromEmail: 'sofia.lopez@iberia-cargo.mock', receivedAt: '2026-11-22T12:46:00Z', bodyPreview: 'partner', myRole: 'to', accountEmail: 'mock.inbox@example.test' },
  { messageId: 50, priority: 'normal', category: 'other', summary: '抄送手动加入', nextAction: '跟进', dueHint: null, updatedAt: '2026-11-22T13:00:00Z', subject: '[MOCK:cc-manual] Follow up', fromName: 'Sofia Lopez', fromEmail: 'sofia.lopez@iberia-cargo.mock', receivedAt: '2026-11-22T13:00:00Z', bodyPreview: 'follow', myRole: 'cc', todoState: 'open', accountEmail: 'mock.inbox@example.test' },
];
const LATEST_ROWS = TODO_ROWS.map(row => ({
  id: row.messageId, fromEmail: row.fromEmail, toList: '', subject: row.subject,
  receivedAt: row.receivedAt, classification: 'replied',
}));
const QUOTE_ROWS: Array<Record<string, unknown>> = [];
const QUOTE_FOLLOWUP_ROWS: Array<Record<string, unknown>> = [];

vi.mock('../../src/main/db', () => ({
  getRawDb: () => ({
    prepare: (sql: string) => ({
      // Keep the generated SQL visible so admission-gate regressions can be asserted without a real SQLite file.
      all: () => {
        writes.reads.push(sql);
        if (sql.includes('inbox_quote_cards')) return QUOTE_ROWS;
        if (sql.includes('inbox_quote_followups')) return QUOTE_FOLLOWUP_ROWS;
        if (sql.includes("a.category IN ('reply_needed','price_inquiry'")) return TODO_ROWS;
        if (sql.includes('FROM inbox_messages WHERE received_at>=')) return LATEST_ROWS;
        return MAIL_ROWS;
      },
      get: () => writes.mailExists ? { exists: 1 } : undefined,
      run: (...args: unknown[]) => { writes.sql.push(`${sql} | ${args.join('|')}`); return { changes: 1 }; },
    }),
  }),
}));

vi.mock('../../src/main/core/assistant-storage', () => ({
  assistantSettings: () => ({ enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true }),
  assistantState: () => ({ lastCheckedAt: null, lastError: null }),
  listAssistantReminders: () => [],
  saveAssistantReminders: () => [],
  markAssistantRun: () => undefined,
  dismissAssistantReminder: () => undefined,
}));

vi.mock('../../src/main/services/ai.service', () => ({ isAiConfigured: () => false, chatJson: async () => ({ success: false, error: 'off' }) }));
vi.mock('../../src/main/services/sales-workflow-client.service', () => ({ salesWorkflowClient: () => null }));

import { createAssistantService } from '../../src/main/services/assistant-check.service';

describe('assistant source queue', () => {
  it('returns one queue row per mail even when reply and todo sets overlap', async () => {
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    const queue = await service.queue();
    expect(queue.filter(item => item.kind === 'mail')).toHaveLength(4);
    expect(queue.filter(item => item.kind === 'task')).toHaveLength(3);
    expect(queue).toHaveLength(7);
    expect(new Set(queue.map(item => item.facts?.messageId).filter(Boolean)).size).toBe(7);
    expect(queue.some(item => item.facts?.messageId === 48)).toBe(false);
    expect(queue.some(item => item.facts?.messageId === 49)).toBe(false);
    expect(queue.some(item => item.facts?.messageId === 50 && item.kind === 'task')).toBe(true);
    const todo = queue.find(item => item.facts?.messageId === 37 && item.kind === 'task');
    expect(todo).toMatchObject({ target: 'inbox:37', title: '[MOCK:quote_request] RFQ' });
    expect(todo?.facts?.total).toBe(1);
    expect(queue.every(item => item.reminderId.startsWith('queue:'))).toBe(true);
  });

  it('admits direct business categories without actionability or confidence gates', async () => {
    writes.reads.length = 0;
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    await service.queue();
    const todoSql = writes.reads.find(sql => sql.includes("a.category IN ('reply_needed','price_inquiry'")) ?? '';
    expect(todoSql).toContain("'reply_needed'");
    expect(todoSql).not.toContain('a.requires_action');
    expect(todoSql).not.toContain('a.confidence');
  });

  it('never surfaces quote cards or quote followups from copy-only mail', async () => {
    writes.reads.length = 0;
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    await service.queue();
    const quoteSql = writes.reads.find(sql => sql.includes('FROM inbox_quote_cards')) ?? '';
    const followupSql = writes.reads.find(sql => sql.includes('FROM inbox_quote_followups')) ?? '';
    expect(quoteSql).toContain("COALESCE(m.my_role,'')<>'cc'");
    expect(followupSql).toContain("COALESCE(m.my_role,'')<>'cc'");
  });

  it('derives due local quote followups from their source table and completes the same row', async () => {
    QUOTE_FOLLOWUP_ROWS.push({
      followupId: 'followup-55', messageId: 55, title: '报价后跟进：MSC / Shanghai→Hamburg', dueAt: '2026-11-23T07:30:00Z',
      createdAt: '2026-11-20T07:30:00Z', subject: 'Quote request', fromName: 'Amelia', fromEmail: 'amelia@route.test',
      receivedAt: '2026-11-19T07:30:00Z', bodyPreview: 'Need rate',
    });
    LATEST_ROWS.push({ id: 98, fromEmail: 'me@example.test', toList: 'amelia@route.test', subject: 'Quote request', receivedAt: '2026-11-20T07:31:00Z', classification: 'sent' });
    try {
      const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
      const queue = await service.queue();
      const followup = queue.find(item => item.facts?.followupId === 'followup-55');
      expect(followup).toMatchObject({
        kind: 'task', target: 'inbox:55', title: '报价后跟进：MSC / Shanghai→Hamburg',
        facts: { messageId: 55, followupId: 'followup-55', dueAt: '2026-11-23T07:30:00.000Z', source: 'quote_followup' },
      });
      writes.sql.length = 0;
      await service.completeQueueItem({ followupId: 'followup-55' });
      expect(writes.sql.some(sql => sql.startsWith('UPDATE inbox_quote_followups SET status=\'done\''))).toBe(true);
    } finally {
      QUOTE_FOLLOWUP_ROWS.pop();
      LATEST_ROWS.pop();
    }
  });

  it('deletes a mail item, clears its labels and stops following it', async () => {
    writes.sql.length = 0;
    writes.mailExists = true;
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    await service.deleteQueueItem({ messageId: 37, signature: 'todo:37:x' });
    expect(writes.sql.some(sql => sql.startsWith('INSERT INTO inbox_todo_states'))).toBe(true);
    expect(writes.sql.some(sql => sql.startsWith('DELETE FROM inbox_message_labels'))).toBe(true);
    expect(writes.sql.some(sql => sql.startsWith('DELETE FROM inbox_label_candidates'))).toBe(true);
    expect(writes.sql.some(sql => sql.startsWith('INSERT INTO assistant_queue_dismissals'))).toBe(true);
  });

  it('dismisses a stale queue item when its source mail no longer exists', async () => {
    writes.sql.length = 0;
    writes.mailExists = false;
    try {
      const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
      await service.deleteQueueItem({ messageId: 404, signature: 'todo:404:missing' });
      expect(writes.sql.some(sql => sql.startsWith('INSERT INTO inbox_todo_states'))).toBe(false);
      expect(writes.sql.some(sql => sql.startsWith('DELETE FROM inbox_message_labels'))).toBe(false);
      expect(writes.sql.some(sql => sql.startsWith('INSERT INTO assistant_queue_dismissals'))).toBe(true);
    } finally {
      writes.mailExists = true;
    }
  });

  it('deletes a local followup without closing or relabeling its mail', async () => {
    writes.sql.length = 0;
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    await service.deleteQueueItem({ messageId: 55, followupId: 'followup-55', signature: 'quote-followup:followup-55' });
    expect(writes.sql.some(sql => sql.startsWith('UPDATE inbox_quote_followups SET status=\'done\''))).toBe(true);
    expect(writes.sql.some(sql => sql.startsWith('INSERT INTO inbox_todo_states'))).toBe(false);
    expect(writes.sql.some(sql => sql.startsWith('DELETE FROM inbox_message_labels'))).toBe(false);
    expect(writes.sql.some(sql => sql.startsWith('INSERT INTO assistant_queue_dismissals'))).toBe(true);
  });

  it('dismisses a bundle without touching mail labels', async () => {
    writes.sql.length = 0;
    const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
    await service.deleteQueueItem({ signature: 'stalled:x' });
    expect(writes.sql.some(sql => sql.startsWith('DELETE FROM inbox_message_labels'))).toBe(false);
    expect(writes.sql.some(sql => sql.startsWith('INSERT INTO assistant_queue_dismissals'))).toBe(true);
  });

  it('removes mail, todo and local quote rows after an outbound reply closes the thread', async () => {
    const sentRow = {
      id: 99, fromEmail: 'me@example.test', toList: 'jonas.berg@nordic-freight.mock', subject: '[MOCK:schedule_request] Sailing',
      receivedAt: '2026-11-23T07:30:00Z', classification: 'sent',
    };
    const quoteRow = {
      messageId: 39, quoteCaseId: 'quote-39', state: 'ready', fieldsJson: '{}', missingJson: '[]',
      selectedJson: JSON.stringify({ id: 'rate-39', carrier: 'CMA', pol: 'Shanghai', pod: 'Hamburg', containerType: '40HQ', price: 1200, currency: 'USD', validTo: '2026-11-30' }),
      candidatesJson: JSON.stringify([{ id: 'rate-39', carrier: 'CMA', pol: 'Shanghai', pod: 'Hamburg', containerType: '40HQ', price: 1200, currency: 'USD', validTo: '2026-11-30' }]),
      summary: '旧询价', updatedAt: '2026-11-22T00:00:00Z', fromEmail: 'jonas.berg@nordic-freight.mock', fromName: 'Jonas Berg',
      subject: '[MOCK:schedule_request] Sailing', bodyPreview: 'old quote', receivedAt: '2026-11-21T15:10:00Z',
    };
    LATEST_ROWS.push(sentRow);
    QUOTE_ROWS.push(quoteRow);
    try {
      const service = createAssistantService({ now: () => Date.parse('2026-11-23T08:00:00Z'), port: null });
      const queue = await service.queue();
      expect(queue.some(item => item.facts?.messageId === 39)).toBe(false);
    } finally {
      LATEST_ROWS.pop();
      QUOTE_ROWS.pop();
    }
  });

  it('drops local quote cards when neither body preview nor cached source body exists', async () => {
    QUOTE_ROWS.push({
      messageId: 11881, quoteCaseId: null, state: 'fields_pending', fieldsJson: '{}', missingJson: '["pol"]',
      selectedJson: null, candidatesJson: '[]', summary: '正文已不可用', updatedAt: '2026-12-15T07:47:04Z',
      fromEmail: 'maciej.choinski@euro24.com', fromName: 'Maciej', subject: 'Missing source', bodyPreview: '',
      receivedAt: '2026-11-23T07:38:58Z',
    });
    try {
      const service = createAssistantService({ now: () => Date.parse('2026-12-15T08:00:00Z'), port: null });
      const queue = await service.queue();
      expect(queue.some(item => item.facts?.messageId === 11881)).toBe(false);
    } finally {
      QUOTE_ROWS.pop();
    }
  });
});
