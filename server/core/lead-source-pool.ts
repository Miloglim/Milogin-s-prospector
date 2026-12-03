import { failure, success, type Result } from './crm';

export const LEAD_SOURCE_POOL_ROUTES = { list: '/api/crm/lead-source-pool' } as const;
export const LEAD_SOURCE_POOL_LIMITS = {
  searchMax: 100,
  countryMax: 40,
  pageDefault: 50,
  pageMax: 200,
} as const;

export type LeadSourcePoolStatus = 'all' | 'duplicates' | 'in-crm' | 'in-candidates' | 'unique';

export interface LeadSourcePoolFilter {
  search: string;
  country: string;
  segment: string;
  hasEmail: boolean;
  status: LeadSourcePoolStatus;
  limit: number;
  offset: number;
}

export interface LeadSourcePoolRow {
  comId: string;
  companyName: string;
  country?: string;
  role: 'buyer' | 'supplier';
  segment?: string;
  emails: string[];
  phones: string[];
  address?: string;
  shipments?: number;
  lastTradeDate?: string;
  seenCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  duplicateCount: number;
  inCrm: boolean;
  inCandidates: boolean;
}

export interface LeadSourcePoolStats {
  total: number;
  withEmail: number;
  duplicates: number;
  inCrm: number;
  inCandidates: number;
}

export interface LeadSourcePoolPage {
  items: LeadSourcePoolRow[];
  total: number;
  stats: LeadSourcePoolStats;
}

const STATUSES: readonly LeadSourcePoolStatus[] = ['all', 'duplicates', 'in-crm', 'in-candidates', 'unique'];
const SEGMENTS = new Set(['', 'overseas-agent', 'buyer', 'supplier', 'company']);
const text = (value: unknown, max: number): string => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function parseLeadSourcePoolFilter(value: unknown): Result<LeadSourcePoolFilter> {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const status = text(input.status, 20) || 'all';
  const segment = text(input.segment, 30);
  if (!STATUSES.includes(status as LeadSourcePoolStatus) || !SEGMENTS.has(segment)) return failure('INVALID_INPUT', '公海筛选参数无效');
  const limit = input.limit === undefined ? LEAD_SOURCE_POOL_LIMITS.pageDefault : Number(input.limit);
  const offset = input.offset === undefined ? 0 : Number(input.offset);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEAD_SOURCE_POOL_LIMITS.pageMax || !Number.isSafeInteger(offset) || offset < 0) return failure('INVALID_INPUT', '公海分页参数无效');
  const hasEmail = input.hasEmail === true || input.hasEmail === '1' || input.hasEmail === 'true';
  return success({
    search: text(input.search, LEAD_SOURCE_POOL_LIMITS.searchMax),
    country: text(input.country, LEAD_SOURCE_POOL_LIMITS.countryMax).toUpperCase(),
    segment, hasEmail, status: status as LeadSourcePoolStatus, limit, offset,
  });
}
