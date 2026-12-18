import type { AssistantReminder, AssistantReminderFacts, AssistantRunResult, AssistantSettings, AssistantSnapshot } from '../../shared/assistant';
import type { CenterContactPage, QuoteReviewPage, SalesCase, TaskPage } from '../../shared/online-crm';
import { SEND_RATE_LIMITS } from '../../shared/send-rate';
import { CENTER_CONTACT_LIMITS } from '../../../server/core/center-contacts';
import type { OnlineCrmPort } from './online-crm.service';
import { salesWorkflowClient } from './sales-workflow-client.service';
import { chatJson, isAiConfigured } from './ai.service';
import { assistantDue, assistantSelection, fallbackAssistantSelection, type AssistantCandidate } from '../core/assistant';
import { assistantSettings, assistantState, dismissAssistantReminder, listAssistantReminders, markAssistantRun, saveAssistantReminders, saveAssistantSettings } from '../core/assistant-storage';
import { getRawDb } from '../db';
import { Log } from '../logger';
import { currentMailAiMode } from '../core/inbox-ai-mode';
import { normalizeInboxSubject } from '../../shared/inbox';
import { completeInboxQuoteFollowup } from '../core/inquiry-quote-storage';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DB_PATH } from '../config';

type Port = Pick<OnlineCrmPort, 'request'>;
type ChatJson = typeof chatJson;
type AssistantCheckGroup = { ok: boolean; items: AssistantCandidate[] };
type AssistantQueueMutation = { messageId?: unknown; followupId?: unknown; signature?: unknown };

export interface AssistantServiceOptions {
  port?: Port | null;
  chat?: ChatJson;
  now?: () => number;
}

function sameReminderView(left: AssistantSnapshot['reminders'], right: AssistantSnapshot['reminders']): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const next = right[index];
    return !!next && item.reminderId === next.reminderId && item.title === next.title
      && item.detail === next.detail && item.target === next.target && item.priority === next.priority
      && item.source === next.source && item.kind === next.kind && JSON.stringify(item.facts ?? null) === JSON.stringify(next.facts ?? null);
  });
}

const MAX_CANDIDATES = 24;
const MAIL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const TASK_WINDOW_MS = 24 * 60 * 60 * 1000;
const STALE_CASE_MS = 2 * 24 * 60 * 60 * 1000;
const QUEUE_DISMISS_HOLD_MS = 30 * 24 * 60 * 60 * 1000;
// 询价/报价邮件归“报价确认”卡，不再重复生成客户回复卡。
const ACTIONABLE_CATEGORIES = "('reply_needed','schedule_request','order_followup','complaint','cooperation')";
const INBOX_TODO_CATEGORIES = "('reply_needed','price_inquiry','quote_request','schedule_request','order_followup','complaint','cooperation')";
const SYSTEM_PROMPT = `你是货代销售助理，负责从系统筛出的候选事项中挑出真正需要今天处理的提醒。
规则：
- 只能使用候选事项里已有的客户、航线、价格、时间信息，不补充、不猜测。
- 同一客户只保留一条最紧急的事项。
- kind=mail 是客户回复，kind=quote 是报价确认，kind=task 是待办聚合，kind=followup 是开发任务聚合；四类各保留最多一条，总共最多 4 条。
- 广告、群发运价、纯通知、公司内部邮件不得成为提醒。
- 没有需要处理的就返回 {"items":[]}。
- title 不超过 18 个汉字，detail 不超过 40 个汉字；不要写“建议您”，直接说事情。
输出严格 JSON：{"items":[{"id":"候选 id","title":"...","detail":"..."}]}`;

function inboxTargetForLocalMessage(messageId: number): string {
  try {
    const row = getRawDb().prepare(`SELECT contact_id AS contactId,customer_id AS customerId
      FROM crm_contact_mail_links WHERE local_mail_id=?
      ORDER BY CASE role WHEN 'primary' THEN 0 WHEN 'bounce' THEN 1 ELSE 2 END,contact_id LIMIT 1`).get(messageId) as { contactId?: number; customerId?: string } | undefined;
    const contactId = Number(row?.contactId);
    const customerId = String(row?.customerId ?? '').trim();
    return contactId > 0 && customerId
      ? `inbox:${messageId}|${contactId}|${customerId}`
      : `inbox:${messageId}`;
  } catch {
    // Older workspaces may not have the mirror link table yet; the mail itself is still a valid target.
    return `inbox:${messageId}`;
  }
}

