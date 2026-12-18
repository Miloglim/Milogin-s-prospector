// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InboxQuoteCardView } from '../../src/renderer/pages/inbox/InboxQuoteCard';
import type { InboxQuoteCard } from '../../src/shared/inbox';

const card: InboxQuoteCard = {
  messageId: 7,
  messageKey: 'synthetic-message',
  caseId: 'synthetic-case',
  quoteCaseId: 'synthetic-quote-case',
  quoteId: 'synthetic-quote',
  state: 'ready',
  fields: {
    pol: { value: 'Shanghai', source: 'email', evidence: ['POL Shanghai'], confidence: 0.9, resolver: 'ports' },
    pod: { value: 'Santos', source: 'email', evidence: ['POD Santos'], confidence: 0.9, resolver: 'ports' },
  },
  missingFields: [],
  selectedCandidate: null,
  candidates: [
    { id: 'rate-1', carrier: 'CMA', pol: 'Shanghai', pod: 'Santos', containerType: '40HQ', price: 1800, currency: 'USD', etd: '2026-11-30', validFrom: null, validTo: '2026-12-15', sourceUpdatedAt: null, evidence: [] },
    { id: 'rate-2', carrier: 'MSC', pol: 'Shanghai', pod: 'Santos', containerType: '40HQ', price: 1850, currency: 'USD', etd: '2026-12-02', validFrom: null, validTo: '2026-12-20', sourceUpdatedAt: null, evidence: [] },
  ],
  summary: '客户询问上海到桑托斯 40HQ 运价',
  error: null,
  updatedAt: '2026-11-17T00:00:00Z',
};

describe('inbox quote card', () => {
  let root: Root;
  let host: HTMLDivElement;
  const defaultInvoke = async (channel: string) => channel === 'inbox:quoteSelect'
    ? { success: true, data: { ...card, selectedCandidate: card.candidates[0] } }
    : channel === 'inbox:quoteDraft'
      ? { success: true, data: { subject: 'Re: Shanghai to Santos', body: 'Please confirm POL.', kind: 'clarification' } }
      : { success: true, data: null };
  const invoke = vi.fn(defaultInvoke);

  beforeEach(async () => {
    invoke.mockReset().mockImplementation(defaultInvoke);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: vi.fn(() => vi.fn()) } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<InboxQuoteCardView card={card} onUpdated={() => undefined} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    invoke.mockClear();
  });

  it('renders port rates and selects one through the inbox channel', async () => {
    expect(host.textContent).toContain('CMA');
    expect(host.textContent).toContain('USD 1,800');
    const row = Array.from(host.querySelectorAll<HTMLElement>('.inbox-quote-port')).find(item => item.textContent?.includes('CMA'))!;
    const candidate = row.querySelector<HTMLButtonElement>('button')!;
    await act(async () => candidate.click());
    expect(invoke).toHaveBeenCalledWith('inbox:quoteSelect', { messageId: 7, candidateId: 'rate-1' });
  });

  it('submits edited route fields for requery', async () => {
    const edit = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === '修改')!;
    await act(async () => edit.click());
    const input = host.querySelector<HTMLInputElement>('input[placeholder="POD"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Itapoa');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.includes('重新核价'))!;
    await act(async () => button.click());
    expect(invoke).toHaveBeenCalledWith('inbox:quoteRequery', expect.objectContaining({ messageId: 7, fields: expect.objectContaining({ pod: 'Itapoa' }) }));
  });

  it('shows a readable error when quote requery rejects at the IPC boundary', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'inbox:quoteRequery') throw new Error('IPC unavailable');
      if (channel === 'online:quote-case-detail') return { success: true, data: { draft: { status: null } } };
      return { success: true, data: null };
    });
    const edit = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === '修改')!;
    await act(async () => edit.click());
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.includes('重新核价'))!;
    await act(async () => button.click());

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('IPC unavailable');
  });

  it('turns a missing-field draft into the shared reply composer', async () => {
    const compose = vi.fn();
    const pending = { ...card, state: 'fields_pending' as const, missingFields: ['pol'], candidates: [], selectedCandidate: null };
    await act(async () => root.render(<InboxQuoteCardView card={pending} onUpdated={() => undefined} onComposeReply={compose} />));
    const ask = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('询问缺失信息'))!;
    await act(async () => ask.click());
    const enter = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('进入发送'))!;
    await act(async () => enter.click());
    expect(compose).toHaveBeenCalledWith({ subject: 'Re: Shanghai to Santos', body: 'Please confirm POL.', kind: 'clarification' });
  });

  it('does not allow submitting another review while a review is pending', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'online:team-context') return { success: true, data: { team: { leaderUserId: 'leader-1', leaderName: 'Leader' } } };
      if (channel === 'online:quote-case-review' || channel === 'online:sales-case-transition' || channel === 'online:team-message-send') return { success: true, data: null };
      if (channel === 'online:quote-case-detail') return { success: true, data: { draft: { status: null } } };
      return { success: true, data: null };
    });
    await act(async () => root.render(<InboxQuoteCardView card={{ ...card, selectedCandidate: card.candidates[0] }} onUpdated={() => undefined} />));
    const request = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('主管确认'));
    expect(request).toBeTruthy();
    await act(async () => { request!.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    const submit = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('发送确认请求'));
    expect(submit).toBeTruthy();
    await act(async () => { submit!.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    await vi.waitFor(() => expect(host.textContent).toContain('等待主管确认'));
    const review = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(entry => entry.textContent?.includes('等待主管确认'))!;
    expect(review.disabled).toBe(true);
  });

  it('keeps rates usable when the sender is not matched', async () => {
    const unmatched = { ...card, state: 'unmatched' as const, caseId: '', quoteCaseId: '', quoteId: '', error: '未找到对应中心联系人' };
    await act(async () => root.render(<InboxQuoteCardView card={unmatched} onUpdated={() => undefined} />));

    expect(host.textContent).toContain('联系人未匹配');
    expect(host.textContent).toContain('USD 1,800');
    expect(host.textContent).not.toContain('未找到对应中心联系人');
  });

  it('shows the scheduled followup when no price is available', async () => {
    const missingRate = {
      ...card,
      state: 'rate_missing' as const,
      candidates: [],
      selectedCandidate: null,
      error: '运价库暂未匹配到有效价格，已创建本地补运价跟进',
      followUp: {
        followupId: 'followup-1', messageId: 7, title: '补运价：Shanghai → Santos / 40HQ',
        dueAt: '2026-12-17T00:00:00Z', status: 'open' as const,
        createdAt: '2026-12-16T00:00:00Z', completedAt: null,
      },
    };
    await act(async () => root.render(<InboxQuoteCardView card={missingRate} onUpdated={() => undefined} />));

    expect(host.textContent).toContain('跟进已安排 · 12/17');
    expect(host.textContent).toContain('本地补运价跟进');
  });

  it('retries an old unmatched card once when it has no candidates', async () => {
    const unmatched = { ...card, state: 'unmatched' as const, caseId: '', quoteCaseId: '', quoteId: '', error: '未找到对应中心联系人', candidates: [] };
    await act(async () => root.render(<InboxQuoteCardView card={unmatched} onUpdated={() => undefined} />));
    await act(async () => { await Promise.resolve(); });

    expect(invoke).toHaveBeenCalledWith('inbox:quoteAnalyze', 7);
  });
});
