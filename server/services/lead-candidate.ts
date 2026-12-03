import type { Identity } from '../core/auth';
import { failure, success, type Result } from '../core/crm';
import { parseLeadCandidate, LEAD_CANDIDATE_LIMITS, LEAD_CANDIDATE_STATUSES, type LeadCandidate, type LeadCandidatePage, type LeadCandidateStatus } from '../core/lead-candidate';
import type { PostgresLeadCandidateRepository } from '../adapters/postgres/lead-candidate-repository';

interface AuthPort { me(token: string): Promise<Result<Identity>> }

export interface LeadCandidateService {
  add(token: string, input: unknown): Promise<Result<LeadCandidate>>;
  list(token: string, query: { status?: string; search?: string; limit?: number; offset?: number }): Promise<Result<LeadCandidatePage>>;
  setStatus(token: string, id: string, status: unknown): Promise<Result<LeadCandidate>>;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function createLeadCandidateService(deps: { auth: AuthPort; repo: PostgresLeadCandidateRepository }): LeadCandidateService {
  async function identity(token: string): Promise<Result<Identity>> {
    if (!TOKEN.test(token)) return failure('UNAUTHORIZED', '会话无效');
    return deps.auth.me(token);
  }

  return {
    async add(token, input) {
      const who = await identity(token);
      if (!who.ok) return who;
      const parsed = parseLeadCandidate(input);
      if (!parsed.ok) return parsed;
      return deps.repo.add(who.data.userId, parsed.data);
    },
    async list(token, query) {
      const who = await identity(token);
      if (!who.ok) return who;
      const status = query.status === undefined || query.status === '' ? undefined : (LEAD_CANDIDATE_STATUSES as readonly string[]).includes(query.status) ? query.status as LeadCandidateStatus : null;
      const limit = query.limit ?? LEAD_CANDIDATE_LIMITS.page;
      const offset = query.offset ?? 0;
      const search = typeof query.search === 'string' ? query.search.trim() : '';
      if (status === null || !Number.isSafeInteger(limit) || limit < 1 || limit > LEAD_CANDIDATE_LIMITS.pageMax || !Number.isSafeInteger(offset) || offset < 0 || search.length > 100) return failure('INVALID_INPUT', '候选查询参数无效');
      return deps.repo.list(who.data.userId, { status, search, limit, offset });
    },
    async setStatus(token, id, status) {
      const who = await identity(token);
      if (!who.ok) return who;
      if (!UUID.test(id) || typeof status !== 'string' || !(LEAD_CANDIDATE_STATUSES as readonly string[]).includes(status)) return failure('INVALID_INPUT', '候选状态参数无效');
      return deps.repo.setStatus(who.data.userId, id, status as LeadCandidateStatus);
    },
  };
}
