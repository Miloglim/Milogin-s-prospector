import { failure, success, type Result } from './crm';

export const LEAD_CANDIDATE_ROUTES = { base: '/api/crm/lead-candidates' } as const;
export const LEAD_CANDIDATE_STATUSES = ['new', 'converted', 'ignored'] as const;
export type LeadCandidateStatus = (typeof LEAD_CANDIDATE_STATUSES)[number];
export const LEAD_CANDIDATE_SEGMENTS = ['overseas-agent', 'buyer', 'supplier', 'company'] as const;
export type LeadCandidateSegment = (typeof LEAD_CANDIDATE_SEGMENTS)[number];
export const LEAD_CANDIDATE_LIMITS = { page: 50, pageMax: 200, text: 300, emails: 100, phones: 50, summary: 20000 } as const;

export interface LeadCandidateInput {
  comId: string;
  companyName: string;
  country?: string;
  role: 'buyer' | 'supplier';
  segment?: LeadCandidateSegment;
  emails: string[];
  phones: string[];
  address?: string;
  tradeSummary?: Record<string, unknown>;
}

export interface LeadCandidate extends LeadCandidateInput {
  id: string;
  status: LeadCandidateStatus;
  createdAt: string;
  updatedAt: string;
  /** false when another account already holds this company in their candidate list. */
  mine?: boolean;
}

export interface LeadCandidatePage { items: LeadCandidate[]; total: number }

const COM_ID = /^[a-f0-9]{32}$/i;
const text = (value: unknown, max: number): string | null => typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : null;
const strings = (value: unknown, max: number): string[] | null => Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && item.length <= 300) ? value as string[] : null;

export function parseLeadCandidate(value: unknown): Result<LeadCandidateInput> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('INVALID_INPUT', '候选参数无效');
  const input = value as Record<string, unknown>;
  const comId = typeof input.comId === 'string' && COM_ID.test(input.comId) ? input.comId : null;
  const companyName = text(input.companyName, LEAD_CANDIDATE_LIMITS.text);
  const emails = strings(input.emails ?? [], LEAD_CANDIDATE_LIMITS.emails);
  const phones = strings(input.phones ?? [], LEAD_CANDIDATE_LIMITS.phones);
  if (!comId || !companyName || !emails || !phones) return failure('INVALID_INPUT', '候选参数无效');
  if (input.role !== 'buyer' && input.role !== 'supplier') return failure('INVALID_INPUT', '企业角色无效');
  const segment = input.segment === undefined ? undefined : (LEAD_CANDIDATE_SEGMENTS as readonly unknown[]).includes(input.segment) ? input.segment as LeadCandidateSegment : null;
  if (segment === null) return failure('INVALID_INPUT', '线索类型无效');
  const country = input.country === undefined ? undefined : text(input.country, 100) ?? undefined;
  const address = input.address === undefined ? undefined : text(input.address, 500) ?? undefined;
  const tradeSummary = input.tradeSummary && typeof input.tradeSummary === 'object' && !Array.isArray(input.tradeSummary) ? input.tradeSummary as Record<string, unknown> : undefined;
  if (tradeSummary && JSON.stringify(tradeSummary).length > LEAD_CANDIDATE_LIMITS.summary) return failure('INVALID_INPUT', '贸易摘要过大');
  return success({ comId, companyName, country, role: input.role, segment, emails, phones, address, tradeSummary });
}
