import { failure, success, type Result } from './crm';

export const LEAD_SOURCE_ROUTES = {
  tradesparq: '/api/crm/lead-sources/tradesparq/search',
} as const;

export const LEAD_SOURCE_LIMITS = {
  keywordMax: 100,
  dateSpanYears: 3,
  pageMax: 100,
  pageSizeDefault: 20,
  pageSizeMax: 50,
  companyBatchMax: 10,
  perUserPerMinute: 20,
  cacheTtlSeconds: 3600,
  companyTtlSeconds: 7 * 24 * 3600,
  recordTtlSeconds: 24 * 3600,
  dictionaryTtlSeconds: 24 * 3600,
  cacheEntries: 200,
} as const;

export interface TradesparqDateRange { start: string; end: string }

export type TradesparqRole = 'buyer' | 'supplier';
export type TradesparqLogistics = 'all' | 'only-log' | 'only-nvl' | 'exclude';

export type TradesparqQuery =
  | { kind: 'buyerStats'; role: TradesparqRole; logistics: TradesparqLogistics; product?: string; hsCode?: string; destCountry?: string; origCountry?: string; date: TradesparqDateRange; dataSource: string; page: number; pageSize: number }
  | { kind: 'companyInfo'; comId: string }
  | { kind: 'companyBatch'; comIds: string[] }
  | { kind: 'companyRecords'; comId: string; role: TradesparqRole; date: TradesparqDateRange; page: number; pageSize: number }
  | { kind: 'dictionaries' };

export interface TradesparqCompanyHit {
  comId: string;
  name: string;
  count: number;
}

export interface TradesparqCompanyInfo {
  comId: string;
  name: string;
  emails: string[];
  phones: string[];
  address: string;
  country: string;
  city: string[];
  postalCode: string[];
}

export interface TradesparqTradeRecord {
  id: string;
  date: string;
  buyer: string;
  buyerId: string;
  buyerIsLog: boolean;
  buyerIsNvl: boolean;
  supplier: string;
  supplierId: string;
  supplierIsLog: boolean;
  supplierIsNvl: boolean;
  origCountry: string;
  origPort: string;
  destCountry: string;
  destPort: string;
  weight: number;
  quantity: number;
  quantityUnit: string;
  teu: number;
  containerNo: string;
  carrier: string;
  vessel: string;
  voyage: string;
  transType: string;
  product: string;
  dataSource: string;
}

export interface TradesparqDictionaryItem { key: string; label: string; ie?: 'I' | 'E' }

export interface TradesparqCompanyStatus {
  comId: string;
  inCrm: boolean;
  inCandidates: boolean;
  duplicateCount: number;
}

export interface TradesparqDictionaries {
  countries: TradesparqDictionaryItem[];
  dataSources: TradesparqDictionaryItem[];
  incoterms: TradesparqDictionaryItem[];
  transTypes: TradesparqDictionaryItem[];
}

export type TradesparqAnswer =
  | { kind: 'buyerStats'; hits: number; items: TradesparqCompanyHit[]; page: number; pageSize: number; cached: boolean; fetchedAt: string }
  | { kind: 'companyInfo'; company: TradesparqCompanyInfo; cached: boolean; fetchedAt: string }
  | { kind: 'companyBatch'; companies: TradesparqCompanyInfo[]; statuses: TradesparqCompanyStatus[]; failed: string[]; cached: boolean; fetchedAt: string }
  | { kind: 'companyRecords'; hits: number; items: TradesparqTradeRecord[]; page: number; pageSize: number; cached: boolean; fetchedAt: string }
  | { kind: 'dictionaries'; dictionaries: TradesparqDictionaries; cached: boolean; fetchedAt: string };

const DATE = /^\d{8}$/;
const COM_ID = /^[a-f0-9]{32}$/i;

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function optional(value: unknown, max: number): string | undefined | null {
  if (value === undefined || value === null || value === '') return undefined;
  return text(value, max);
}

