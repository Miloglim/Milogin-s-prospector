import { randomUUID } from 'node:crypto';
import { getRawDb } from '../db';
import {
  ASSISTANT_DEFAULT_CHECKS, ASSISTANT_DEFAULT_INTERVAL_MINUTES,
  type AssistantChecks, type AssistantReminder, type AssistantSettings,
} from '../../shared/assistant';
import type { AssistantCandidate } from './assistant';

const DISMISS_HOLD_MS = 72 * 60 * 60 * 1000;
const REMINDER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const ASSISTANT_DDL = `
CREATE TABLE IF NOT EXISTS assistant_reminders (
  reminder_id TEXT PRIMARY KEY,
  signature TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  target TEXT NOT NULL,
  kind TEXT,
  facts_json TEXT NOT NULL DEFAULT '{}',
  priority INTEGER NOT NULL DEFAULT 3,
  source TEXT NOT NULL DEFAULT 'rule',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dismissed_at TEXT,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_assistant_reminders_open
  ON assistant_reminders(dismissed_at, priority, created_at DESC);
CREATE TABLE IF NOT EXISTS assistant_queue_dismissals (
  signature TEXT PRIMARY KEY NOT NULL,
  dismissed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_minutes INTEGER NOT NULL DEFAULT ${ASSISTANT_DEFAULT_INTERVAL_MINUTES},
  checks_json TEXT NOT NULL DEFAULT '${JSON.stringify(ASSISTANT_DEFAULT_CHECKS)}',
  system_notifications INTEGER NOT NULL DEFAULT 1,
  last_checked_at TEXT,
  last_status TEXT,
  last_error TEXT
);
INSERT OR IGNORE INTO assistant_state(id) VALUES(1);
`;

export const ASSISTANT_NOTIFICATION_DDL = `
CREATE TABLE IF NOT EXISTS assistant_notification_delivery (
  reminder_id TEXT PRIMARY KEY NOT NULL,
  notified_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_notification_delivery_at
  ON assistant_notification_delivery(notified_at);
`;

interface StateRow {
  enabled: number; interval_minutes: number; checks_json: string; system_notifications: number;
  last_checked_at: string | null; last_status: string | null; last_error: string | null;
}

function stateRow(): StateRow {
  return getRawDb().prepare('SELECT enabled,interval_minutes,checks_json,system_notifications,last_checked_at,last_status,last_error FROM assistant_state WHERE id=1').get() as StateRow;
}

function checks(value: string): AssistantChecks {
  try {
    const parsed = JSON.parse(value) as Partial<AssistantChecks>;
    return {
      mail: parsed.mail !== false, task: parsed.task !== false,
      quoteReview: parsed.quoteReview !== false, stalled: parsed.stalled !== false,
    };
  } catch { /* corrupted settings fall back to defaults rather than blocking the assistant */ return { ...ASSISTANT_DEFAULT_CHECKS }; }
}

export function assistantSettings(): AssistantSettings {
  const row = stateRow();
  return {
    enabled: row.enabled === 1,
    intervalMinutes: Number.isSafeInteger(row.interval_minutes) && row.interval_minutes >= 1 ? row.interval_minutes : ASSISTANT_DEFAULT_INTERVAL_MINUTES,
    checks: checks(row.checks_json),
    systemNotifications: row.system_notifications !== 0,
  };
}

export function saveAssistantSettings(patch: Partial<AssistantSettings>): AssistantSettings {
  const current = assistantSettings();
  const next: AssistantSettings = {
    enabled: patch.enabled ?? current.enabled,
    intervalMinutes: patch.intervalMinutes ?? current.intervalMinutes,
    checks: { ...current.checks, ...(patch.checks ?? {}) },
    systemNotifications: patch.systemNotifications ?? current.systemNotifications,
  };
  getRawDb().prepare('UPDATE assistant_state SET enabled=?,interval_minutes=?,checks_json=?,system_notifications=? WHERE id=1')
    .run(next.enabled ? 1 : 0, next.intervalMinutes, JSON.stringify(next.checks), next.systemNotifications ? 1 : 0);
  return next;
}

export function assistantState(): { lastCheckedAt: string | null; lastError: string | null } {
  const row = stateRow();
  return { lastCheckedAt: row.last_checked_at, lastError: row.last_error };
}

export function markAssistantRun(status: 'ai' | 'rule' | 'empty' | 'failed', error: string | null): void {
  getRawDb().prepare("UPDATE assistant_state SET last_checked_at=?,last_status=?,last_error=? WHERE id=1")
    .run(new Date().toISOString(), status, error);
}

