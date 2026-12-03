import { describe, expect, it, vi } from 'vitest';
import { createTradesparqClient, tradesparqSignature } from '../../server/adapters/tradesparq-client';

const UID = 'test-uid';
const SECRET = 'test-secret';
type Reply = { status?: number; body: string };

function stub(replies: Reply | Reply[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const queue = Array.isArray(replies) ? [...replies] : [replies];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const reply = queue.length > 1 ? queue.shift()! : queue[0]!;
    return new Response(reply.body, { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const json = (value: unknown, status = 200): Reply => ({ status, body: JSON.stringify(value) });
const date = { start: '20260101', end: '20260331' };

describe('tradesparq cds client', () => {
  it('signs uid + timestamp + secret + payload', () => {
    expect(tradesparqSignature(UID, SECRET, 1700000000000, '{"a":1}')).toBe('c01a8cc0e17899570fbc4b491163350e');
  });

  it('posts buyer stats to the cds gateway and maps buckets', async () => {
    const { calls, fetchImpl } = stub(json({ hits: 42576, buckets: [{ val: 'abc', name: 'ACME', count: 8 }, 'junk'] }));
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.buyerStats({ kind: 'buyerStats', role: 'buyer', logistics: 'exclude', product: 'led', hsCode: '9405', destCountry: 'US', date, dataSource: 'USIB', page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({ hits: 42576, items: [{ comId: 'abc', name: 'ACME', count: 8 }] });
    expect(calls[0]!.url).toBe('https://api.tradesparq.com/cds/search/stats/buyer');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ source_type: '1', data_source: ['USIB'], date: ['20260101', '20260331'], prod_desc: 'led', hs_code: '9405', dest_country: ['US'], page: 1, page_size: 20 });
    expect(body.buyer_is_log).toBe(false);
    expect(body.buyer_is_nvl).toBe(false);
  });

  it('routes supplier logistics searches to the supplier stats endpoint', async () => {
    const { calls, fetchImpl } = stub(json({ hits: 100, buckets: [{ val: 'abc', name: 'MAXWIDE LOGISTICS', count: 12 }] }));
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.buyerStats({ kind: 'buyerStats', role: 'supplier', logistics: 'only-log', hsCode: '94', destCountry: 'US', date, dataSource: 'USIB', page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    expect(calls[0]!.url).toBe('https://api.tradesparq.com/cds/search/stats/supplier');
    expect(JSON.parse(String(calls[0]!.init.body)).supplier_is_log).toBe(true);
  });

  it('maps company info by com_id', async () => {
    const { fetchImpl } = stub(json({ uuid: 'abc', name: 'ACME', email: ['a@acme.com'], phone: ['+1 555'], address: 'NY', country: 'UNITED STATES', city: ['NY'], postal_code: ['10001'] }));
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.companyInfo('abc');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({ comId: 'abc', name: 'ACME', emails: ['a@acme.com'], phones: ['+1 555'], country: 'UNITED STATES' });
  });

  it('maps company trade records', async () => {
    const { fetchImpl } = stub(json({ hits: 1, records: [{ id: 'r1', date: '2026-03-31 00:00:00', buyer: 'ACME', buyer_id: 'abc', supplier: 'SUP', supplier_id: 'sup', weight: 100, teu: 2, carrier_name: 'MSC', orig_country: 'CN', dest_country: 'US' }] }));
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.companyRecords({ kind: 'companyRecords', comId: 'abc', role: 'buyer', date, page: 1, pageSize: 10 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.hits).toBe(1);
    expect(result.data.items[0]).toMatchObject({ buyer: 'ACME', supplier: 'SUP', weight: 100, carrier: 'MSC' });
  });

  it('maps ODS dictionaries', async () => {
    const { fetchImpl } = stub([
      json({ result: [{ code: 'US', zhName: '美国', enName: 'UNITED STATES' }] }),
      json({ result: [{ new_key: 'USIB', info: '{"zh-cn":"美国进口"}', ie: 'I' }] }),
      json({ result: [{ key: 'FOB', remark: '{"zh-cn":"船上交货"}' }] }),
      json({ result: [{ key: 'SEA', remark: '{"zh-cn":"海运"}' }] }),
    ]);
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.dictionaries();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.countries[0]).toEqual({ key: 'US', label: '美国' });
    expect(result.data.dataSources[0]).toEqual({ key: 'USIB', label: '美国进口', ie: 'I' });
  });

  it('maps illegal IP to a whitelist message', async () => {
    const { fetchImpl } = stub({ status: 403, body: JSON.stringify({ detail: 'Illegal IP' }) });
    const client = createTradesparqClient({ uid: UID, secret: SECRET }, fetchImpl);
    const result = await client.companyInfo('abc');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('白名单');
  });
});
