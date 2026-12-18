// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LeadPlanPanel } from '../../src/renderer/components/LeadPlanPanel';

const plan = {
  generatedAt: '2026-12-04T08:00:00.000Z', total: 3,
  buckets: [
    { key: 'reply', title: '客户已回复', hint: '先看邮件', action: 'reply', count: 1, items: [{ contactId: 1, customerId: 'c1', name: 'Ana', company: 'Reply Co', email: 'ana@example.test', country: 'Brazil', reason: '客户已回复', messageId: 201 }] },
    { key: 'overdue', title: '任务已逾期', hint: '补做', action: 'open', count: 1, items: [{ contactId: 3, customerId: 'c3', name: 'Caio', company: 'Late Co', email: 'caio@example.test', country: 'Brazil', reason: '任务已逾期', taskId: 'task-3', taskVersion: 2, taskDueAt: '2026-12-03T08:00:00.000Z' }] },
    { key: 'never', title: '从未触达', hint: '可批量开发', action: 'createCampaign', count: 1, items: [{ contactId: 2, customerId: 'c2', name: 'Bia', company: 'Cold Co', email: 'bia@example.test', country: 'Chile', reason: '从未触达' }] },
    { key: 'stalled', title: '跟进停滞', hint: '重新联系', action: 'createTasks', count: 0, items: [] },
    { key: 'active', title: '阶段推进中', hint: '继续推进', action: 'open', count: 0, items: [] },
  ],
};

describe('lead plan panel', () => {
  let root: Root; let host: HTMLDivElement; let query: QueryClient;
  const invoke = vi.fn(async (channel: string) => channel === 'leadPlan:get'
    ? { success: true, data: plan }
    : channel === 'leadPlan:draft'
      ? { success: true, data: { subject: 'Hello {{company}}', body: 'Hi {{firstName}}, welcome to {{country}}.', language: 'EN', sampleCount: 1 } }
      : { success: true, data: null });
  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: () => () => {} } });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(<QueryClientProvider client={query}><AntApp><LeadPlanPanel open onClose={() => {}} /></AntApp></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
  });
  afterEach(async () => { await act(async () => root.unmount()); query.clear(); host.remove(); invoke.mockClear(); });

  it('shows the user-scope plan and a development action for never-contacted leads', () => {
    expect(document.body.textContent).toContain('线索编排');
    expect(document.body.textContent).toContain('我的线索 + 分配线索');
    expect(document.body.textContent).toContain('客户已回复');
    expect(document.body.textContent).toContain('Reply Co');
    expect(document.body.textContent).toContain('去回复');
    expect(document.body.textContent).toContain('Cold Co');
    expect(Array.from(document.body.querySelectorAll('button')).some(button => button.textContent?.includes('AI 起草开发信'))).toBe(true);
    expect(Array.from(document.body.querySelectorAll('button')).some(button => button.textContent?.includes('批量顺延到明天'))).toBe(true);
    expect(Array.from(document.body.querySelectorAll('button')).some(button => button.textContent?.includes('一键处理建议'))).toBe(true);
  });

  it('hands the AI draft and never-contacted list to the campaign preset after adoption', async () => {
    const draft = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('AI 起草开发信'))!;
    await act(async () => { draft.click(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(document.body.textContent).toContain('AI 开发信草稿');
    expect(Array.from(document.querySelectorAll<HTMLInputElement>('input')).some(input => input.value === 'Hello {{company}}')).toBe(true);
    await act(async () => {
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('采用并去发送中心'))!.click();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(localStorage.getItem('lead-plan-draft-preset')).toContain('Hello {{company}}');
    expect(localStorage.getItem('dev-letter-preset')).toContain('"ids":[2]');
  });
});
