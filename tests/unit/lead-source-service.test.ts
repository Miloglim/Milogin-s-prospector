import { describe, expect, it, vi } from 'vitest';
import type { TradesparqClient } from '../../server/adapters/tradesparq-client';
import type { LeadSourceCacheEntry, LeadSourceCachePort } from '../../server/adapters/postgres/lead-source-cache-repository';
import { createLeadSourceService } from '../../server/services/lead-source';

const token = 'a'.repeat(43);
const now = Date.parse('2026-12-02T08:00:00Z');
const comId = '707cfcee92e933cfa77f698574eff2a4';
const otherId = 'ffecc740e0833720b19808483baae4fc';
const identity = { userId: '11111111-1111-4111-8111-111111111111', displayName: 'Tester', email: 'tester@example.invalid', emailVerified: true, identityAdmin: false, crmRoles: ['sales' as const] };

function fakeCache(): LeadSourceCachePort & { rows: Map<string, { payload: unknown; fetchedAt: string; expiresAt: string }> } {
  const rows = new Map<string, { payload: unknown; fetchedAt: string; expiresAt: string }>();
  return {
    rows,
    async get(key): Promise<{ ok: true; data: LeadSourceCacheEntry | null }> {
      return { ok: true, data: rows.get(key) ?? null };
    },
    async set(key, _kind, _query, payload, expiresAt): Promise<{ ok: true; data: undefined }> {
      rows.set(key, { payload, fetchedAt: new Date(now).toISOString(), expiresAt: expiresAt.toISOString() });
      return { ok: true, data: undefined };
    },
  };
}

function client() {
  const buyerStats = vi.fn(async () => ({ ok: true as const, data: { hits: 12, items: [{ comId, name: 'ACME LOGISTICS', count: 12 }] } }));
  const companyInfo = vi.fn(async (id: string) => ({ ok: true as const, data: { comId: id, name: 'ACME LOGISTICS', emails: [`${id.slice(0, 4)}@acme.invalid`], phones: ['+1 555'], address: 'CA', country: 'UNITED STATES', city: [], postalCode: [] } }));
  return {
    buyerStats, companyInfo,
    client: {
      configured: true, buyerStats, companyInfo,
      companyRecords: vi.fn(async () => ({ ok: true as const, data: { hits: 0, items: [] } })),
      dictionaries: vi.fn(async () => ({ ok: true as const, data: { countries: [], dataSources: [], incoterms: [], transTypes: [] } })),
    } as unknown as TradesparqClient,
  };
}

function service(cache = fakeCache(), tradesparq = client()) {
  return {
    cache, tradesparq,
    service: createLeadSourceService({
      auth: { me: async () => ({ ok: true, data: identity }) },
      tradesparq: tradesparq.client,
      cache,
      clock: { now: () => now },
      log: { write() {} },
    }),
  };
}

describe('lead source service cache', () => {
  it('serves a repeated buyer query from the central cache without calling the upstream again', async () => {
    const { service: source, tradesparq } = service();
    const query = { kind: 'buyerStats', role: 'buyer', logistics: 'only-log', product: 'led', destCountry: 'US', origCountry: 'CN', date: { start: '20260101', end: '20260331' }, dataSource: 'USIB', page: 1, pageSize: 20 };
    const first = await source.search(token, query);
    const second = await source.search(token, query);
    expect(first.ok && first.data.kind === 'buyerStats' && first.data.hits).toBe(12);
    expect(second.ok && second.data.cached).toBe(true);
    expect(tradesparq.buyerStats).toHaveBeenCalledTimes(1);
  });

  it('prefetches company contacts once and reuses them for the next page', async () => {
    const { service: source, tradesparq } = service();
    const first = await source.search(token, { kind: 'companyBatch', comIds: [comId, otherId] });
    const second = await source.search(token, { kind: 'companyBatch', comIds: [comId, otherId] });
    expect(first.ok && first.data.kind === 'companyBatch' && first.data.companies).toHaveLength(2);
    expect(second.ok && second.data.kind === 'companyBatch' && second.data.cached).toBe(true);
    expect(tradesparq.companyInfo).toHaveBeenCalledTimes(2);
  });
});
