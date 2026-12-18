import { afterEach, describe, expect, it } from 'vitest';
import { setCenterSendPort } from '../../src/main/services/center-send.service';
import { buildLeadPlan } from '../../src/main/services/lead-plan.service';

const now = Date.parse('2026-12-04T08:00:00.000Z');

function contact(id: number, extra: Record<string, unknown> = {}) {
  return {
    id, email: `lead${id}@example.test`, firstName: `Lead${id}`, lastName: 'Test',
    companyId: id, companyName: `Company ${id}`, country: 'Brazil', language: 'EN',
    title: 'Buyer', createdAt: '2026-01-01T00:00:00.000Z', stage: 'cold', clientType: 'direct',
    status: '', centerReference: { contactId: id, customerId: `customer-${id}` }, centerScope: 'scope', ...extra,
  } as never;
}

describe('lead plan buckets', () => {
  afterEach(() => setCenterSendPort(null));

  it('groups only authorized contacts and emits one bucket per lead', () => {
    setCenterSendPort({
      contacts: () => ({ success: true, data: [
        contact(1, { touchStatus: 'replied' }),
        contact(2, { attentionReason: 'task', attentionDueAt: '2026-12-03T08:00:00.000Z' }),
        contact(3),
        contact(4, { lastFollowupAt: '2026-11-01T08:00:00.000Z', stage: 'f1' }),
        contact(5, { relationshipStage: 'quoting' }),
        contact(6),
      ] }),
      stats: () => ({ success: true, data: { neverIds: [3], lastSent: [], inCampaign: [{ id: 7, campaignName: 'running' }] } }),
      authorize: async () => ({ success: true, data: undefined }),
      record: async () => ({ success: true, data: undefined }),
      lastAccounts: () => new Map(),
    });
    const plan = buildLeadPlan(now, new Set(), [{ taskId: 'task-2', customerId: 'customer-2', dueAt: '2026-12-03T08:00:00.000Z', title: '跟进', version: 3 }]);
    expect(plan.success).toBe(true);
    if (!plan.success) return;
    const byKey = Object.fromEntries(plan.data.buckets.map(bucket => [bucket.key, bucket]));
    expect(byKey.reply.items.map(item => item.contactId)).toEqual([1]);
    expect(byKey.overdue.items.map(item => item.contactId)).toEqual([2]);
    expect(byKey.overdue.items[0]).toMatchObject({ taskId: 'task-2', taskVersion: 3 });
    expect(byKey.overdue.action).toBe('open');
    expect(byKey.never.items.map(item => item.contactId)).toEqual([3]);
    expect(byKey.stalled.items.map(item => item.contactId)).toEqual([4]);
    expect(byKey.active.items.map(item => item.contactId)).toEqual([5]);
    expect(plan.data.total).toBe(5);
    expect(plan.data.buckets.flatMap(bucket => bucket.items).some(item => item.contactId === 6)).toBe(false);
    const scheduled = buildLeadPlan(now, new Set(['customer-3']));
    expect(scheduled.success).toBe(true);
    if (!scheduled.success) return;
    expect(scheduled.data.scheduled).toBe(1);
    expect(scheduled.data.buckets.find(bucket => bucket.key === 'never')?.count).toBe(0);
  });
});
