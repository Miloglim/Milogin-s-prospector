// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { message } from 'antd';
import { LEAD_SOURCE_CHANNELS, type TradesparqAnswer } from '../../src/shared/lead-source';
import { ONLINE_CHANNELS, type Result } from '../../src/shared/online-crm';
import { LeadQueryPage } from '../../src/renderer/pages/leads/LeadQueryPage';

const sleep = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

describe('lead query renderer', () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;
  let calls: Array<{ channel: string; payload: unknown }>;

  const flush = async () => { await act(async () => { await sleep(); }); };

  const setInput = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    expect(input, label).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  const click = async (element: Element) => {
    await act(async () => { (element as HTMLElement).click(); await sleep(0); });
  };

  const button = (scope: ParentNode, text: string) => {
    const target = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
      .find(candidate => candidate.textContent?.replace(/\s+/g, '').includes(text));
    expect(target, text).toBeTruthy();
    return target!;
  };

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    calls = [];
    invoke = vi.fn(async (channel: string, payload?: unknown) => {
      calls.push({ channel, payload });
      if (channel === LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH) {
        const query = payload as { kind?: string };
        if (query.kind === 'dictionaries') return { ok: true, data: { kind: 'dictionaries', dictionaries: { countries: [{ key: 'US', label: '美国' }], dataSources: [{ key: 'USIB', label: '美国进口' }], incoterms: [], transTypes: [] }, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
        if (query.kind === 'buyerStats') return { ok: true, data: { kind: 'buyerStats', hits: 42576, items: [{ comId: '707cfcee92e933cfa77f698574eff2a4', name: 'ABSEN INC', count: 8 }, { comId: 'ffecc740e0833720b19808483baae4fc', name: 'ACUITY BRANDS', count: 3 }], page: 1, pageSize: 20, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
        if (query.kind === 'companyInfo') return { ok: true, data: { kind: 'companyInfo', company: { comId: '707cfcee92e933cfa77f698574eff2a4', name: 'ABSEN INC', emails: ['sales@absen.com', 'info@absen.com'], phones: ['+1 555', '+1 666'], address: 'CA', country: 'UNITED STATES', city: [], postalCode: [] }, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
        if (query.kind === 'companyBatch') return { ok: true, data: { kind: 'companyBatch', companies: [{ comId: '707cfcee92e933cfa77f698574eff2a4', name: 'ABSEN INC', emails: ['sales@absen.com', 'info@absen.com'], phones: ['+1 555', '+1 666'], address: 'CA', country: 'UNITED STATES', city: [], postalCode: [] }], statuses: [{ comId: '707cfcee92e933cfa77f698574eff2a4', inCrm: false, inCandidates: false, duplicateCount: 2 }], failed: ['ffecc740e0833720b19808483baae4fc'], cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
        if (query.kind === 'companyRecords') return { ok: true, data: { kind: 'companyRecords', hits: 1, items: [{ id: 'r1', date: '2026-03-31', buyer: 'ABSEN INC', buyerId: '707cfcee92e933cfa77f698574eff2a4', buyerIsLog: false, buyerIsNvl: false, supplier: 'SHENZHEN ABSEN', supplierId: 'sup', supplierIsLog: false, supplierIsNvl: false, origCountry: 'CHINA', origPort: 'YANTIAN', destCountry: 'UNITED STATES', destPort: 'LOS ANGELES', weight: 5386, quantity: 100, quantityUnit: 'CTN', teu: 12, containerNo: '', carrier: 'MSC', vessel: '', voyage: '', transType: 'SEA', product: 'LED', dataSource: 'USIB' }], page: 1, pageSize: 10, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
      }
      if (channel === ONLINE_CHANNELS.CANDIDATE_ADD) return { ok: true, data: { id: 'c1' } };
      return { ok: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(<LeadQueryPage />); });
    await flush();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    await act(async () => { message.destroy(); await sleep(10); });
    vi.unstubAllGlobals();
  });

  it('searches buyers, expands contacts and adds to the candidate pool', async () => {
    await setInput('产品词', 'led');
    await click(button(host, '搜索'));
    await flush();
    const stats = calls.find(call => (call.payload as { kind?: string } | undefined)?.kind === 'buyerStats')?.payload as Record<string, unknown>;
    expect(stats).toMatchObject({ role: 'buyer', logistics: 'only-log', origCountry: 'CN', destCountry: 'US', dataSource: 'USIB' });
    expect(host.textContent).toContain('ABSEN INC');
    expect(host.textContent).toContain('ACUITY BRANDS');
    expect(host.textContent).toContain('海外代理');
    expect(host.textContent).not.toContain('sales@absen.com');
    expect(host.textContent).toContain('2 个');
    expect(host.textContent).toContain('重复 2');
    const batch = calls.find(call => (call.payload as { kind?: string } | undefined)?.kind === 'companyBatch')?.payload as { comIds?: string[] };
    expect(batch.comIds).toEqual(['707cfcee92e933cfa77f698574eff2a4', 'ffecc740e0833720b19808483baae4fc']);

    const row = host.querySelector<HTMLElement>('tr.lead-query-row');
    expect(row).not.toBeNull();
    await click(row!);
    await flush();
    await act(async () => { await sleep(50); });
    expect(host.textContent).toContain('sales@absen.com');
    expect(host.textContent).toContain('info@absen.com');
    expect(host.textContent).toContain('+1 555');
    expect(host.textContent).toContain('+1 666');
    expect(host.textContent).toContain('SHENZHEN ABSEN');

    const checkbox = host.querySelector<HTMLInputElement>('tr.lead-query-row input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    await click(checkbox!);
    await flush();
    await click(button(host, '加入候选库'));
    await flush();

    const add = calls.find(call => call.channel === ONLINE_CHANNELS.CANDIDATE_ADD)?.payload as { comId?: string; companyName?: string; segment?: string; tradeSummary?: Record<string, unknown> };
    expect(add).toMatchObject({ comId: '707cfcee92e933cfa77f698574eff2a4', companyName: 'ABSEN INC', segment: 'overseas-agent' });
    expect(add.tradeSummary).toMatchObject({ origCountry: 'CN', destCountry: 'US' });
  });

  it('hydrates a full result page in platform-sized company batches', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `${String(index + 1).padStart(32, '0')}`);
    invoke.mockImplementation(async (channel: string, payload?: unknown) => {
      calls.push({ channel, payload });
      if (channel !== LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH) return { ok: true, data: null };
      const query = payload as { kind?: string; comIds?: string[] };
      if (query.kind === 'dictionaries') return { ok: true, data: { kind: 'dictionaries', dictionaries: { countries: [{ key: 'US', label: '美国' }], dataSources: [{ key: 'USIB', label: '美国进口' }], incoterms: [], transTypes: [] }, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
      if (query.kind === 'buyerStats') return { ok: true, data: { kind: 'buyerStats', hits: 11, items: ids.map((comId, index) => ({ comId, name: `COMPANY ${index + 1}`, count: index + 1 })), page: 1, pageSize: 20, cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
      if (query.kind === 'companyBatch') {
        const comIds = query.comIds ?? [];
        return { ok: true, data: { kind: 'companyBatch', companies: comIds.map(comId => ({ comId, name: comId, emails: [`${comId.slice(-2)}@example.test`], phones: [], address: '', country: 'UNITED STATES', city: [], postalCode: [] })), statuses: comIds.map(comId => ({ comId, inCrm: false, inCandidates: false, duplicateCount: 0 })), failed: [], cached: false, fetchedAt: '' } } satisfies Result<TradesparqAnswer>;
      }
      return { ok: true, data: null };
    });

    await setInput('产品词', 'led');
    await click(button(host, '搜索'));
    await flush();

    const batches = calls.filter(call => (call.payload as { kind?: string } | undefined)?.kind === 'companyBatch').map(call => (call.payload as { comIds: string[] }).comIds);
    expect(batches.map(batch => batch.length)).toEqual([10, 1]);
    expect(batches.flat()).toEqual(ids);
    expect(host.textContent).toContain('11 家公司');
    expect(host.textContent).not.toContain('读取失败');
  });
});
