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
          total: 120,
          stats: { total: 120, withEmail: 1, duplicates: 1, inCrm: 1, inCandidates: 0 },
          items: [
            { comId: '707cfcee92e933cfa77f698574eff2a4', companyName: 'ABSEN LOGISTICS', country: 'US', role: 'buyer', segment: 'overseas-agent', source: 'external', lane: 'sea', priority: 1, emails: ['sales@absen.com'], phones: ['+1 555'], address: 'CA', shipments: 8, lastTradeDate: '2026-03-31', seenCount: 2, firstSeenAt: '2026-12-02T00:00:00Z', lastSeenAt: '2026-12-02T08:00:00Z', duplicateCount: 1, inCrm: true, inCandidates: false, replyCount: 2, inDeal: true, heat: 16 },
            { comId: 'ffecc740e0833720b19808483baae4fc', companyName: 'ACUITY LOGISTICS', country: 'US', role: 'buyer', segment: 'overseas-agent', source: 'custom-csv', priority: 3, emails: [], phones: [], shipments: 3, seenCount: 1, firstSeenAt: '2026-12-02T00:00:00Z', lastSeenAt: '2026-12-02T08:00:00Z', duplicateCount: 0, inCrm: false, inCandidates: false, reviewFlag: 'country-mismatch', bounceCount: 1, heat: -2 },
            { comId: '5e9d0f6c2a4b48d1b7c3e8f9a0d2b4c6', companyName: 'BAY PORT LOGISTICS', country: 'DE', role: 'supplier', segment: 'company', source: 'fiata', emails: [], phones: [], shipments: 1, seenCount: 1, firstSeenAt: '2026-12-02T00:00:00Z', lastSeenAt: '2026-12-02T08:00:00Z', duplicateCount: 0, inCrm: false, inCandidates: false },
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
    expect((host.textContent?.match(/外部采集/g) ?? [])).toHaveLength(2);
    expect(host.textContent).toContain('东南亚');
    expect(host.querySelectorAll('.lead-query-flag.lane')).toHaveLength(1);
    expect(host.textContent).toContain('客户库同名');
    expect(host.textContent).toContain('重复 1');
    const row = host.querySelector<HTMLElement>('tr.lead-query-row');
    expect(row).not.toBeNull();
    await act(async () => { row!.click(); await sleep(50); });
    await flush();
    expect(host.textContent).toContain('sales@absen.com');
    const add = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('加入候选'));
    expect(add).toBeTruthy();
    await act(async () => { add!.click(); await sleep(50); });
    await flush();
    const payload = invoke.mock.calls.find(call => call[0] === ONLINE_CHANNELS.CANDIDATE_ADD)?.[1] as { comId?: string; segment?: string; emails?: string[] };
    expect(payload).toMatchObject({ comId: '707cfcee92e933cfa77f698574eff2a4', segment: 'overseas-agent', emails: ['sales@absen.com'] });
  });

  it('warns when the server kept another account as the candidate owner', async () => {
    const baseInvoke = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === ONLINE_CHANNELS.CANDIDATE_ADD) return { ok: true, data: { mine: false } };
      return baseInvoke(channel);
    });

    const row = host.querySelector<HTMLElement>('tr.lead-query-row');
    expect(row).not.toBeNull();
    await act(async () => { row!.click(); await sleep(50); });
    await flush();
    const add = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '加入候选');
    expect(add).toBeTruthy();
    await act(async () => { add!.click(); await sleep(100); });
    await flush();

    const notice = Array.from(document.querySelectorAll<HTMLElement>('.ant-message-notice-content')).at(-1)?.textContent ?? '';
    expect(notice).toBe('已加入 0 家，1 家已被他人领取');
    expect(notice).not.toContain('已加入候选库');
  });

  it('reports failed candidate rows instead of silently omitting them', async () => {
    const baseInvoke = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === ONLINE_CHANNELS.CANDIDATE_ADD) return { ok: false, error: { code: 'INVALID_INPUT', message: '候选参数无效' } };
      return baseInvoke(channel);
    });

    const row = host.querySelector<HTMLElement>('tr.lead-query-row');
    expect(row).not.toBeNull();
    await act(async () => { row!.click(); await sleep(50); });
    await flush();
    const add = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '加入候选');
    expect(add).toBeTruthy();
    await act(async () => { add!.click(); await sleep(100); });
    await flush();

    const notice = Array.from(document.querySelectorAll<HTMLElement>('.ant-message-notice-content')).at(-1)?.textContent ?? '';
    expect(notice).toContain('1 家失败');
    expect(notice).toContain('候选参数无效');
  });

  it('sends the lane filter, returns to the first page and clears the selection', async () => {
    const listCalls = () => invoke.mock.calls
      .filter(call => call[0] === ONLINE_CHANNELS.LEAD_POOL_LIST)
      .map(call => call[1] as { lane?: string; offset?: number });
    expect(listCalls()[0]).toMatchObject({ lane: '', offset: 0 });

    const next = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('下一页'));
    expect(next).toBeTruthy();
    await act(async () => { next!.click(); });
    await flush();
    expect(listCalls().at(-1)).toMatchObject({ lane: '', offset: 50 });
    expect(host.textContent).toContain('第 2 / 3 页');

    const checkbox = host.querySelector<HTMLInputElement>('tbody tr.lead-query-row input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    await act(async () => { checkbox!.click(); });
    await flush();
    expect(host.textContent).toContain('已选 1 家');

    const laneSelect = host.querySelector<HTMLElement>('[aria-label="公海航线"]')?.closest('.ant-select') as HTMLElement | null;
    const selector = laneSelect?.querySelector<HTMLElement>('.ant-select-selector');
    expect(selector).toBeTruthy();
    await act(async () => { selector!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); await sleep(50); });
    const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(item => item.textContent === '东南亚');
    expect(option).toBeTruthy();
    await act(async () => { option!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); option!.click(); });
    await flush();
    await flush();

    expect(listCalls().at(-1)).toMatchObject({ lane: 'sea', offset: 0 });
    expect(host.textContent).toContain('第 1 / 3 页');
    expect(host.textContent).not.toContain('已选 1 家');
  });

  it('shows the pending-review label only on flagged rows', async () => {
    const labels = Array.from(host.querySelectorAll<HTMLElement>('.lead-query-flag.review')).map(node => node.textContent);
    expect(labels).toEqual(['待确认']);
    const flaggedRow = Array.from(host.querySelectorAll<HTMLElement>('tr.lead-query-row')).find(row => row.textContent?.includes('ACUITY LOGISTICS'));
    expect(flaggedRow?.querySelector('.lead-query-flag.review')?.textContent).toBe('待确认');
    const plainRow = Array.from(host.querySelectorAll<HTMLElement>('tr.lead-query-row')).find(row => row.textContent?.includes('ABSEN LOGISTICS'));
    expect(plainRow?.querySelector('.lead-query-flag.review') ?? null).toBeNull();
  });

  it('shows priority labels by value and skips ungraded rows', async () => {
    const rowOf = (name: string) => Array.from(host.querySelectorAll<HTMLElement>('tr.lead-query-row')).find(row => row.textContent?.includes(name));
    expect(rowOf('ABSEN LOGISTICS')?.querySelector('.lead-query-flag.priority')?.textContent).toBe('主攻');
    expect(rowOf('ACUITY LOGISTICS')?.querySelector('.lead-query-flag.priority')?.textContent).toBe('观察');
    expect(rowOf('BAY PORT LOGISTICS')?.querySelector('.lead-query-flag.priority') ?? null).toBeNull();
  });

  it('sends the pending-review filter, returns to the first page and clears the selection', async () => {
    const listCalls = () => invoke.mock.calls
      .filter(call => call[0] === ONLINE_CHANNELS.LEAD_POOL_LIST)
      .map(call => call[1] as { review?: string; offset?: number });
    expect(listCalls()[0]).toMatchObject({ review: '', offset: 0 });

    const next = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('下一页'));
    expect(next).toBeTruthy();
    await act(async () => { next!.click(); });
    await flush();
    expect(listCalls().at(-1)).toMatchObject({ review: '', offset: 50 });

    const checkbox = host.querySelector<HTMLInputElement>('tbody tr.lead-query-row input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    await act(async () => { checkbox!.click(); });
    await flush();
    expect(host.textContent).toContain('已选 1 家');

    const reviewToggle = host.querySelector<HTMLInputElement>('input[aria-label="公海待确认"]');
    expect(reviewToggle).toBeTruthy();
    await act(async () => { reviewToggle!.click(); });
    await flush();
    expect(listCalls().at(-1)).toMatchObject({ review: 'country-mismatch', offset: 0 });
    expect(host.textContent).toContain('第 1 / 3 页');
    expect(host.textContent).not.toContain('已选 1 家');

    const resetToggle = host.querySelector<HTMLInputElement>('input[aria-label="公海待确认"]');
    await act(async () => { resetToggle!.click(); });
    await flush();
    expect(listCalls().at(-1)).toMatchObject({ review: '', offset: 0 });
  });

  it('shows lead heat with its composition and a dash for legacy rows', async () => {
    const headers = Array.from(host.querySelectorAll<HTMLElement>('thead th')).map(th => th.textContent ?? '');
    const heatIndex = headers.indexOf('热度');
    expect(heatIndex).toBeGreaterThan(-1);
    const cellOf = (name: string) => {
      const row = Array.from(host.querySelectorAll<HTMLElement>('tbody tr.lead-query-row')).find(item => item.textContent?.includes(name));
      expect(row).toBeTruthy();
      return row!.querySelectorAll<HTMLElement>('td')[heatIndex];
    };

    const warm = cellOf('ABSEN LOGISTICS');
    expect(warm.textContent).toBe('16');
    expect(warm.getAttribute('title')).toBe('回复 2 · 在谈');
    expect(warm.querySelector<HTMLElement>('span')?.style.color).toBe('rgb(4, 120, 87)');

    const cold = cellOf('ACUITY LOGISTICS');
    expect(cold.textContent).toBe('-2');
    expect(cold.getAttribute('title')).toBe('退信 1');
    expect(cold.querySelector<HTMLElement>('span')?.style.color).toBe('rgb(180, 83, 9)');

    const legacy = cellOf('BAY PORT LOGISTICS');
    expect(legacy.textContent).toBe('—');
    expect(legacy.hasAttribute('title')).toBe(false);
  });
});
