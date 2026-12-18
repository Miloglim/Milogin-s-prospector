import { ipcMain } from 'electron';
import { IPC } from '../contract';
import { buildLeadPlan } from '../services/lead-plan.service';
import { generateGroupEmailDraft } from '../services/ai.service';
import { resolveCenterSendContacts } from '../services/center-send.service';
import { Log } from '../logger';
import { getOnlineCrmAdapter } from './online-crm.ipc';
import type { TaskPage } from '../../shared/online-crm';
import { TASK_ROUTES, type OpenTaskCustomerSummary, type OpenTaskSummary } from '../../../server/core/tasks';
import type { CenterContactRef } from '../../shared/online-crm';
import type { LeadPlanDraft } from '../../shared/lead-plan';
import { latestInboundMessageIdForEmail } from '../services/inbox.service';

const OPEN_TASK_PAGE = 100;
const OPEN_TASK_MAX_PAGES = 5;

async function openTaskSummary(): Promise<{ ids: Set<string>; tasks: OpenTaskSummary[]; ok: boolean }> {
  const ids = new Set<string>();
  const tasks: OpenTaskSummary[] = [];
  try {
    const adapter = getOnlineCrmAdapter();
    const summary = await adapter.request<OpenTaskCustomerSummary>('GET', TASK_ROUTES.openCustomers);
    if (summary.ok && Array.isArray(summary.data.tasks)) {
      for (const id of summary.data.customerIds) if (id) ids.add(id);
      tasks.push(...summary.data.tasks);
      return { ids, tasks, ok: true };
    }
    // Older centers do not have the aggregate route; keep the bounded fallback.
    for (let page = 0; page < OPEN_TASK_MAX_PAGES; page += 1) {
      const result = await adapter.request<TaskPage>('GET', `/api/crm/tasks?status=open&mine=true&limit=${OPEN_TASK_PAGE}&offset=${page * OPEN_TASK_PAGE}`);
      if (!result.ok) return { ids, tasks, ok: false };
      for (const task of result.data.items) {
        if (!task.customerId) continue;
        ids.add(task.customerId);
        tasks.push({ taskId: task.taskId, customerId: task.customerId, dueAt: task.dueAt, title: task.title, version: task.version });
      }
      if (result.data.items.length < OPEN_TASK_PAGE || (page + 1) * OPEN_TASK_PAGE >= result.data.total) break;
    }
  } catch (error) {
    Log.warn('leadPlan.ipc', `读取已安排任务失败，暂停线索编排: ${error instanceof Error ? error.message : String(error)}`);
    return { ids, tasks, ok: false };
  }
  return { ids, tasks, ok: true };
}

export function registerLeadPlanIPC(): void {
  ipcMain.removeHandler(IPC.LEAD_PLAN.get);
  ipcMain.handle(IPC.LEAD_PLAN.get, async () => {
    try {
      const summary = await openTaskSummary();
      if (!summary.ok) return { success: false, error: '任务状态暂不可用，暂不生成线索编排' };
      const plan = buildLeadPlan(Date.now(), summary.ids, summary.tasks);
      if (plan.success) {
        const reply = plan.data.buckets.find(bucket => bucket.key === 'reply');
        if (reply) for (const item of reply.items) item.messageId = latestInboundMessageIdForEmail(item.email) ?? undefined;
      }
      return plan;
    } catch (error) {
      Log.warn('leadPlan.ipc', `线索编排失败: ${error instanceof Error ? error.message : String(error)}`);
      return { success: false, error: '线索编排暂不可用' };
    }
  });
  ipcMain.handle(IPC.LEAD_PLAN.draft, async (_event, input: unknown) => {
    try {
      const value = input && typeof input === 'object' && !Array.isArray(input) ? input as { refs?: unknown } : {};
      const refs = Array.isArray(value.refs)
        ? value.refs.filter((ref): ref is CenterContactRef => !!ref && typeof ref === 'object' && Number.isSafeInteger((ref as CenterContactRef).contactId) && typeof (ref as CenterContactRef).customerId === 'string')
        : [];
      if (!refs.length || refs.length > 50) return { success: false, error: '请选择 1-50 位客户生成开发信' };
      const contacts = resolveCenterSendContacts(refs.slice(0, 50));
      if (!contacts.success) return { success: false, error: contacts.error };
      const languages = contacts.data.map(contact => String(contact.language || 'EN').toUpperCase());
      const language = ['EN', 'ES', 'PT'].sort((left, right) => languages.filter(value => value === right).length - languages.filter(value => value === left).length)[0] ?? 'EN';
      const generated = await generateGroupEmailDraft({
        language,
        companies: contacts.data.map(contact => contact.companyName).filter(Boolean),
        countries: contacts.data.map(contact => contact.country || '').filter(Boolean),
        count: contacts.data.length,
      });
      if (!generated.success) return { success: false, error: generated.error };
      const match = /^\s*SUBJECT\s*:\s*(.+?)\s*\n([\s\S]+)$/i.exec(generated.data.trim());
      if (!match) return { success: false, error: 'AI 返回的开发信缺少主题行，请重试' };
      const subject = match[1]!.trim();
      const body = match[2]!.trim();
      if (![subject, body].join('\n').includes('{{company}}') || !body.includes('{{firstName}}') || !body.includes('{{country}}')) {
        return { success: false, error: 'AI 返回的开发信缺少合并变量，请重试' };
      }
      const draft: LeadPlanDraft = { subject, body, language, sampleCount: contacts.data.length };
      return { success: true, data: draft };
    } catch (error) {
      Log.warn('leadPlan.ipc', `生成开发信失败: ${error instanceof Error ? error.message : String(error)}`);
      return { success: false, error: '生成开发信失败，请稍后重试' };
    }
  });
}
