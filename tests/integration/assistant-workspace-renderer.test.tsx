// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantReminders } from '../../src/renderer/components/AssistantReminders';
import { clearMailBodyCache } from '../../src/renderer/lib/mail-body-cache';

const snapshot = {
  reminders: [
    {
      reminderId: 'mail-1', kind: 'mail', title: '客户在等回复：Acme', detail: '已等 6 小时',
      target: 'inbox:1', priority: 1, source: 'ai', createdAt: '2026-11-19T01:00:00.000Z',
      facts: { senderEmail: 'buyer@acme.com', customerName: 'Acme', subject: 'RFQ 40HQ', waitedHours: 6, lastAction: '想要目的港费用', analysis: '客户在等报价。', mailExcerpt: 'Please quote.\n\nPOL: Shanghai\n&#128222; C: 123\n[cid:image001.png@example]' },
    },
    {
      reminderId: 'quote-1', kind: 'quote', title: '报价待你确认：Nordwind', detail: 'Shanghai -> Hamburg · CMA · USD 1800',
      target: 'inbox:2', priority: 2, source: 'ai', createdAt: '2026-11-19T02:00:00.000Z',
      facts: {
        messageId: 2,
        customerName: 'Nordwind', customerEmail: 'buyer@nordwind.de', subject: '询价 Shanghai -> Hamburg', pol: 'Shanghai', pod: 'Hamburg',
        carrier: 'CMA', containerType: '40HQ', price: 1800, currency: 'USD', validTo: '2026-11-30', selectedCandidateId: 'c1', candidates: [
          { id: 'c1', carrier: 'CMA', pol: 'Shanghai', pod: 'Hamburg', containerType: '40HQ', price: 1800, currency: 'USD', validTo: '2026-11-30', sourceGroup: '欧地航线群', sender: 'Navigator 航管', msgTime: '2026-11-19T01:00:00.000Z', status: '当前生效', messageText: 'Shanghai to Hamburg USD 1800/40HQ', imageName: 'source.png' },
          { id: 'c2', carrier: 'MSC', pol: 'Shanghai', pod: 'Hamburg', containerType: '40HQ', price: 1900, currency: 'USD', validTo: '2026-11-30' },
        ],
      },
    },
    {
      reminderId: 'task-1', kind: 'task', title: '待办到期：2 项', detail: '2 项已逾期',
      target: 'customers:a:1', priority: 2, source: 'rule', createdAt: '2026-11-19T03:00:00.000Z',
      facts: { total: 2, items: [
        { id: 't1', title: '待办：核对条款', detail: '逾期 1 天', target: 'customers:a:1', meta: '逾期 1 天' },
        { id: 't2', title: '待办：补跟进', detail: '今天到期', target: 'customers:b:1', meta: '今天到期' },
      ] },
    },
  ],
  settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true },
  lastCheckedAt: '2026-11-19T01:00:00.000Z', lastError: null, aiConfigured: true, due: false,
};