export function listAssistantReminders(now = Date.now()): AssistantReminder[] {
  const rows = getRawDb().prepare(`SELECT reminder_id,signature,title,detail,target,kind,facts_json,priority,source,created_at,expires_at
    FROM assistant_reminders WHERE dismissed_at IS NULL ORDER BY priority ASC, created_at DESC`).all() as Array<Record<string, unknown>>;
  return rows.filter(row => !row.expires_at || Date.parse(String(row.expires_at)) > now).map(row => {
    let facts: AssistantReminder['facts'];
    try { facts = row.facts_json ? JSON.parse(String(row.facts_json)) as AssistantReminder['facts'] : undefined; }
    catch { facts = undefined; /* 损坏的 facts 不阻塞提醒显示 */ }
    return {
      reminderId: String(row.reminder_id), kind: row.kind === 'mail' || row.kind === 'quote' || row.kind === 'task' || row.kind === 'followup' ? row.kind : undefined,
      title: String(row.title), detail: String(row.detail),
      target: String(row.target), priority: (Number(row.priority) === 1 ? 1 : Number(row.priority) === 2 ? 2 : 3) as 1 | 2 | 3,
      source: row.source === 'ai' ? 'ai' as const : 'rule' as const, createdAt: String(row.created_at), facts,
    };
  });
}

export function saveAssistantReminders(items: readonly AssistantCandidate[], source: 'ai' | 'rule', now = Date.now()): AssistantReminder[] {
  const db = getRawDb();
  const expires = new Date(now + REMINDER_TTL_MS).toISOString();
  const signatures = new Set(items.map(item => item.signature));
  const tx = db.transaction(() => {
    const dismissed = db.prepare('SELECT signature FROM assistant_reminders WHERE dismissed_at IS NOT NULL AND dismissed_at > ?')
      .all(new Date(now - DISMISS_HOLD_MS).toISOString()) as Array<{ signature: string }>;
    const hold = new Set(dismissed.map(row => row.signature));
    for (const item of items) {
      if (hold.has(item.signature)) continue;
      db.prepare(`INSERT INTO assistant_reminders(reminder_id,signature,title,detail,target,kind,facts_json,priority,source,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(signature) DO UPDATE SET title=excluded.title,detail=excluded.detail,target=excluded.target,
          kind=excluded.kind,facts_json=excluded.facts_json,priority=excluded.priority,source=excluded.source,expires_at=excluded.expires_at,dismissed_at=NULL`)
        .run(randomUUID(), item.signature, item.title, item.detail, item.target, item.kind ?? null, JSON.stringify(item.facts ?? {}), item.priority, source, new Date(now).toISOString(), expires);
    }
    const keep = [...signatures];
    if (keep.length) db.prepare(`DELETE FROM assistant_reminders WHERE dismissed_at IS NULL AND signature NOT IN (${keep.map(() => '?').join(',')})`).run(...keep);
    else db.prepare('DELETE FROM assistant_reminders WHERE dismissed_at IS NULL').run();
    // Upsert refreshes expires_at; TTL must not use immutable created_at or a
    // long-pending reminder blinks out and returns with a new notification id.
    db.prepare('DELETE FROM assistant_reminders WHERE COALESCE(expires_at, created_at) < ?').run(new Date(now).toISOString());
  });
  tx();
  return listAssistantReminders(now);
}

export function dismissAssistantReminder(reminderId: string): void {
  getRawDb().prepare('UPDATE assistant_reminders SET dismissed_at=? WHERE reminder_id=?').run(new Date().toISOString(), reminderId);
}

const NOTIFICATION_COOLDOWN_MS = 60_000;

/** Internal reminder UUIDs are recreated when a candidate signature changes; business targets are stable. */
export function assistantNotificationKey(item: Pick<AssistantReminder, 'kind' | 'target' | 'reminderId'>): string {
  return `${item.kind ?? 'task'}:${item.target?.trim() || item.reminderId}`;
}

export function claimAssistantReminderNotifications(items: readonly AssistantReminder[], now = Date.now()): AssistantReminder[] {
  if (!items.length) return [];
  const db = getRawDb();
  const latest = db.prepare('SELECT notified_at FROM assistant_notification_delivery ORDER BY notified_at DESC LIMIT 1').get() as { notified_at?: string } | undefined;
  if (latest?.notified_at && now - Date.parse(latest.notified_at) < NOTIFICATION_COOLDOWN_MS) return [];
  const byKey = new Map(items.map(item => [assistantNotificationKey(item), item]));
  const ids = [...byKey.keys()];
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT reminder_id FROM assistant_notification_delivery WHERE reminder_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ reminder_id: string }>;
  const delivered = new Set(rows.map(row => row.reminder_id));
  const pending = ids.filter(id => !delivered.has(id)).map(id => byKey.get(id)!);
  if (!pending.length) return [];
  const at = new Date(now).toISOString();
  const insert = db.prepare('INSERT OR IGNORE INTO assistant_notification_delivery(reminder_id,notified_at) VALUES(?,?)');
  const tx = db.transaction(() => {
    for (const id of ids) insert.run(id, at);
    db.prepare('DELETE FROM assistant_notification_delivery WHERE notified_at < ?').run(new Date(now - 90 * 24 * 60 * 60_000).toISOString());
  });
  tx();
  return pending;
}
