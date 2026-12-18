import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantReminder } from '../../src/shared/assistant';

const store = vi.hoisted(() => ({ deliveries: new Map<string, string>() }));

vi.mock('../../src/main/db', () => ({
  getRawDb: () => ({
    prepare(sql: string) {
      if (sql.includes('ORDER BY notified_at DESC LIMIT 1')) {
        return {
          get: () => {
            const latest = [...store.deliveries.entries()].sort((left, right) => right[1].localeCompare(left[1]))[0]?.[1];
            return latest ? { notified_at: latest } : undefined;
          },
        };
      }
      if (sql.includes('SELECT reminder_id')) {
        return { all: (...ids: string[]) => ids.filter(id => store.deliveries.has(id)).map(reminder_id => ({ reminder_id })) };
      }
      if (sql.includes('INSERT OR IGNORE')) {
        return { run: (id: string, at: string) => { if (!store.deliveries.has(id)) store.deliveries.set(id, at); } };
      }
      if (sql.includes('DELETE FROM assistant_notification_delivery')) {
        return { run: (before: string) => { for (const [id, at] of store.deliveries) if (at < before) store.deliveries.delete(id); } };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
    transaction: (run: () => void) => run,
  }),
}));

const { assistantNotificationKey, claimAssistantReminderNotifications } = await import('../../src/main/core/assistant-storage');

function reminder(reminderId: string, target = 'inbox:1'): AssistantReminder {
  return {
    reminderId, kind: 'quote', title: '询价待补充：Buyer', detail: '等待补充运输需求', target,
    priority: 1, source: 'rule', createdAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('assistant system notification delivery', () => {
  beforeEach(() => store.deliveries.clear());

  it('deduplicates by business target when internal reminder UUID changes', () => {
    expect(assistantNotificationKey(reminder('uuid-a'))).toBe(assistantNotificationKey(reminder('uuid-b')));
  });

  it('delivers one notification per target and enforces a one-minute cooldown', () => {
    const start = Date.parse('2026-12-17T01:00:00.000Z');
    expect(claimAssistantReminderNotifications([reminder('uuid-a')], start)).toHaveLength(1);
    expect(claimAssistantReminderNotifications([reminder('uuid-b')], start + 30_000)).toEqual([]);
    expect(claimAssistantReminderNotifications([reminder('uuid-c')], start + 61_000)).toEqual([]);
    expect(claimAssistantReminderNotifications([reminder('uuid-d', 'inbox:2')], start + 61_000)).toHaveLength(1);
  });
});
