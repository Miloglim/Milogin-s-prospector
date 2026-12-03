import type { Identity } from '../core/auth';
import { failure, type Result } from '../core/crm';
import { parseLeadSourcePoolFilter, type LeadSourcePoolPage } from '../core/lead-source-pool';
import type { PostgresLeadSourcePoolRepository } from '../adapters/postgres/lead-source-pool-repository';

interface AuthPort { me(token: string): Promise<Result<Identity>> }
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface LeadSourcePoolService {
  list(token: string, query: unknown): Promise<Result<LeadSourcePoolPage>>;
}

export function createLeadSourcePoolService(deps: { auth: AuthPort; repo: PostgresLeadSourcePoolRepository }): LeadSourcePoolService {
  return {
    async list(token, query) {
      if (!TOKEN.test(token)) return failure('UNAUTHORIZED', '会话无效');
      const identity = await deps.auth.me(token);
      if (!identity.ok) return identity;
      const filter = parseLeadSourcePoolFilter(query);
      if (!filter.ok) return filter;
      return deps.repo.list(filter.data);
    },
  };
}
