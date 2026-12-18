import { describe, expect, it, vi } from 'vitest';
import { PostgresLeadCandidateRepository } from '../../server/adapters/postgres/lead-candidate-repository';

describe('lead candidate repository ownership', () => {
  it('does not update another owner candidate on conflict', async () => {
    const existing = {
      id: '11111111-1111-1111-1111-111111111111', com_id: 'a'.repeat(32), company_name: 'Owner Co',
      country: 'US', role: 'buyer', segment: 'buyer', emails: ['owner@example.test'], phones: [],
      address: null, trade_summary: null, status: 'new', created_at: new Date(), updated_at: new Date(),
      owner_user_id: '22222222-2222-2222-2222-222222222222',
    };
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [existing] });
    const repo = new PostgresLeadCandidateRepository({ query } as never, { write: vi.fn() });

    const result = await repo.add('33333333-3333-3333-3333-333333333333', {
      comId: 'a'.repeat(32), companyName: 'Other Co', country: 'US', role: 'buyer', segment: 'buyer',
      emails: ['attacker@example.test'], phones: ['123'], address: 'Changed', tradeSummary: { source: 'external' },
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.data.mine).toBe(false);
    expect(String(query.mock.calls[0]?.[0])).toContain('WHERE crm_lead_candidates.owner_user_id = EXCLUDED.owner_user_id');
    expect(String(query.mock.calls[1]?.[0])).toContain('SELECT * FROM crm_lead_candidates');
  });
});
