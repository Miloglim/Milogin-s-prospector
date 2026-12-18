import { failResult, okResult, type Result } from '../errors';
import { getCenterSendPort, type CenterSendContact } from './center-send.service';
import type { LeadPlan, LeadPlanBucket, LeadPlanBucketKey, LeadPlanItem } from '../../shared/lead-plan';
import type { OpenTaskSummary } from '../../../server/core/tasks';

const DAY_MS = 24 * 60 * 60 * 1000;
const STALL_DAYS = 14;
const ITEM_LIMIT = 50;
const ACTIVE_STAGES = new Set(['quoting', 'trial', 'cooperating']);

function contactName(contact: CenterSendContact): string {
  return [contact.firstName, contact.lastName].filter(Boolean).join(' ') || contact.email.split('@')[0] || '未命名联系人';
}

function item(contact: CenterSendContact, reason: string, task?: OpenTaskSummary): LeadPlanItem {
  return {
    contactId: contact.id,
    customerId: contact.centerReference.customerId,
    name: contactName(contact),
    company: contact.companyName,
    email: contact.email,
    country: contact.country,
    reason,
    dueAt: contact.attentionDueAt ?? null,
    lastFollowupAt: contact.lastFollowupAt ?? null,
    ...(task ? { taskId: task.taskId, taskVersion: task.version, taskDueAt: task.dueAt } : {}),
  };
}

function bucketOf(contact: CenterSendContact, never: Set<number>, inCampaign: Set<number>, now: number): { key: LeadPlanBucketKey; reason: string } | null {
  if (contact.touchStatus === 'replied' || contact.attentionReason === 'reply') {
    return { key: 'reply', reason: '客户已回复，优先处理' };
  }
  const due = contact.attentionDueAt ? Date.parse(contact.attentionDueAt) : NaN;
  if (contact.attentionReason === 'task' && Number.isFinite(due) && due < now) {
    return { key: 'overdue', reason: '跟进任务已逾期' };
  }
  if (never.has(contact.id) && !inCampaign.has(contact.id) && contact.email.includes('@')) {
    return { key: 'never', reason: '从未触达，可安排首次开发' };
  }
  const last = contact.lastFollowupAt ? Date.parse(contact.lastFollowupAt) : NaN;
  if (!never.has(contact.id) && Number.isFinite(last) && now - last >= STALL_DAYS * DAY_MS) {
    return { key: 'stalled', reason: `已 ${Math.floor((now - last) / DAY_MS)} 天没有跟进` };
  }
  if (contact.relationshipStage && ACTIVE_STAGES.has(contact.relationshipStage)) {
    return { key: 'active', reason: '报价/试单/合作阶段，继续推进' };
  }
  return null;
}

const EMPTY_BUCKETS: Array<Pick<LeadPlanBucket, 'key' | 'title' | 'hint' | 'action'>> = [
  { key: 'reply', title: '客户已回复', hint: '先看邮件，再决定回复或推进阶段', action: 'reply' },
  { key: 'overdue', title: '任务已逾期', hint: '打开客户处理或延期原任务，避免重复创建', action: 'open' },
  { key: 'never', title: '从未触达', hint: '可批量创建开发任务，发送前仍需人工确认', action: 'createCampaign' },
  { key: 'stalled', title: '跟进停滞', hint: '重新建立联系，避免线索沉默', action: 'createTasks' },
  { key: 'active', title: '阶段推进中', hint: '报价、试单、合作客户继续推进', action: 'open' },
];

export function buildLeadPlan(now = Date.now(), scheduledCustomerIds: ReadonlySet<string> = new Set(), openTasks: readonly OpenTaskSummary[] = []): Result<LeadPlan> {
  const port = getCenterSendPort();
  if (!port) return failResult('中心联系人尚未就绪');
  const contacts = port.contacts();
  if (!contacts.success) return contacts;
  const stats = port.stats();
  if (!stats.success) return stats;
  const never = new Set(stats.data.neverIds);
  const inCampaign = new Set(stats.data.inCampaign.map(item => item.id));
  const grouped = new Map<LeadPlanBucketKey, LeadPlanItem[]>();
  const seen = new Set<number>();
  let scheduled = 0;
  const overdueByCustomer = new Map<string, OpenTaskSummary>();
  for (const task of openTasks) {
    const due = Date.parse(task.dueAt);
    const current = overdueByCustomer.get(task.customerId);
    if (!Number.isFinite(due) || due >= now) continue;
    if (!current || due < Date.parse(current.dueAt)) overdueByCustomer.set(task.customerId, task);
  }
  for (const contact of contacts.data) {
    if (!Number.isSafeInteger(contact.id) || contact.id <= 0 || seen.has(contact.id)) continue;
    const bucket = bucketOf(contact, never, inCampaign, now);
    if (!bucket) continue;
    if (scheduledCustomerIds.has(contact.centerReference.customerId) && bucket.key !== 'reply' && bucket.key !== 'overdue') {
      scheduled += 1;
      continue;
    }
    seen.add(contact.id);
    const list = grouped.get(bucket.key) ?? [];
    list.push(item(contact, bucket.reason, bucket.key === 'overdue' ? overdueByCustomer.get(contact.centerReference.customerId) : undefined));
    grouped.set(bucket.key, list);
  }
  const buckets: LeadPlanBucket[] = EMPTY_BUCKETS.map(bucket => {
    const items = (grouped.get(bucket.key) ?? []).sort((left, right) => {
      const leftDue = left.dueAt ? Date.parse(left.dueAt) : Number.MAX_SAFE_INTEGER;
      const rightDue = right.dueAt ? Date.parse(right.dueAt) : Number.MAX_SAFE_INTEGER;
      return leftDue - rightDue || left.name.localeCompare(right.name, 'zh-CN');
    });
    return { ...bucket, count: items.length, items: items.slice(0, ITEM_LIMIT) };
  });
  return okResult({ generatedAt: new Date(now).toISOString(), total: seen.size, scheduled, buckets });
}