function iso(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function short(value: string | null | undefined, max: number): string {
  return (value || '').trim().replace(/\s+/g, ' ').slice(0, max);
}

function whenLabel(value: number): string {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(value);
}

interface LatestConversation { id: number; classification: string; at: number; }

function conversationKey(email: string | null | undefined, subject: string | null | undefined): string {
  return `${String(email || '').trim().toLowerCase()}::${normalizeInboxSubject(String(subject || ''))}`;
}

/** A reminder remains open only when its message is still the latest inbound turn for that contact/thread. */
function latestConversationByContactSubject(since: string): Map<string, LatestConversation> {
  const latest = new Map<string, LatestConversation>();
  try {
    const rows = getRawDb().prepare(`SELECT id,from_email AS fromEmail,"to" AS toList,subject,received_at AS receivedAt,classification
      FROM inbox_messages WHERE received_at>=? ORDER BY received_at ASC`).all(since) as Array<{
        id: number; fromEmail: string | null; toList: string | null; subject: string | null; receivedAt: string; classification: string;
      }>;
    for (const mail of rows) {
      const recipients = mail.classification === 'sent'
        ? String(mail.toList || '').split(/[,;]/).map(value => value.trim()).filter(Boolean)
        : [mail.fromEmail || ''];
      for (const recipient of recipients) {
        latest.set(conversationKey(recipient, mail.subject), { id: Number(mail.id), classification: mail.classification, at: iso(mail.receivedAt) });
      }
    }
  } catch (error) {
    Log.warn('assistant.conversation', `读取会话最新邮件失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  return latest;
}

function conversationStillOpen(messageId: number, email: string | null | undefined, subject: string | null | undefined, latest: Map<string, LatestConversation>): boolean {
  const turn = latest.get(conversationKey(email, subject));
  return !turn || (turn.id === messageId && turn.classification !== 'sent');
}

function mailCandidates(now: number): AssistantCandidate[] {
  const since = new Date(now - MAIL_WINDOW_MS).toISOString();
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = getRawDb().prepare(`SELECT a.message_id AS messageId,a.priority,a.summary,a.next_action AS nextAction,a.due_hint AS dueHint,
        a.updated_at AS updatedAt,m.subject,m.from_name AS fromName,m.from_email AS fromEmail,m.received_at AS receivedAt,m.body_preview AS bodyPreview,
        acc.email AS accountEmail
      FROM inbox_mail_analyses a JOIN inbox_messages m ON m.id=a.message_id
      LEFT JOIN inbox_todo_states t ON t.message_id=a.message_id
      LEFT JOIN email_accounts acc ON acc.id=m.account_id
      WHERE a.status='ready' AND a.requires_action=1 AND a.category IN ${ACTIONABLE_CATEGORIES}
        AND COALESCE(t.state,'')<>'done' AND COALESCE(m.my_role,'')<>'cc' AND m.received_at>=?
      ORDER BY CASE a.priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,m.received_at DESC LIMIT 12`)
      .all(since) as Array<Record<string, unknown>>;
  } catch (error) {
    Log.warn('assistant.mail', `读取待回复邮件失败: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  const latest = latestConversationByContactSubject(since);
  return rows.filter(row => conversationStillOpen(Number(row.messageId), String(row.fromEmail || ''), String(row.subject || ''), latest)).flatMap(row => {
    if (String(row.myRole || '') === 'cc') return [];
    const messageId = Number(row.messageId);
    const sender = short(String(row.fromName || row.fromEmail || '客户'), 30);
    const received = iso(String(row.receivedAt ?? ''));
    const waitedHours = Number.isFinite(received) ? Math.max(0, Math.floor((now - received) / 3_600_000)) : null;
    const senderDomain = String(row.fromEmail || '').toLowerCase().split('@')[1] || '';
    const accountDomain = String(row.accountEmail || '').toLowerCase().split('@')[1] || '';
    const internal = Boolean(senderDomain && accountDomain && senderDomain === accountDomain);
    if (internal) return [];
    const lastAction = String(row.nextAction || row.summary || row.subject || '打开邮件处理');
    return [{
      id: `mail-${messageId}`, signature: `mail:${messageId}:${String(row.updatedAt || '')}`,
      kind: 'mail' as const,
      title: `客户在等回复：${sender}`,
      detail: short(lastAction, 60),
      target: inboxTargetForLocalMessage(messageId), priority: row.priority === 'urgent' ? 1 : row.priority === 'important' ? 2 : 3,
      facts: {
        messageId,
        senderEmail: row.fromEmail ? String(row.fromEmail) : null,
        customerName: row.fromName ? String(row.fromName) : null,
        subject: row.subject ? String(row.subject) : null,
        waitedHours,
        receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : null,
        lastAction: short(lastAction, 120),
        analysis: [row.summary, row.nextAction, row.dueHint].filter(value => typeof value === 'string' && value.trim()).map(value => String(value).trim()).join('\n'),
        mailExcerpt: row.bodyPreview ? String(row.bodyPreview).slice(0, 1200) : null,
      },
    }];
  });
}

/** Inbox todos use the same admission rules as the inbox 待办 counter. */
function todoCandidates(now: number): AssistantCandidate[] {
  const since = new Date(now - MAIL_WINDOW_MS).toISOString();
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = getRawDb().prepare(`SELECT a.message_id AS messageId,a.priority,a.category,a.summary,a.next_action AS nextAction,
        a.due_hint AS dueHint,a.updated_at AS updatedAt,m.subject,m.from_name AS fromName,m.from_email AS fromEmail,
        COALESCE(t.state,'') AS todoState,
        m.received_at AS receivedAt,m.body_preview AS bodyPreview,m.my_role AS myRole,acc.email AS accountEmail
      FROM inbox_mail_analyses a JOIN inbox_messages m ON m.id=a.message_id
      LEFT JOIN inbox_todo_states t ON t.message_id=a.message_id
      LEFT JOIN email_accounts acc ON acc.id=m.account_id
      WHERE a.status='ready' AND COALESCE(t.state,'')<>'done'
        AND COALESCE(m.my_role,'')<>'cc' AND a.category IN ${INBOX_TODO_CATEGORIES}
        AND m.received_at>=?
      ORDER BY CASE a.priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,m.received_at DESC LIMIT 500`)
      .all(since) as Array<Record<string, unknown>>;
  } catch (error) {
    Log.warn('assistant.todo', `读取收件箱待办失败: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }

  // 会话收口：同一联系人+主题只保留最新一封；最新一封是我方已发送时，旧待办视为已处理。
  const latestByKey = latestConversationByContactSubject(since);

  return rows.filter(row => {
    const messageId = Number(row.messageId);
    return conversationStillOpen(messageId, String(row.fromEmail || ''), String(row.subject || ''), latestByKey);
  }).flatMap(row => {
    const messageId = Number(row.messageId);
    if (!messageId) return [];
    const senderDomain = String(row.fromEmail || '').toLowerCase().split('@')[1] || '';
    const accountDomain = String(row.accountEmail || '').toLowerCase().split('@')[1] || '';
    if (row.todoState !== 'open' && senderDomain && accountDomain && senderDomain === accountDomain) return [];
    const subject = String(row.subject || row.summary || '待处理邮件');
    const action = String(row.nextAction || row.summary || '打开邮件处理');
    const received = iso(String(row.receivedAt ?? ''));
    const waitedHours = Number.isFinite(received) ? Math.max(0, Math.floor((now - received) / 3_600_000)) : null;
    return [{
      id: `todo-${messageId}`, signature: `todo:${messageId}:${String(row.updatedAt || '')}`,
      kind: 'task' as const,
      title: short(subject, 60), detail: short(action, 60), target: inboxTargetForLocalMessage(messageId),
      priority: row.priority === 'urgent' ? 1 : row.priority === 'important' ? 2 : 3,
      facts: {
        messageId,
        senderEmail: row.fromEmail ? String(row.fromEmail) : null,
        customerName: row.fromName ? String(row.fromName) : null,
        subject,
        waitedHours,
        receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : null,
        lastAction: short(action, 120),
        analysis: [row.summary, row.nextAction, row.dueHint].filter(value => typeof value === 'string' && value.trim()).map(value => String(value).trim()).join('\n'),
        mailExcerpt: row.bodyPreview ? String(row.bodyPreview).slice(0, 1200) : null,
        items: [{ id: `todo-${messageId}`, title: short(subject, 60), detail: short(action, 80), target: `inbox:${messageId}`, meta: row.dueHint ? String(row.dueHint) : '待处理' }],
        total: 1,
      },
    } satisfies AssistantCandidate];
  });
}

/** 本地补运价与报价后跟进只派生队列视图，完成状态仍写回 inbox_quote_followups。 */
function quoteFollowupCandidates(now: number): AssistantCandidate[] {
  const since = new Date(now - MAIL_WINDOW_MS).toISOString();
  const until = new Date(now + TASK_WINDOW_MS).toISOString();
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = getRawDb().prepare(`SELECT f.followup_id AS followupId,f.message_id AS messageId,f.title,
        f.due_at AS dueAt,f.created_at AS createdAt,m.subject,m.from_name AS fromName,m.from_email AS fromEmail,
        m.received_at AS receivedAt,m.body_preview AS bodyPreview
      FROM inbox_quote_followups f JOIN inbox_messages m ON m.id=f.message_id
      WHERE f.status='open' AND f.due_at<=? AND COALESCE(m.my_role,'')<>'cc'
      ORDER BY f.due_at ASC LIMIT 20`).all(until) as Array<Record<string, unknown>>;
  } catch (error) {
    Log.warn('assistant.quote-followup', `读取本地询价跟进失败: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  const latest = latestConversationByContactSubject(since);
  return rows.flatMap(row => {
    const followupId = String(row.followupId || '');
    const messageId = Number(row.messageId);
    const dueAt = iso(String(row.dueAt || ''));
    const createdAt = iso(String(row.createdAt || ''));
    if (!followupId || !Number.isSafeInteger(messageId) || messageId < 1 || !Number.isFinite(dueAt)) return [];
    const turn = latest.get(conversationKey(String(row.fromEmail || ''), String(row.subject || '')));
    // 客户在我们建立跟进后再次来信时，由更具体的来信待办接手，不继续弹过期跟进。
    if (turn && turn.classification !== 'sent' && Number.isFinite(createdAt) && turn.at > createdAt) return [];
    const overdue = dueAt < now;
    const title = short(String(row.title || row.subject || '客户跟进'), 60) || '客户跟进';
    const detail = overdue ? `已逾期，原定 ${whenLabel(dueAt)}` : `到期 ${whenLabel(dueAt)}`;
    const target = inboxTargetForLocalMessage(messageId);
    const subject = row.subject ? String(row.subject) : null;
    return [{
      id: `quote-followup-${followupId}`,
      signature: `quote-followup:${followupId}:${String(row.dueAt || '')}`,
      kind: 'task' as const,
      title,
      detail,
      target,
      priority: overdue ? 1 : 2,
      facts: {
        messageId,
        followupId,
        senderEmail: row.fromEmail ? String(row.fromEmail) : null,
        customerName: row.fromName ? String(row.fromName) : null,
        subject,
        receivedAt: row.receivedAt ? String(row.receivedAt) : null,
        dueAt: new Date(dueAt).toISOString(),
        lastAction: title,
        source: 'quote_followup',
        items: [{ id: `quote-followup-${followupId}`, title, detail, target, meta: overdue ? '已逾期' : '今天到期' }],
        total: 1,
      },
    } satisfies AssistantCandidate];
  });
}

async function taskCandidates(port: Port | null, now: number): Promise<AssistantCheckGroup> {
  if (!port) return { ok: false, items: [] };
  const result = await port.request<TaskPage>('GET', '/api/crm/tasks?status=open&mine=true&limit=50&offset=0');
  if (!result.ok) return { ok: false, items: [] };
  const items = result.data.items.flatMap(task => {
    const due = iso(task.dueAt);
    if (!Number.isFinite(due) || due > now + TASK_WINDOW_MS) return [];
    const inboxTarget = task.sourceMessageKey
      ? `inbox-center:${task.sourceMessageKey}${task.sourceContactId && task.customerId ? `|${task.sourceContactId}|${task.customerId}` : ''}`
      : `inbox-search:${short(task.title, 60) || '待办'}`;
    return [{
      id: `task-${task.taskId}`,
      title: short(task.title, 60) || '待办需要处理',
      detail: due < now ? `已逾期，原定 ${whenLabel(due)}` : `到期 ${whenLabel(due)}`,
      target: inboxTarget,
      due,
      overdue: due < now,
    }];
  });
  if (!items.length) return { ok: true, items: [] };
  items.sort((left, right) => left.due - right.due);
  const overdueCount = items.filter(item => item.overdue).length;
  return { ok: true, items: [{
    id: 'task-batch', signature: `tasks:${items.map(item => `${item.id}:${item.due}`).join('|')}`,
    kind: 'task' as const,
    title: `待办到期：${items.length} 项`,
    detail: overdueCount ? `${overdueCount} 项已逾期 · 最早 ${whenLabel(items[0]!.due)}` : `最早 ${whenLabel(items[0]!.due)} 到期`,
    target: items[0]!.target,
    priority: overdueCount ? 1 : 2,
    facts: {
      items: items.map(item => ({ id: item.id, title: item.title, detail: item.detail, target: item.target, meta: item.overdue ? '已逾期' : '今天到期' })),
      total: items.length,
      overdueCount,
      dueAt: new Date(items[0]!.due).toISOString(),
      earliestDueAt: new Date(items[0]!.due).toISOString(),
    },
  } satisfies AssistantCandidate] };
}

const QUOTE_FIELD_LABELS: Record<string, string> = {
  pol: '起运港', pod: '目的港', containerTypes: '柜型', quantity: '数量', commodity: '品名',
  carrierPreference: '船司', weight: '重量', incoterm: '贸易条款', targetPrice: '目标价', validity: '有效期',
};

function quoteFieldText(raw: unknown): string {
  if (raw == null) return '';
  if (Array.isArray(raw)) return raw.map(quoteFieldText).filter(Boolean).join(', ');
  if (typeof raw === 'object') {
    const value = (raw as { value?: unknown }).value;
    return value === undefined ? '' : quoteFieldText(value);
  }
  return String(raw).trim();
}

type QuoteFactsCandidate = NonNullable<AssistantReminderFacts['candidates']>[number];

function quoteCandidates(raw: string | null): QuoteFactsCandidate[] {
  try {
    const parsed = raw ? JSON.parse(raw) as unknown : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap(value => {
      if (!value || typeof value !== 'object') return [];
      const row = value as Record<string, unknown>;
      const id = String(row.id ?? '').trim();
      if (!id) return [];
      return [{
        id,
        carrier: row.carrier == null ? null : String(row.carrier),
        pol: row.pol == null ? null : String(row.pol),
        pod: row.pod == null ? null : String(row.pod),
        containerType: row.containerType == null ? null : String(row.containerType),
        price: typeof row.price === 'number' ? row.price : null,
        currency: row.currency == null ? null : String(row.currency),
        validTo: row.validTo == null ? null : String(row.validTo),
      }];
    }).slice(0, 12);
  } catch { /* 损坏的本地报价缓存不阻塞提醒 */ return []; }
}

function quoteFactsFromLocal(row: Record<string, unknown>): AssistantReminderFacts {
  const candidates = quoteCandidates(row.candidatesJson == null ? null : String(row.candidatesJson));
  let selected: QuoteFactsCandidate | null = null;
  try {
    const parsed = row.selectedJson ? JSON.parse(String(row.selectedJson)) as Record<string, unknown> : null;
    if (parsed && typeof parsed.id === 'string') selected = quoteCandidates(JSON.stringify([parsed]))[0] ?? null;
  } catch { /* 未选报价时保持 null */ }
  const chosen = selected ?? candidates[0] ?? null;
  let fields: Record<string, unknown> = {};
  try { fields = row.fieldsJson ? JSON.parse(String(row.fieldsJson)) as Record<string, unknown> : {}; }
  catch { fields = {}; /* 字段缓存损坏时只显示报价条目 */ }
  const fieldSummary = Object.entries(QUOTE_FIELD_LABELS).flatMap(([key, label]) => {
    const value = quoteFieldText(fields[key]);
    return value ? [{ label, value }] : [];
  });
  return {
    messageId: Number(row.messageId),
    quoteCaseId: row.quoteCaseId ? String(row.quoteCaseId) : null,
    customerName: row.fromName ? String(row.fromName) : null,
    customerEmail: row.fromEmail ? String(row.fromEmail) : null,
    subject: row.subject ? String(row.subject) : null,
    analysis: row.summary ? String(row.summary) : null,
    mailExcerpt: row.bodyPreview ? String(row.bodyPreview).slice(0, 1200) : null,
    pol: chosen?.pol ?? (quoteFieldText(fields.pol) || null),
    pod: chosen?.pod ?? (quoteFieldText(fields.pod) || null),
    carrier: chosen?.carrier ?? null,
    containerType: chosen?.containerType ?? (quoteFieldText(fields.containerTypes) || null),
    selectedCandidateId: chosen?.id ?? null,
    price: chosen?.price ?? null,
    currency: chosen?.currency ?? null,
    validTo: chosen?.validTo ?? null,
    fieldSummary,
    candidates,
    receivedAt: row.receivedAt ? String(row.receivedAt) : null,
    source: 'navigator',
  };
}

function inboxSourceAvailable(messageId: number, bodyPreview: unknown): boolean {
  if (String(bodyPreview ?? '').trim()) return true;
  try {
    return fs.existsSync(path.join(path.dirname(DB_PATH), 'bodies', `${messageId}.html`));
  } catch (error) {
    Log.warn('assistant.quote', `检查邮件正文缓存失败 message=${messageId}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function quoteReminderSourceAvailable(reminder: AssistantReminder): boolean {
  if (reminder.kind !== 'quote') return true;
  const match = /^inbox:(\d+)$/.exec(reminder.target);
  if (!match) return true;
  try {
    const row = getRawDb().prepare('SELECT body_preview AS bodyPreview FROM inbox_messages WHERE id=?').get(Number(match[1])) as { bodyPreview?: string | null } | undefined;
    return !!row && inboxSourceAvailable(Number(match[1]), row.bodyPreview);
  } catch (error) {
    Log.warn('assistant.quote', `检查提醒原文失败 target=${reminder.target}: ${error instanceof Error ? error.message : String(error)}`);
    return true;
  }
}

function localQuoteCandidates(now: number): AssistantCandidate[] {
  const since = new Date(now - MAIL_WINDOW_MS).toISOString();
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = getRawDb().prepare(`SELECT c.message_id AS messageId,c.quote_case_id AS quoteCaseId,c.state,
        c.fields_json AS fieldsJson,c.missing_fields_json AS missingJson,c.selected_candidate_json AS selectedJson,
        c.candidates_json AS candidatesJson,c.summary,c.updated_at AS updatedAt,
        m.from_email AS fromEmail,m.from_name AS fromName,m.subject,m.body_preview AS bodyPreview,m.received_at AS receivedAt
      FROM inbox_quote_cards c JOIN inbox_messages m ON m.id=c.message_id
      WHERE c.state IN ('ready','fields_pending','querying','failed') AND COALESCE(m.my_role,'')<>'cc'
      ORDER BY c.updated_at DESC LIMIT 20`).all() as Array<Record<string, unknown>>;
  } catch (error) {
    Log.warn('assistant.quote', `读取本地报价卡失败: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  const latest = latestConversationByContactSubject(since);
  return rows.filter(row => inboxSourceAvailable(Number(row.messageId), row.bodyPreview))
    .filter(row => conversationStillOpen(Number(row.messageId), String(row.fromEmail || ''), String(row.subject || ''), latest)).map(row => {
    const facts = quoteFactsFromLocal(row);
    const candidates = facts.candidates ?? [];
    const customer = String(row.fromName || row.fromEmail || '客户');
    const lane = [facts.pol, facts.pod].filter(Boolean).join('→');
    const hasQuote = !!facts.price;
    const detail = hasQuote
      ? [lane, facts.carrier, facts.containerType, `${facts.currency || 'USD'} ${facts.price}`].filter(Boolean).join(' · ')
      : candidates.length ? `${candidates.length} 条匹配报价 · 待选择` : '等待补充运输需求';
    return {
      id: `inquiry-quote-${row.messageId}`, signature: `inquiry-quote:${String(row.quoteCaseId || row.messageId)}:${String(row.updatedAt)}:${candidates.length}`,
      kind: 'quote' as const,
      title: `${hasQuote || candidates.length ? '报价待你确认' : '询价待补充'}：${short(customer, 24)}`,
      detail: short(detail, 60),
      target: `inbox:${String(row.messageId)}`,
      priority: rows.length && iso(String(row.receivedAt ?? '')) && now - iso(String(row.receivedAt)) > 2 * 60 * 60 * 1000 ? 1 : 2,
      facts,
    } satisfies AssistantCandidate;
  });
}

async function quoteReviewCandidates(port: Port | null, now: number): Promise<AssistantCheckGroup> {
  const local = localQuoteCandidates(now);
  const localCases = new Set(local.map(item => item.facts?.quoteCaseId).filter(Boolean));
  if (!port) return { ok: local.length > 0, items: local };
  const result = await port.request<QuoteReviewPage>('GET', '/api/crm/quote-cases/reviews?status=pending&limit=10&offset=0');
  if (!result.ok) return { ok: local.length > 0, items: local };
  const reviews = result.data.items.filter(item => !localCases.has(item.quoteCaseId)).map(item => {
    const candidate = item.selectedCandidate;
    const lane = [candidate?.pol, candidate?.pod].filter(Boolean).join('→');
    const created = iso(item.createdAt);
    const age = Number.isFinite(created) ? now - created : 0;
    return {
      id: `review-${item.reviewId}`, signature: `review:${item.reviewId}`,
      kind: 'quote' as const,
      title: `报价待你确认：${short(item.customerName || '客户', 24)}`,
      detail: short([lane, candidate?.carrier, candidate?.containerType, candidate?.price == null ? '' : `${candidate.currency || 'USD'} ${candidate.price}`].filter(Boolean).join(' · ') || '等待核对报价', 60),
      target: 'team_review', priority: age > 4 * 60 * 60 * 1000 ? 1 : 2,
      facts: {
        quoteCaseId: item.quoteCaseId, customerName: item.customerName, subject: item.subject,
        pol: candidate?.pol ?? null, pod: candidate?.pod ?? null, carrier: candidate?.carrier ?? null,
        containerType: candidate?.containerType ?? null, price: candidate?.price ?? null, currency: candidate?.currency ?? null,
        selectedCandidateId: candidate?.id ?? null,
        validTo: candidate?.validTo ?? null,
        candidates: item.candidates.slice(0, 12).map(value => ({ id: value.id, carrier: value.carrier, pol: value.pol, pod: value.pod, containerType: value.containerType, price: value.price, currency: value.currency, validTo: value.validTo })),
        receivedAt: Number.isFinite(created) ? new Date(created).toISOString() : null,
        source: 'center',
      },
    } satisfies AssistantCandidate;
  });
  return { ok: true, items: [...local, ...reviews] };
}

async function stalledCandidates(port: Port | null, now: number): Promise<AssistantCheckGroup> {
  if (!port) return { ok: false, items: [] };
  const rows: CenterContactPage['items'] = [];
  for (let offset = 0; ; offset = rows.length) {
    const centerContacts = await port.request<CenterContactPage>('GET', `/api/crm/contacts?scope=all&limit=${CENTER_CONTACT_LIMITS.pageMax}&offset=${offset}`);
    if (!centerContacts.ok) return { ok: false, items: [] };
    rows.push(...centerContacts.data.items);
    if (!centerContacts.data.items.length || rows.length >= centerContacts.data.total) break;
  }
  let activeContacts = new Set<number>();
  try {
    const campaign = await import('./campaign.service');
    if (campaign.hasActiveDevelopmentTask()) return { ok: true, items: [] };
    activeContacts = campaign.activeDevelopmentContactIds();
  } catch (error) {
    Log.warn('assistant.development', `读取开发任务状态失败，按无活动任务继续: ${error instanceof Error ? error.message : String(error)}`);
  }
  const items = rows.flatMap(contact => {
    if (!contact.email || activeContacts.has(contact.contactId)) return [];
    if (['replied', 'bounced', 'autoreply'].includes(contact.touchStatus)) return [];
    const lastAt = Date.parse(contact.lastFollowupAt || contact.createdAt);
    const days = Number.isFinite(lastAt) ? Math.max(0, Math.floor((now - lastAt) / 86_400_000)) : 0;
    const uncontacted = contact.touchStatus === 'uncontacted';
    if (!uncontacted && days < Math.round(STALE_CASE_MS / 86_400_000)) return [];
    return [{
      id: `contact-${contact.customerId}-${contact.contactId}`,
      customerId: contact.customerId,
      contactId: contact.contactId,
      days,
      title: uncontacted ? `待开发：${short(contact.companyName, 40)}` : `跟进停了 ${days} 天：${short(contact.companyName, 40)}`,
      detail: short([contact.country, contact.language, contact.clientType, contact.sourceDetail].filter(Boolean).join(' · ') || '准备首次开发', 80),
      target: `customers:${contact.customerId}:${contact.contactId}`,
      source: contact.source,
      contact,
      uncontacted,
    }];
  });
  if (!items.length) return { ok: true, items: [] };
  items.sort((left, right) => Number(right.uncontacted) - Number(left.uncontacted) || right.days - left.days);
  const unique = [...new Map(items.map(item => [item.customerId, item])).values()];
  const counts = (values: Array<string | null | undefined>) => {
    const map = new Map<string, number>();
    for (const value of values) {
      const label = value?.trim() || '未标记';
      map.set(label, (map.get(label) ?? 0) + 1);
    }
    return [...map.entries()].map(([label, count]) => ({ label, count })).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
  };
  const countries = counts(unique.map(item => item.contact?.country));
  const languages = counts(unique.map(item => item.contact?.language));
  const methods = counts(unique.map(item => item.contact?.sourceDetail || item.contact?.source || item.source));
  const contactable = unique.filter(item => !!item.contact?.email).length;
  const language = languages.find(item => item.label !== '未标记')?.label ?? null;
  const countryText = countries.slice(0, 3).map(item => `${item.label} ${item.count}`).join('、') || '未标记';
  return { ok: true, items: [{
    id: 'followup-batch', signature: `followups:${items.map(item => `${item.id}:${item.days}`).join('|')}`,
    kind: 'followup' as const,
    title: `开发任务：${items.length} 个可开发联系人`,
    detail: `最久 ${items[0]!.days} 天 · ${short(items[0]!.title.replace(/^(待开发|跟进停了 \d+ 天)：/, ''), 40)}`,
    target: 'assistant:followup',
    priority: 2,
    facts: {
      items: items.map(item => ({ id: item.id, title: item.title, detail: item.detail, target: item.target, meta: `停了 ${item.days} 天` })),
      total: items.length,
      maxDays: items[0]!.days,
      plan: {
        channel: '邮件', stage: '重启跟进', language,
        recipients: contactable,
        timing: '建立任务后进入发送中心确认',
        pacing: {
          jitterMinSeconds: SEND_RATE_LIMITS.jitterMinSeconds,
          jitterMaxSeconds: SEND_RATE_LIMITS.jitterMaxSeconds,
          minimumAverageIntervalSeconds: SEND_RATE_LIMITS.minimumAverageIntervalSeconds,
          globalHourlyHard: SEND_RATE_LIMITS.globalHourlyHard,
          accountHourly: SEND_RATE_LIMITS.accountHourly,
          domainHourly: SEND_RATE_LIMITS.domainHourly,
        },
      },
      decisionBasis: [
        `${items.length} 个联系人超过 ${Math.round(STALE_CASE_MS / 86_400_000)} 天未推进，最久 ${items[0]!.days} 天`,
        `按客户去重后 ${unique.length} 个，主要分布：${countryText}`,
        `${contactable} 个客户有可用邮箱；配置时每个客户只预选一位联系人`,
      ],
      distribution: { countries, languages, methods },
    },
  } satisfies AssistantCandidate] };
}

export function createAssistantService(options: AssistantServiceOptions = {}) {
  const clock = options.now ?? (() => Date.now());
  const chat = options.chat ?? chatJson;
  let running = false;

  const snapshot = (): AssistantSnapshot => {
    const settings = assistantSettings();
    const state = assistantState();
    return {
      reminders: listAssistantReminders(clock()).filter(quoteReminderSourceAvailable),
      settings,
      lastCheckedAt: state.lastCheckedAt,
      lastError: state.lastError,
      aiConfigured: currentMailAiMode() === 'live' && isAiConfigured(),
      due: settings.enabled && assistantDue(state.lastCheckedAt, settings.intervalMinutes, clock()),
    };
  };

  const evaluate = async (useModel: boolean, recordCheck: boolean): Promise<AssistantRunResult> => {
    const before = snapshot();
    if (!before.settings.enabled) return { ...before, ran: false };
    if (running) return { ...before, ran: false };
    running = true;
    const now = clock();
    try {
      const port = options.port !== undefined ? options.port : salesWorkflowClient();
      const checks = before.settings.checks;
      const groups = await Promise.all([
        checks.mail ? Promise.resolve({ ok: true, items: mailCandidates(now) }) : Promise.resolve({ ok: true, items: [] }),
        checks.task ? taskCandidates(port, now) : Promise.resolve({ ok: true, items: [] }),
        checks.quoteReview ? quoteReviewCandidates(port, now) : Promise.resolve({ ok: true, items: [] }),
        checks.stalled ? stalledCandidates(port, now) : Promise.resolve({ ok: true, items: [] }),
      ]);
      const enabledGroups = groups.filter((group): group is AssistantCheckGroup => !!group);
      const failed = enabledGroups.filter(group => !group.ok);
      if (failed.length) {
        if (recordCheck) markAssistantRun('failed', '部分提醒来源暂不可用，已保留上次提醒');
        return { ...snapshot(), ran: true };
      }
      const candidates = enabledGroups.flatMap(group => group.items).slice(0, MAX_CANDIDATES);
      if (!candidates.length) {
        saveAssistantReminders([], 'rule', now);
        if (recordCheck) markAssistantRun('empty', null);
        return { ...snapshot(), ran: true };
      }
      let selected = fallbackAssistantSelection(candidates);
      let source: 'ai' | 'rule' = 'rule';
      // Development mock/off modes must not spend real model calls on reminders.
      if (useModel && before.aiConfigured && currentMailAiMode() === 'live') {
        const answer = await chat(SYSTEM_PROMPT, JSON.stringify({ now: new Date(now).toISOString(), candidates }), { feature: 'summary', signal: AbortSignal.timeout(25_000) });
        if (answer.success) {
          selected = assistantSelection(answer.data, candidates);
          source = 'ai';
        } else {
          if (recordCheck) markAssistantRun('rule', short(answer.error, 200));
          saveAssistantReminders(selected, 'rule', now);
          return { ...snapshot(), ran: true };
        }
      }
      saveAssistantReminders(selected, source, now);
      if (recordCheck) markAssistantRun(source, null);
      return { ...snapshot(), ran: true };
    } catch (error) {
      Log.warn('assistant.run', `巡检失败: ${error instanceof Error ? error.message : String(error)}`);
      if (recordCheck) markAssistantRun('failed', '巡检暂不可用');
      return { ...snapshot(), ran: false };
    } finally { running = false; }
  };

  const run = async (force = false): Promise<AssistantRunResult> => {
    const before = snapshot();
    if (!before.settings.enabled) return { ...before, ran: false };
    if (!force && !before.due) return { ...before, ran: false };
    return evaluate(before.aiConfigured, true);
  };

  /** Source changes refresh reminders immediately with rules; the model keeps its configured cadence. */
  const wake = async (): Promise<AssistantRunResult> => {
    const before = snapshot();
    if (!before.settings.enabled) return { ...before, ran: false };
    const result = await evaluate(before.aiConfigured && before.due, before.due);
    return sameReminderView(before.reminders, result.reminders) ? { ...result, ran: false } : result;
  };

  /** Full work queue straight from the source tables; unlike reminders it is not capped by model selection. */
  const queue = async (): Promise<AssistantReminder[]> => {
    const now = clock();
    const port = options.port !== undefined ? options.port : salesWorkflowClient();
    const groups = await Promise.all([
      quoteReviewCandidates(port, now),
      Promise.resolve({ ok: true, items: quoteFollowupCandidates(now) }),
      Promise.resolve({ ok: true, items: mailCandidates(now) }),
      Promise.resolve({ ok: true, items: todoCandidates(now) }),
      taskCandidates(port, now),
      stalledCandidates(port, now),
    ]);
    const createdAt = new Date(now).toISOString();
    let dismissed = new Set<string>();
    try {
      const rows = getRawDb().prepare('SELECT signature FROM assistant_queue_dismissals WHERE dismissed_at > ?')
        .all(new Date(now - QUEUE_DISMISS_HOLD_MS).toISOString()) as Array<{ signature: string }>;
      dismissed = new Set(rows.map(row => row.signature));
    } catch (error) {
      Log.warn('assistant.queue', `读取删除记录失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    // The same mail can be both "reply" and "todo"; keep one queue row per message so
    // counts and tabs agree with the deduped "all" view.
    const seenMessages = new Set<number>();
    return groups.filter(group => group.ok).flatMap(group => group.items).filter(item => {
      const messageId = item.facts?.messageId;
      if (!Number.isSafeInteger(messageId)) return true;
      if (seenMessages.has(messageId as number)) return false;
      seenMessages.add(messageId as number);
      return true;
    }).filter(item => !dismissed.has(item.signature)).slice(0, 200).map(item => ({
      reminderId: `queue:${item.signature}`,
      kind: item.kind,
      title: item.title,
      detail: item.detail,
      target: item.target,
      priority: item.priority,
      source: 'rule' as const,
      createdAt,
      facts: item.facts,
    }));
  };

  /** Complete one source item without deleting its mail or unrelated facts. */
  const completeQueueItem = async (input: AssistantQueueMutation): Promise<AssistantReminder[]> => {
    const now = clock();
    const messageId = Number(input?.messageId);
    const followupId = typeof input?.followupId === 'string' ? input.followupId.trim() : '';
    if (!followupId && (!Number.isSafeInteger(messageId) || messageId < 1)) throw new Error('完成参数无效');
    const db = getRawDb();
    if (followupId) {
      completeInboxQuoteFollowup(followupId,new Date(now).toISOString());
    } else {
      db.prepare(`INSERT INTO inbox_todo_states(message_id,state,operation_key,updated_at)
        VALUES(?,'done',?,CURRENT_TIMESTAMP)
        ON CONFLICT(message_id) DO UPDATE SET state='done',operation_key=excluded.operation_key,updated_at=CURRENT_TIMESTAMP`)
        .run(messageId, `assistant-done-${messageId}-${now}`);
    }
    return queue();
  };

  /** Remove a queue item for good; mail items also lose their local labels and todo state. */
  const deleteQueueItem = async (input: AssistantQueueMutation): Promise<AssistantReminder[]> => {
    const now = clock();
    const messageId = Number(input?.messageId);
    const followupId = typeof input?.followupId === 'string' ? input.followupId.trim() : '';
    const signature = typeof input?.signature === 'string' ? input.signature.trim() : '';
    if (!Number.isSafeInteger(messageId) && !followupId && !signature) throw new Error('删除参数无效');
    const db = getRawDb();
    if (followupId) {
      completeInboxQuoteFollowup(followupId,new Date(now).toISOString());
    }
    const mailExists = !followupId && Number.isSafeInteger(messageId) && messageId > 0
      ? db.prepare('SELECT 1 FROM inbox_messages WHERE id=?').get(messageId)
      : undefined;
    if (mailExists) {
      db.prepare(`INSERT INTO inbox_todo_states(message_id,state,operation_key,updated_at)
        VALUES(?,'done',?,CURRENT_TIMESTAMP)
        ON CONFLICT(message_id) DO UPDATE SET state='done',operation_key=excluded.operation_key,updated_at=CURRENT_TIMESTAMP`)
        .run(messageId, `assistant-delete-${messageId}-${now}`);
      db.prepare('DELETE FROM inbox_message_labels WHERE message_id=?').run(messageId);
      db.prepare('DELETE FROM inbox_label_candidates WHERE message_id=?').run(messageId);
    }
    if (signature) {
      db.prepare(`INSERT INTO assistant_queue_dismissals(signature,dismissed_at) VALUES(?,?)
        ON CONFLICT(signature) DO UPDATE SET dismissed_at=excluded.dismissed_at`)
        .run(signature, new Date(now).toISOString());
    }
    return queue();
  };

  const dismiss = (reminderId: string): AssistantSnapshot => {
    if (typeof reminderId === 'string' && reminderId) dismissAssistantReminder(reminderId);
    return snapshot();
  };

  const updateSettings = (patch: Partial<AssistantSettings>): AssistantSnapshot => {
    const clean: Partial<AssistantSettings> = {};
    if (typeof patch.enabled === 'boolean') clean.enabled = patch.enabled;
    if (Number.isSafeInteger(patch.intervalMinutes) && Number(patch.intervalMinutes) >= 5 && Number(patch.intervalMinutes) <= 1440) clean.intervalMinutes = Number(patch.intervalMinutes);
    if (patch.checks && typeof patch.checks === 'object') clean.checks = patch.checks;
    if (typeof patch.systemNotifications === 'boolean') clean.systemNotifications = patch.systemNotifications;
    saveAssistantSettings(clean);
    return snapshot();
  };

  return { snapshot, run, wake, queue, dismiss, completeQueueItem, deleteQueueItem, updateSettings };
}

export type AssistantService = ReturnType<typeof createAssistantService>;
