// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ONLINE_CHANNELS, type LeadSourcePoolPage, type Result } from '../../src/shared/online-crm';
import { LeadPoolPage } from '../../src/renderer/pages/leads/LeadPoolPage';

const sleep = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

describe('lead pool directory rows', () => {
  let root: Root;
  let host: HTMLDivElement;
  const flush = async () => { await act(async () => { await sleep(); }); };

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === ONLINE_CHANNELS.LEAD_POOL_LIST) return {
        ok: true,
        data: {
          total: 1,
          stats: { total: 1, withEmail: 1, duplicates: 0, inCrm: 0, inCandidates: 0 },
          items: [{
            comId: 'd41d8cd98f00b204e9800998ecf8427e', companyName: 'TB LOGISTICS JOINT STOCK COMPANY', country: 'VN',
            role: 'buyer', segment: 'company', source: 'fiata',
            emails: ['ops@tblogistic.com.vn'], phones: ['+84 28 1234 5678'], address: 'Ho Chi Minh',
            website: 'https://www.tblogistic.com.vn', persons: [{ name: 'Laura Tran', title: 'CEO' }],
            seenCount: 1, firstSeenAt: '2026-12-04T00:00:00Z', lastSeenAt: '2026-12-04T00:00:00Z',
            duplicateCount: 0, inCrm: false, inCandidates: false,
          }],
        },
      } satisfies Result<LeadSourcePoolPage>;
      return { ok: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(<LeadPoolPage />); });
    await flush();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  });

  it('shows the directory source and reveals website plus responsible persons', async () => {
    expect(host.textContent).toContain('企业名录');
    expect(host.textContent).toContain('tblogistic.com.vn');
    const row = [...host.querySelectorAll('tbody tr.lead-query-row')][0] as HTMLElement;
    await act(async () => { row.click(); });
    await flush();
    expect(host.textContent).toContain('负责人：Laura Tran（CEO）');
    expect(host.textContent).toContain('ops@tblogistic.com.vn');
  });
});
