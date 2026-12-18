// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantReminders } from '../../src/renderer/components/AssistantReminders';
import { ONLINE_CHANNELS } from '../../src/shared/online-crm';

const snapshot = {
  reminders: [],
  settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true },
  lastCheckedAt: '2026-12-04T01:00:00.000Z', lastError: null, aiConfigured: false, due: false,
};
const queueItem = {
  reminderId: 'queue:todo:101', kind: 'task' as const, title: '处理 RFQ', detail: '回复报价', target: 'inbox:101',
  priority: 2, source: 'rule' as const, createdAt: '2026-12-04T01:00:00.000Z',
  facts: { messageId: 101, subject: 'RFQ', lastAction: '回复报价', items: [{ id: 'todo-101', title: 'RFQ', detail: '回复报价', target: 'inbox:101' }], total: 1 },
};
const followupItem = {
  reminderId: 'queue:quote-followup:followup-102', kind: 'task' as const, title: '报价后跟进：MSC / Shanghai→Hamburg', detail: '到期 12-05 10:00', target: 'inbox:102',
  priority: 2, source: 'rule' as const, createdAt: '2026-12-04T01:00:00.000Z',
  facts: { messageId: 102, followupId: 'followup-102', subject: 'Quote request', dueAt: '2026-12-05T02:00:00.000Z', source: 'quote_followup', items: [{ id: 'quote-followup-followup-102', title: '报价后跟进', detail: '到期', target: 'inbox:102' }], total: 1 },
};

describe('assistant inbox linkage', () => {
  let root: Root; let host: HTMLDivElement; let query: QueryClient;
  let queueItems: Array<typeof queueItem | typeof followupItem> = [queueItem];
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
    if (channel === 'assistant:queue') return { success: true, data: queueItems };
    if (channel === 'inbox:todoState') return { success: true, data: { messageId: 101, state: 'done', changed: true } };
    if (channel === 'assistant:complete') return { success: true, data: [] };
    if (channel === 'inbox:taskRef') return { success: true, data: { customerId: 'customer-101', contactId: 7, messageKey: 'center-message-101', threadKey: 'rfq', title: '处理 RFQ' } };
    if (channel === ONLINE_CHANNELS.TASK_LIST) return { ok: true, data: { items: [{ taskId: 'task-101', customerId: 'customer-101', status: 'open', sourceMessageKey: 'center-message-101', version: 1, title: '处理 RFQ', dueAt: '2026-12-05T01:00:00.000Z', createdAt: '2026-12-04T01:00:00.000Z' }], total: 1 } };
    if (channel === ONLINE_CHANNELS.TASK_COMPLETE) return { ok: true, data: { taskId: 'task-101', status: 'completed' } };
    return { success: true, data: null };
  });

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: () => () => {} } });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queueItems = [queueItem];
  });
  afterEach(async () => { await act(async () => root.unmount()); query.clear(); host.remove(); invoke.mockClear(); });
  async function mount(): Promise<void> {
    await act(async () => root.render(<QueryClientProvider client={query}><AntApp><AssistantReminders variant="workspace" /></AntApp></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  }

  it('completes the linked center follow-up task when home marks a mail todo done', async () => {
    await mount();
    const box = host.querySelector<HTMLButtonElement>('aside [role="checkbox"]')!;
    expect(box).toBeTruthy();
    await act(async () => { box.click(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(invoke).toHaveBeenCalledWith('inbox:todoState', expect.objectContaining({ messageId: 101, state: 'done' }));
    expect(invoke).toHaveBeenCalledWith('inbox:taskRef', 101);
    expect(invoke.mock.calls.some(([channel]) => channel === ONLINE_CHANNELS.TASK_COMPLETE)).toBe(true);
  });

  it('completes the linked center task when the home queue deletes the same mail', async () => {
    await mount();
    const remove = host.querySelector<HTMLButtonElement>('aside button[aria-label^="删除"]')!;
    expect(remove).toBeTruthy();
    await act(async () => { remove.click(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(invoke).toHaveBeenCalledWith('assistant:delete', expect.objectContaining({ messageId: 101 }));
    expect(invoke.mock.calls.some(([channel]) => channel === ONLINE_CHANNELS.TASK_COMPLETE)).toBe(true);
  });

  it('completes an overdue local quote followup through its followup id', async () => {
    queueItems = [followupItem];
    await mount();
    const box = host.querySelector<HTMLButtonElement>('aside [role="checkbox"]')!;
    expect(box).toBeTruthy();
    await act(async () => { box.click(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(invoke).toHaveBeenCalledWith('assistant:complete', { followupId: 'followup-102' });
    expect(invoke).not.toHaveBeenCalledWith('inbox:todoState', expect.objectContaining({ messageId: 102 }));
  });
});
