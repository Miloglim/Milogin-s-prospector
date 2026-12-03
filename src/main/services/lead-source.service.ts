import type { Result } from '../../../server/core/crm';
import { parseTradesparqQuery, type TradesparqAnswer, type TradesparqQuery } from '../../shared/lead-source';

export interface LeadSourceClient {
  leadSourceSearch(input: TradesparqQuery): Promise<Result<TradesparqAnswer>>;
}

export function createLeadSourceService(client: LeadSourceClient) {
  return {
    async search(input: unknown): Promise<Result<TradesparqAnswer>> {
      const parsed = parseTradesparqQuery(input);
      if (!parsed.ok) return parsed;
      return client.leadSourceSearch(parsed.data);
    },
  };
}
