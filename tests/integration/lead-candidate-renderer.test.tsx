// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { message } from 'antd';
import { ONLINE_CHANNELS, type LeadCandidatePage, type Result } from '../../src/shared/online-crm';
import { LeadCandidatePage as LeadCandidateView } from '../../src/renderer/pages/leads/LeadCandidatePage';

const sleep = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

describe('lead candidate renderer', () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;
  let client: QueryClient;
  const flush = async () => { await act(async () => { await sleep(); }); };

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    invoke = vi.fn(async (channel: string) => {
      if (channel === ONLINE_CHANNELS.CANDIDATE_LIST) return {
        ok: true,
        data: {
          total: 1,
          items: [{
            id: '11111111-1111-1111-1111-111111111111',
            comId: 'a'.repeat(32),
            companyName: 'Synthetic Forwarder',
            country: 'US',
            role: 'buyer',
            segment: 'overseas-agent',
            emails: [' Sales@Example.Test ', 'sales@example.test', 'ops@example.test'],
            phones: [' +1 555 ', '+1 555'],
            address: 'Los Angeles',
            tradeSummary: { source: 'tradesparq', shipments: 4 },
            status: 'new',
            createdAt: '2026-12-15T00:00:00.000Z',
            updatedAt: '2026-12-15T00:00:00.000Z',
          }],
        },
      } satisfies Result<LeadCandidatePage>;
      if (channel === ONLINE_CHANNELS.CREATE_CUSTOMER) return { ok: true, data: {} };
      if (channel === ONLINE_CHANNELS.CANDIDATE_STATUS) return { ok: true, data: {} };
      return { ok: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => { root.render(<QueryClientProvider client={client}><LeadCandidateView /></QueryClientProvider>); });
    await flush();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    await act(async () => { message.destroy(); await sleep(10); });
    vi.unstubAllGlobals();
  });

  it('deduplicates candidate emails before creating the customer', async () => {
    const convert = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '转客户');
    expect(convert).toBeTruthy();
    await act(async () => { convert!.click(); await sleep(50); });
    await flush();

    const payload = invoke.mock.calls.find(call => call[0] === ONLINE_CHANNELS.CREATE_CUSTOMER)?.[1] as { contacts?: Array<{ email: string; phone?: string }> };
    expect(payload.contacts).toEqual([
      { email: 'Sales@Example.Test', phone: '+1 555' },
      { email: 'ops@example.test' },
    ]);
  });

  it('invalidates the contact picker cache after converting the candidate', async () => {
    client.setQueryData(['contacts', 'allForPick'], { ok: true, data: { items: [], total: 0 } });
    const convert = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '转客户');
    await act(async () => { convert!.click(); await sleep(50); });
    await flush();

    expect(client.getQueryState(['contacts', 'allForPick'])?.isInvalidated).toBe(true);
  });

  it('shows a readable error when candidate loading throws', async () => {
    invoke.mockRejectedValueOnce(new Error('IPC unavailable'));
    const filter = host.querySelector<HTMLButtonElement>('.lead-query-bar button.ant-btn-primary');
    expect(filter).not.toBeNull();
    await act(async () => { filter!.click(); await sleep(50); });
    await flush();

    expect(host.textContent).toContain('候选读取失败：IPC unavailable');
  });
});