function dateRange(value: unknown): TradesparqDateRange | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const start = input.start; const end = input.end;
  if (typeof start !== 'string' || typeof end !== 'string' || !DATE.test(start) || !DATE.test(end) || start > end) return null;
  const startYear = Number(start.slice(0, 4)); const endYear = Number(end.slice(0, 4));
  if (endYear - startYear > LEAD_SOURCE_LIMITS.dateSpanYears + 1) return null;
  return { start, end };
}

function integer(value: unknown, min: number, max: number, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  return Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

export function parseTradesparqQuery(value: unknown): Result<TradesparqQuery> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('INVALID_INPUT', '查询参数无效');
  const input = value as Record<string, unknown>;
  if (input.kind === 'buyerStats') {
    const product = optional(input.product, LEAD_SOURCE_LIMITS.keywordMax);
    const hsCode = optional(input.hsCode, 10);
    const destCountry = optional(input.destCountry, 2);
    const origCountry = optional(input.origCountry, 2);
    const dataSource = text(input.dataSource, 8);
    const date = dateRange(input.date);
    if (product === null || hsCode === null || destCountry === null || origCountry === null || !dataSource || !date) return failure('INVALID_INPUT', '查询条件无效');
    if (!product && !hsCode) return failure('INVALID_INPUT', '请填写产品词或 HS 编码');
    const role = input.role === 'supplier' ? 'supplier' : input.role === 'buyer' ? 'buyer' : null;
    const logistics = input.logistics === 'only-log' || input.logistics === 'only-nvl' || input.logistics === 'exclude' ? input.logistics : input.logistics === 'all' || input.logistics === undefined ? 'all' : null;
    if (!role || !logistics) return failure('INVALID_INPUT', '企业角色或物流筛选无效');
    if (hsCode && hsCode.length < 2) return failure('INVALID_INPUT', 'HS 编码至少 2 位');
    const page = integer(input.page, 1, LEAD_SOURCE_LIMITS.pageMax, 1);
    const pageSize = integer(input.pageSize, 10, LEAD_SOURCE_LIMITS.pageSizeMax, LEAD_SOURCE_LIMITS.pageSizeDefault);
    if (page === null || pageSize === null) return failure('INVALID_INPUT', '分页参数无效');
    return success({
      kind: 'buyerStats', role, logistics, product, hsCode,
      destCountry: destCountry?.toUpperCase(), origCountry: origCountry?.toUpperCase(),
      date, dataSource: dataSource.toUpperCase(), page, pageSize,
    });
  }
  if (input.kind === 'companyInfo') {
    const comId = text(input.comId, 32);
    if (!comId || !COM_ID.test(comId)) return failure('INVALID_INPUT', '公司 ID 无效');
    return success({ kind: 'companyInfo', comId });
  }
  if (input.kind === 'companyBatch') {
    const raw = Array.isArray(input.comIds) ? input.comIds : null;
    if (!raw || raw.length < 1 || raw.length > LEAD_SOURCE_LIMITS.companyBatchMax) return failure('INVALID_INPUT', '批量公司数量无效');
    const comIds = [...new Set(raw.map(value => text(value, 32)))];
    if (comIds.some(value => !value || !COM_ID.test(value))) return failure('INVALID_INPUT', '公司 ID 无效');
    return success({ kind: 'companyBatch', comIds: comIds as string[] });
  }
  if (input.kind === 'companyRecords') {
    const comId = text(input.comId, 32);
    const date = dateRange(input.date);
    const role = input.role === 'supplier' ? 'supplier' : input.role === 'buyer' ? 'buyer' : null;
    if (!comId || !COM_ID.test(comId) || !date || !role) return failure('INVALID_INPUT', '企业记录参数无效');
    const page = integer(input.page, 1, LEAD_SOURCE_LIMITS.pageMax, 1);
    const pageSize = integer(input.pageSize, 10, LEAD_SOURCE_LIMITS.pageSizeMax, LEAD_SOURCE_LIMITS.pageSizeDefault);
    if (page === null || pageSize === null) return failure('INVALID_INPUT', '分页参数无效');
    return success({ kind: 'companyRecords', comId, role, date, page, pageSize });
  }
  if (input.kind === 'dictionaries') return success({ kind: 'dictionaries' });
  return failure('INVALID_INPUT', '不支持的查询类型');
}
