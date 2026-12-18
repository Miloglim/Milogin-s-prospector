import { failure, success, type Result } from './crm';

export const LEAD_SOURCE_POOL_ROUTES = { list: '/api/crm/lead-source-pool' } as const;
export const LEAD_SOURCE_POOL_LIMITS = {
  searchMax: 100,
  countryMax: 40,
  pageDefault: 50,
  pageMax: 200,
} as const;

export type LeadSourcePoolStatus = 'all' | 'duplicates' | 'in-crm' | 'in-candidates' | 'unique';

/** Trade lanes used by external lead collection; empty string means unclassified. */
export const LEAD_SOURCE_LANES = ['', 'sea', 'mir', 'eu', 'bsi', 'na', 'latam', 'af'] as const;
export type LeadSourceLane = (typeof LEAD_SOURCE_LANES)[number];

/**
 * Prospecting priority per trade lane. 1 = primary, higher = later.
 * 2026-12-06 用户指定：拉美、欧地为主攻。美加属另一个团队，不抓。
 */
export const LEAD_LANE_PRIORITY: Record<string, number> = {
  eu: 1, latam: 1, sea: 2, mir: 2, bsi: 2, af: 3, na: 4,
};

export const LEAD_PRIORITY_LABELS: Record<number, string> = {
  1: '主攻', 2: '次攻', 3: '观察', 4: '不投',
};

export function lanePriority(lane?: string): number {
  return LEAD_LANE_PRIORITY[(lane ?? '').trim()] ?? 9;
}

/** Single source of truth for priority ordering; the hub loads the compiled copy. */
export function lanePriorityCase(column: string): string {
  const branches = Object.entries(LEAD_LANE_PRIORITY)
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([lane, weight]) => `WHEN '${lane}' THEN ${weight}`)
    .join(' ');
  return `CASE ${column} ${branches} ELSE 9 END`;
}

/** Country to trade-lane mapping, used when a source does not carry a lane. */
export const LANE_BY_COUNTRY: Record<string, string> = {
  VN: 'sea', TH: 'sea', ID: 'sea', MY: 'sea', PH: 'sea', SG: 'sea', KH: 'sea', LA: 'sea', MM: 'sea', BN: 'sea', TL: 'sea',
  IN: 'mir', PK: 'mir', BD: 'mir', LK: 'mir', AE: 'mir', SA: 'mir', QA: 'mir', OM: 'mir', KW: 'mir', BH: 'mir', IR: 'mir', YE: 'mir',
  DE: 'eu', NL: 'eu', BE: 'eu', FR: 'eu', ES: 'eu', IT: 'eu', GR: 'eu', TR: 'eu', PT: 'eu', GB: 'eu', IE: 'eu',
  PL: 'eu', SE: 'eu', DK: 'eu', FI: 'eu', NO: 'eu', AT: 'eu', CH: 'eu', CZ: 'eu', SK: 'eu', SI: 'eu', HR: 'eu',
  RO: 'bsi', BG: 'bsi', GE: 'bsi', IL: 'bsi', UA: 'bsi', MD: 'bsi', AM: 'bsi', AZ: 'bsi', CY: 'bsi', MT: 'bsi',
  US: 'na', CA: 'na',
  BR: 'latam', AR: 'latam', PE: 'latam', CL: 'latam', CO: 'latam', MX: 'latam', EC: 'latam', UY: 'latam',
  PY: 'latam', BO: 'latam', VE: 'latam', PA: 'latam', CR: 'latam', GT: 'latam', SV: 'latam', HN: 'latam',
  NI: 'latam', DO: 'latam', CU: 'latam', JM: 'latam', TT: 'latam',
  NG: 'af', GH: 'af', KE: 'af', TZ: 'af', ZA: 'af', MA: 'af', EG: 'af', CI: 'af', SN: 'af', CM: 'af',
  ET: 'af', UG: 'af', ZM: 'af', ZW: 'af', MZ: 'af', AO: 'af', DZ: 'af', TN: 'af', LY: 'af', SD: 'af',
};

export function laneForCountry(country?: string): string {
  return LANE_BY_COUNTRY[(country ?? '').trim().toUpperCase()] ?? '';
}

export interface LeadSourcePoolFilter {
  search: string;
  country: string;
  segment: string;
  source: string;
  lane: string;
  review: string;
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
  website?: string;
  persons?: Array<{ name: string; title: string }>;
  source?: string;
  lane?: string;
  reviewFlag?: string;
  /** Derived from lane; 1 main, 2 secondary, 3 watch, 4 excluded. */
  priority?: number;
  shipments?: number;
  lastTradeDate?: string;
  seenCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  duplicateCount: number;
  inCrm: boolean;
  inCandidates: boolean;
  replyCount?: number;
  bounceCount?: number;
  inDeal?: boolean;
  /** Derived: replies x3 + deal x10 - bounces x2. Computed on read, never stored. */
  heat?: number;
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
const SOURCES = new Set(['', 'tradesparq', 'fiata', 'freightnet', 'directory', 'external']);
const LANES = new Set<string>(LEAD_SOURCE_LANES);
const REVIEWS = new Set(['', 'country-mismatch']);
const text = (value: unknown, max: number): string => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function parseLeadSourcePoolFilter(value: unknown): Result<LeadSourcePoolFilter> {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const status = text(input.status, 20) || 'all';
  const segment = text(input.segment, 30);
  const source = text(input.source, 20);
  const lane = text(input.lane, 20);
  const review = text(input.review, 30);
  if (!STATUSES.includes(status as LeadSourcePoolStatus) || !SEGMENTS.has(segment) || !SOURCES.has(source) || !LANES.has(lane) || !REVIEWS.has(review)) return failure('INVALID_INPUT', '公海筛选参数无效');
  const limit = input.limit === undefined ? LEAD_SOURCE_POOL_LIMITS.pageDefault : Number(input.limit);
  const offset = input.offset === undefined ? 0 : Number(input.offset);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEAD_SOURCE_POOL_LIMITS.pageMax || !Number.isSafeInteger(offset) || offset < 0) return failure('INVALID_INPUT', '公海分页参数无效');
  const hasEmail = input.hasEmail === true || input.hasEmail === '1' || input.hasEmail === 'true';
  return success({
    search: text(input.search, LEAD_SOURCE_POOL_LIMITS.searchMax),
    country: text(input.country, LEAD_SOURCE_POOL_LIMITS.countryMax).toUpperCase(),
    segment, source, lane, review, hasEmail, status: status as LeadSourcePoolStatus, limit, offset,
  });
}
