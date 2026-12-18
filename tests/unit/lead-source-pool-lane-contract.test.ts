import { describe, expect, it } from 'vitest';
import { parseLeadSourcePoolFilter, LEAD_SOURCE_LANES } from '../../server/core/lead-source-pool';

describe('lead source pool lane filter', () => {
  it('accepts every declared lane and defaults to all', () => {
    for (const lane of LEAD_SOURCE_LANES) {
      const result = parseLeadSourcePoolFilter({ lane });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.data.lane).toBe(lane);
    }
    const empty = parseLeadSourcePoolFilter({});
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.data.lane).toBe('');
  });

  it('rejects an unknown lane instead of silently returning everything', () => {
    const result = parseLeadSourcePoolFilter({ lane: 'mars' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT');
  });

  it('accepts the external source used by the lead hunt', () => {
    const result = parseLeadSourcePoolFilter({ source: 'external' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.source).toBe('external');
  });

  it('accepts the Freightnet source in the pool filter', () => {
    const result = parseLeadSourcePoolFilter({ source: 'freightnet' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.source).toBe('freightnet');
  });

  it('still rejects an unknown source', () => {
    const result = parseLeadSourcePoolFilter({ source: 'custom-csv' });
    expect(result.ok).toBe(false);
  });
});
