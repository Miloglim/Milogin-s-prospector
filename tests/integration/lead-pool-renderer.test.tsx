// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { message } from 'antd';
import { ONLINE_CHANNELS, type LeadSourcePoolPage, type Result } from '../../src/shared/online-crm';
import { LeadPoolPage } from '../../src/renderer/pages/leads/LeadPoolPage';

const sleep = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

describe('lead pool renderer', () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;
  const flush = async () => { await act(async () => { await sleep(); }); };

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    invoke = vi.fn(async (channel: string) => {
      if (channel === ONLINE_CHANNELS.LEAD_POOL_LIST) return {
        ok: true,
        data: {
          total: 2,
          stats: { total: 2, withEmail: 1, duplicates: 1, inCrm: 1, inCandidates: 0 },
          items: [
            { comId: '707cfcee92e933cfa77f698574eff2a4', companyName: 'ABSEN LOGISTICS', country: 'US', role: 'buyer', segment: 'overseas-agent', emails: ['sales@absen.com'], phones: ['+1 555'], address: 'CA', shipments: 8, lastTradeDate: '2026-03-31', seenCount: 2, firstSeenAt: '2026-12-02T00:00:00Z', lastSeenAt: '2026-12-02T08:00:00Z', duplicateCount: 1, inCrm: true, inCandidates: false },
            { comId: 'ffecc740e0833720b19808483baae4fc', companyName: 'ACUITY LOGISTICS', country: 'US', role: 'buyer', segment: 'overseas-agent', emails: [], phones: [], shipments: 3, seenCount: 1, firstSeenAt: '2026-12-02T00:00:00Z', lastSeenAt: '2026-12-02T08:00:00Z', duplicateCount: 0, inCrm: false, inCandidates: false },
          ],
        },
      } satisfies Result<LeadSourcePoolPage>;
      if (channel === ONLINE_CHANNELS.CANDIDATE_ADD) return { ok: true, data: { id: 'c1' } };
      return { ok: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(<LeadPoolPage />); });
    await flush();
    await flush();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    await act(async () => { message.destroy(); await sleep(10); });
    vi.unstubAllGlobals();
  });

  it('shows duplicate and CRM flags and sends a pool row to candidates', async () => {
    expect(host.textContent).toContain('ABSEN LOGISTICS');
    expect(host.textContent).toContain('客户库同名');
    expect(host.textContent).toContain('重复 1');
    const add = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('加入候选'));
    expect(add).toBeTruthy();
    await act(async () => { add!.click(); await sleep(50); });
    await flush();
    const payload = invoke.mock.calls.find(call => call[0] === ONLINE_CHANNELS.CANDIDATE_ADD)?.[1] as { comId?: string; segment?: string; emails?: string[] };
    expect(payload).toMatchObject({ comId: '707cfcee92e933cfa77f698574eff2a4', segment: 'overseas-agent', emails: ['sales@absen.com'] });
  });
});
