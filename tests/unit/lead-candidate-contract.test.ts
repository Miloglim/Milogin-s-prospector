import { describe, expect, it } from 'vitest';
import { parseLeadCandidate } from '../../server/core/lead-candidate';

const comId = '707cfcee92e933cfa77f698574eff2a4';
const base = { comId, companyName: 'ACME LOGISTICS', role: 'buyer', emails: [], phones: [] };

describe('lead candidate contract', () => {
  it('carries the overseas-agent segment used by the China-export query', () => {
    const result = parseLeadCandidate({ ...base, segment: 'overseas-agent' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.segment).toBe('overseas-agent');
  });

  it('rejects an unknown segment instead of silently relabeling it', () => {
    expect(parseLeadCandidate({ ...base, segment: 'freight-forwarder' }).ok).toBe(false);
  });

  it('keeps imports and older callers working without a segment', () => {
    const result = parseLeadCandidate(base);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.segment).toBeUndefined();
  });
});