describe('assistant workspace', () => {
  let root: Root; let host: HTMLDivElement; let query: QueryClient;
  const invoke = vi.fn();
  const defaultInvoke = async (channel: string) => {
    if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
    if (channel === 'inbox:getBody') return { success: true, data: '<html><body><p>Complete RFQ body: 2 x 40HQ Shanghai to Hamburg.</p></body></html>' };
    if (channel === 'rates:image') return { ok: true, data: 'data:image/png;base64,QUJD' };
    return { success: true, data: null };
  };

  beforeEach(async () => {
    clearMailBodyCache();
    invoke.mockReset();
    invoke.mockImplementation(defaultInvoke);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: () => () => {} } });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(<QueryClientProvider client={query}><AntApp><AssistantReminders variant="workspace" /></AntApp></QueryClientProvider>));
  });
  afterEach(async () => { await act(async () => root.unmount()); query.clear(); host.remove(); invoke.mockClear(); });

  it('shows a task queue and the selected task detail without a chat input', () => {
    expect(host.querySelector('[aria-label="任务队列"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="任务详情"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="线索编排"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="自动开发信"]')).toBeTruthy();
    expect(host.textContent).toContain('RFQ 40HQ');
    const mailRow = Array.from(host.querySelectorAll<HTMLButtonElement>('aside button')).find(button => button.textContent?.includes('RFQ 40HQ'))!;
    act(() => mailRow.click());
    expect(host.textContent).toContain('buyer@acme.com');
    expect(host.querySelector('textarea')).toBeNull();
    const excerpt = host.querySelector<HTMLElement>('.assistant-detail-mail-excerpt');
    expect(excerpt?.className).toContain('whitespace-pre-wrap');
    expect(excerpt?.textContent).toContain('Please quote.\n\nPOL: Shanghai');
    expect(excerpt?.textContent).toContain('📞 C: 123');
    expect(excerpt?.textContent).not.toContain('[cid:');
  });

  it('waits for the complete queue instead of flashing the smaller summary count', async () => {
    await act(async () => root.unmount());
    let resolveQueue: ((value: unknown) => void) | undefined;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
      if (channel === 'assistant:queue') return new Promise(resolve => { resolveQueue = resolve; });
      return { success: true, data: null };
    });
    root = createRoot(host);
    await act(async () => {
      root.render(<QueryClientProvider client={query}><AntApp><AssistantReminders variant="workspace" /></AntApp></QueryClientProvider>);
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    expect(host.querySelector('.assistant-loading')).toBeTruthy();
    expect(host.querySelector('[aria-label="任务队列"]')).toBeNull();
    const complete = Array.from({ length: 40 }, (_, index) => ({
      reminderId: `queue:mail:${index + 1}`, kind: 'mail' as const, title: `客户邮件 ${index + 1}`, detail: '等待回复',
      target: `inbox:${index + 1}`, priority: 2 as const, source: 'rule' as const, createdAt: '2026-12-17T01:00:00.000Z',
      facts: { messageId: index + 1, subject: `客户邮件 ${index + 1}` },
    }));
    await act(async () => { resolveQueue?.({ success: true, data: complete }); await new Promise(resolve => setTimeout(resolve, 10)); });

    expect(host.querySelector('.assistant-loading')).toBeNull();
    const allTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.startsWith('全部'));
    expect(allTab?.textContent).toContain('40');
    expect(host.textContent).toContain('客户邮件 40');
  });

  it('filters to quotes and renders candidates in the detail panel', async () => {
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => quoteTab.click());
    expect(host.querySelector('[aria-label="任务详情"] .assistant-detail-head')).toBeNull();
    expect(host.querySelector('button[aria-label="删除"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="打开邮件"]')).toBeTruthy();
    expect(host.querySelector('.assistant-quote-open-mail')?.textContent).toContain('打开原邮件');
    expect(host.textContent).toContain('Nordwind');
    expect(host.textContent).toContain('公司运价');
    expect(host.textContent).toContain('USD 1,900');
    const carrierLabel = Array.from(host.querySelectorAll('label')).find(label => label.textContent?.includes('船司'));
    expect(carrierLabel?.querySelector('input')?.value).toBe('CMA');
    expect(host.textContent).toContain('Agent 解析并查价');
    expect(host.querySelector('.assistant-quote-nav-head')?.textContent).toContain('公司运价');
    expect(host.querySelector('.assistant-quote-nav-head')?.textContent).toContain('Navigator');
    expect(Array.from(host.querySelectorAll('.assistant-quote-rate-head > span')).map(node => node.textContent).filter(Boolean))
      .toEqual(['承运人', '起运 / 目的', '柜型', 'ETD', '有效期', '海运价']);
    const firstRate = host.querySelector<HTMLElement>('.assistant-quote-rate-row');
    expect(firstRate?.querySelector('.assistant-quote-rate-choice')).toBeTruthy();
    expect(firstRate?.querySelector('.assistant-quote-rate-price')?.textContent).toBe('USD 1,800');
    expect(Array.from(firstRate?.querySelectorAll('.assistant-quote-rate-lane b') ?? []).map(node => node.textContent))
      .toEqual(['Shanghai', 'Hamburg']);
    const sourceStatus = host.querySelector('.assistant-quote-source-status');
    expect(sourceStatus?.textContent).toContain('群聊台账已查 2');
    expect(sourceStatus?.textContent).toContain('公司内询未接入');
    expect(sourceStatus?.textContent).toContain('船司线上未接入');
    expect(sourceStatus?.textContent).toContain('现舱未接入');
    const detail = firstRate?.parentElement?.querySelector<HTMLDetailsElement>('.assistant-quote-rate-detail');
    expect(detail?.querySelector('summary')?.textContent).toContain('来源详情');
    await act(async () => { detail!.open = true; detail!.dispatchEvent(new Event('toggle', { bubbles: true })); });
    expect(detail?.textContent).toContain('欧地航线群');
    expect(detail?.textContent).toContain('Navigator 航管');
    expect(detail?.textContent).toContain('Shanghai to Hamburg USD 1800/40HQ');
    await vi.waitFor(() => expect(invoke.mock.calls.some(call => call[0] === 'rates:image' && call[1] === 'source.png')).toBe(true));
    expect(detail?.querySelector<HTMLImageElement>('.assistant-quote-rate-source-image')?.src).toContain('data:image/png;base64,QUJD');
    await vi.waitFor(() => expect(invoke.mock.calls.some(call => call[0] === 'inbox:getBody' && call[1] === 2)).toBe(true));
    expect(host.querySelector<HTMLIFrameElement>('iframe[title^="邮件原文"]')?.getAttribute('srcdoc')).toContain('Complete RFQ body');
    const mailTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('回复'))!;
    await act(async () => mailTab.click());
    await act(async () => quoteTab.click());
    expect(invoke.mock.calls.filter(call => call[0] === 'inbox:getBody' && call[1] === 2)).toHaveLength(1);
  });

  it('shows the quote immediately while background analysis is still pending', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
      if (channel === 'inbox:getBody') return { success: true, data: '<p>RFQ body</p>' };
      if (channel === 'inbox:quoteAnalyze') return new Promise(() => {});
      if (channel === 'rates:image') return { ok: true, data: 'data:image/png;base64,QUJD' };
      return { success: true, data: null };
    });
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => { quoteTab.click(); await new Promise(resolve => setTimeout(resolve, 10)); });

    expect(host.querySelector('.assistant-quote-loading-mask')).toBeNull();
    expect(host.querySelector('.assistant-quote-workspace')).toBeTruthy();
    expect(host.textContent).toContain('Shanghai');
    expect(host.textContent).toContain('Hamburg');
    expect(host.textContent).toContain('USD 1,900');
    expect(host.querySelector('[aria-label="询价原文与分析"]')?.textContent).toContain('Nordwind');
  });

  it('selects a Navigator candidate in place without opening the inbox', async () => {
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => quoteTab.click());
    const originalHash = window.location.hash;
    const analyzeCalls = invoke.mock.calls.filter(call => call[0] === 'inbox:quoteAnalyze').length;
    const mscRow = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label]')).find(button => button.getAttribute('aria-label')?.startsWith('MSC '))!;
    await act(async () => mscRow.click());

    expect(invoke).toHaveBeenCalledWith('inbox:quoteSelect', { messageId: 2, candidateId: 'c2' });
    expect(invoke.mock.calls.filter(call => call[0] === 'inbox:quoteAnalyze')).toHaveLength(analyzeCalls);
    expect(window.location.hash).toBe(originalHash);
    await vi.waitFor(() => expect(mscRow.getAttribute('aria-pressed')).toBe('true'));
  });

  it('requeries rates from the edited fields without leaving the workspace', async () => {
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => quoteTab.click());
    const requery = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('Agent 解析并查价'))!;
    await act(async () => requery.click());

    expect(invoke).toHaveBeenCalledWith('inbox:quoteRequery', {
      messageId: 2,
      fields: expect.objectContaining({
        pol: 'Shanghai',
        pod: 'Hamburg',
        containerTypes: ['40HQ'],
      }),
    });
    expect(window.location.hash).not.toContain('/inbox');
  });

  it('shows a readable error when quote analysis rejects at the IPC boundary', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
      if (channel === 'inbox:getBody') return { success: true, data: '<p>RFQ body</p>' };
      if (channel === 'inbox:quoteAnalyze') throw new Error('IPC unavailable');
      return { success: true, data: null };
    });
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => quoteTab.click());

    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('报价读取失败：IPC unavailable'));
  });

  it('shows the scheduled rate followup in the quote workspace', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'assistant:snapshot') return { success: true, data: snapshot };
      if (channel === 'inbox:getBody') return { success: true, data: '<p>RFQ body</p>' };
      if (channel === 'inbox:quoteAnalyze') return {
        success: true,
        data: {
          messageId: 2, messageKey: 'mail-2', caseId: '', quoteCaseId: '', quoteId: '', state: 'rate_missing',
          fields: {
            pol: { value: 'Shanghai', source: 'email', evidence: [], confidence: 1, resolver: null },
            pod: { value: 'Hamburg', source: 'email', evidence: [], confidence: 1, resolver: null },
            containerTypes: { value: ['40HQ'], source: 'email', evidence: [], confidence: 1, resolver: null },
          },
          missingFields: [], selectedCandidate: null, candidates: [], sourceStatus: [], summary: '询价',
          error: '运价库暂未匹配到有效价格，已创建本地补运价跟进', updatedAt: '2026-12-16T00:00:00Z',
          followUp: {
            followupId: 'followup-2', messageId: 2, title: '补运价：Shanghai → Hamburg / 40HQ',
            dueAt: '2026-12-17T00:00:00Z', status: 'open', createdAt: '2026-12-16T00:00:00Z', completedAt: null,
          },
        },
      };
      if (channel === 'rates:image') return { ok: true, data: 'data:image/png;base64,QUJD' };
      return { success: true, data: null };
    });
    const quoteTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('报价'))!;
    await act(async () => quoteTab.click());

    await vi.waitFor(() => expect(host.textContent).toContain('跟进已安排 · 12/17'));
  });

  it('opens the aggregated task list from the queue', async () => {
    const taskTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.includes('待办'))!;
    await act(async () => taskTab.click());
    expect(host.querySelector('[aria-label="任务详情"] h2')?.textContent).toContain('待办到期');
    expect(host.textContent).toContain('待办：核对条款');
    expect(host.textContent).toContain('待办：补跟进');
  });
});
