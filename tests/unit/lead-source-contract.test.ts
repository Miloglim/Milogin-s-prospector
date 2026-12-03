import { describe, expect, it } from 'vitest';
import { LEAD_SOURCE_LIMITS, parseTradesparqQuery } from '../../server/core/lead-source';

const date = { start: '20260101', end: '20260331' };

describe('tradesparq cds contract', () => {
  it('accepts a buyer stats query and uppercases codes', () => {
    const result = parseTradesparqQuery({ kind: 'buyerStats', role: 'buyer', logistics: 'exclude', product: ' led ', destCountry: 'us', date, dataSource: 'usib', page: 1, pageSize: 20 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({ kind: 'buyerStats', product: 'led', destCountry: 'US', dataSource: 'USIB', page: 1, pageSize: 20 });
  });

  it('requires product or HS code', () => {
    const result = parseTradesparqQuery({ kind: 'buyerStats', role: 'buyer', logistics: 'all', date, dataSource: 'USIB' });
    expect(result.ok).toBe(false);
  });

  it('rejects invalid date ranges', () => {
    expect(parseTradesparqQuery({ kind: 'buyerStats', role: 'buyer', logistics: 'all', product: 'led', date: { start: '20260331', end: '20260101' }, dataSource: 'USIB' }).ok).toBe(false);
    expect(parseTradesparqQuery({ kind: 'buyerStats', role: 'buyer', logistics: 'all', product: 'led', date: { start: '2026-01-01', end: '2026-03-31' }, dataSource: 'USIB' }).ok).toBe(false);
  });

  it('accepts supplier-side logistics searches and rejects one-character HS', () => {
    const supplier = parseTradesparqQuery({ kind: 'buyerStats', role: 'supplier', logistics: 'only-log', hsCode: '94', destCountry: 'US', date, dataSource: 'USIB', page: 1, pageSize: 20 });
    expect(supplier.ok).toBe(true);
    if (supplier.ok) expect(supplier.data).toMatchObject({ role: 'supplier', logistics: 'only-log', hsCode: '94' });
    expect(parseTradesparqQuery({ kind: 'buyerStats', role: 'buyer', logistics: 'all', hsCode: '9', date, dataSource: 'USIB' }).ok).toBe(false);
  });

  it('accepts a valid company id and rejects malformed ones', () => {
    const ok = parseTradesparqQuery({ kind: 'companyInfo', comId: '707cfcee92e933cfa77f698574eff2a4' });
    expect(ok.ok).toBe(true);
    expect(parseTradesparqQuery({ kind: 'companyInfo', comId: 'abc' }).ok).toBe(false);
  });

  it('accepts a bounded, deduplicated company batch', () => {
    const comId = '707cfcee92e933cfa77f698574eff2a4';
    const result = parseTradesparqQuery({ kind: 'companyBatch', comIds: [comId, comId] });
    expect(result.ok).toBe(true);
    if (result.ok && result.data.kind === 'companyBatch') expect(result.data.comIds).toEqual([comId]);
    expect(parseTradesparqQuery({ kind: 'companyBatch', comIds: [] }).ok).toBe(false);
    expect(parseTradesparqQuery({ kind: 'companyBatch', comIds: ['abc'] }).ok).toBe(false);
  });

  it('accepts company records only with a known role', () => {
    const comId = '707cfcee92e933cfa77f698574eff2a4';
    expect(parseTradesparqQuery({ kind: 'companyRecords', comId, role: 'buyer', date, page: 1, pageSize: 10 }).ok).toBe(true);
    expect(parseTradesparqQuery({ kind: 'companyRecords', comId, role: 'partner', date, page: 1, pageSize: 10 }).ok).toBe(false);
    expect(parseTradesparqQuery({ kind: 'companyRecords', comId, role: 'buyer', date, page: 1, pageSize: LEAD_SOURCE_LIMITS.pageSizeMax + 1 }).ok).toBe(false);
  });

  it('accepts dictionaries and rejects unknown kinds', () => {
    expect(parseTradesparqQuery({ kind: 'dictionaries' }).ok).toBe(true);
    expect(parseTradesparqQuery({ kind: 'emails' }).ok).toBe(false);
  });
});
