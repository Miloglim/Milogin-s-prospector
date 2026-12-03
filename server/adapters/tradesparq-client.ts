import { createHash } from 'node:crypto';
import { failure, success, type Result } from '../core/crm';
import type {
  TradesparqCompanyHit, TradesparqCompanyInfo, TradesparqDictionaries,
  TradesparqDictionaryItem, TradesparqQuery, TradesparqTradeRecord,
} from '../core/lead-source';

const BASE = 'https://api.tradesparq.com';
const TIMEOUT_MS = 20000;
const MAX_BODY_CHARS = 8 * 1024 * 1024;

export interface TradesparqClient {
  configured: boolean;
  buyerStats(input: Extract<TradesparqQuery, { kind: 'buyerStats' }>): Promise<Result<{ hits: number; items: TradesparqCompanyHit[] }>>;
  companyInfo(comId: string): Promise<Result<TradesparqCompanyInfo>>;
  companyRecords(input: Extract<TradesparqQuery, { kind: 'companyRecords' }>): Promise<Result<{ hits: number; items: TradesparqTradeRecord[] }>>;
  dictionaries(): Promise<Result<TradesparqDictionaries>>;
}

export function tradesparqSignature(uid: string, secret: string, timestamp: number, payload: string): string {
  return createHash('md5').update(`${uid}${timestamp}${secret}${payload}`, 'utf8').digest('hex');
}

const str = (value: unknown): string => typeof value === 'string' ? value : '';
const num = (value: unknown): number => typeof value === 'number' ? value : Number(value) || 0;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : (typeof value === 'string' && value ? [value] : []);
const zh = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  try { const parsed = JSON.parse(value) as Record<string, unknown>; return str(parsed['zh-cn']) || str(parsed.en); } catch { return value; }
};

export function createTradesparqClient(
  env: { uid?: string; secret?: string } = { uid: process.env.TRADESPARQ_API_UID, secret: process.env.TRADESPARQ_API_SECRET },
  fetchImpl: typeof fetch = fetch,
): TradesparqClient {
  const uid = env.uid?.trim() ?? '';
  const secret = env.secret?.trim() ?? '';
  const configured = uid.length > 0 && secret.length > 0;

  async function post(path: string, body: unknown): Promise<Result<Record<string, unknown>>> {
    if (!configured) return failure('UNAVAILABLE', '外贸公社查询服务未配置');
    const payload = JSON.stringify(body);
    const timestamp = Date.now();
    const headers = {
      'Content-Type': 'application/json',
      'X-API-UID': uid,
      'X-API-REQUEST-TIMESTAMP': String(timestamp),
      'X-API-REQUEST-SIGN': tradesparqSignature(uid, secret, timestamp, payload),
    };
    let response: Response;
    try {
      response = await fetchImpl(`${BASE}${path}`, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      return failure('UNAVAILABLE', error instanceof Error && error.name === 'TimeoutError' ? '外贸公社响应超时' : '无法连接外贸公社');
    }
    const raw = await response.text();
    if (raw.length > MAX_BODY_CHARS) return failure('UNAVAILABLE', '外贸公社返回内容过大');
    if (!response.ok) {
      let detail = '';
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        detail = str(parsed.detail) || str(parsed.message) || str(parsed.msg) || str(parsed.error);
      } catch {
        // Non-JSON error pages carry no structured detail; the status code is the only signal.
      }
      if (response.status === 403 && /illegal ip/i.test(detail)) return failure('UNAVAILABLE', '外贸公社拒绝了当前出口 IP，请让主账号把中心出口 IP 加入白名单');
      if (response.status === 403 && /no user found/i.test(detail)) return failure('UNAVAILABLE', '外贸公社未识别该 API ID，请检查密钥是否属于当前网关');
      if (response.status === 429) return failure('RATE_LIMITED', '外贸公社调用频率超限，请稍后再试');
      if (/至少有一个正向严格约束条件/.test(detail)) return failure('INVALID_INPUT', '请填写产品词或至少 2 位 HS 编码');
      if (/hs_code 长度不能小于 2/.test(detail)) return failure('INVALID_INPUT', 'HS 编码至少 2 位');
      if (/date is out of your authorized range/i.test(detail)) return failure('UNAVAILABLE', '当前账号未授权这个日期范围');
      if (/page_size/.test(detail)) return failure('INVALID_INPUT', '分页参数不合法');
      return failure('UNAVAILABLE', detail ? `外贸公社拒绝：${detail}` : `外贸公社返回 ${response.status}`);
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return failure('UNAVAILABLE', '外贸公社返回格式异常');
      return success(parsed as Record<string, unknown>);
    } catch {
      // Upstream may return HTML error pages; never echo the body.
      return failure('UNAVAILABLE', '外贸公社返回非 JSON 内容');
    }
  }

  function record(row: Record<string, unknown>): TradesparqTradeRecord {
    const others = (row.others ?? {}) as Record<string, unknown>;
    return {
      id: str(row.id), date: str(row.date),
      buyer: str(row.buyer), buyerId: str(row.buyer_id), buyerIsLog: row.buyer_is_log === true, buyerIsNvl: row.buyer_is_nvl === true,
      supplier: str(row.supplier), supplierId: str(row.supplier_id), supplierIsLog: row.supplier_is_log === true, supplierIsNvl: row.supplier_is_nvl === true,
      origCountry: str(row.orig_country), origPort: str(row.orig_port), destCountry: str(row.dest_country), destPort: str(row.dest_port),
      weight: num(row.weight), quantity: num(row.quantity), quantityUnit: str(row.quantity_unit), teu: num(row.teu),
      containerNo: str(row.container_no), carrier: str(row.carrier_name), vessel: str(row.vessel_name), voyage: str(others.voyageNumber),
      transType: str(row.trans_type), product: str(row.prod_desc), dataSource: str(row.data_source),
    };
  }

  return {
    configured,
    async buyerStats(input) {
      const prefix = input.role === 'buyer' ? 'buyer' : 'supplier';
      const body: Record<string, unknown> = {
        source_type: '1', data_source: [input.dataSource], date: [input.date.start, input.date.end],
        page: input.page, page_size: input.pageSize,
      };
      if (input.product) body.prod_desc = input.product;
      if (input.hsCode) body.hs_code = input.hsCode;
      if (input.destCountry) body.dest_country = [input.destCountry];
      if (input.origCountry) body.orig_country = [input.origCountry];
      if (input.logistics === 'only-log') body[`${prefix}_is_log`] = true;
      if (input.logistics === 'only-nvl') body[`${prefix}_is_nvl`] = true;
      if (input.logistics === 'exclude') { body[`${prefix}_is_log`] = false; body[`${prefix}_is_nvl`] = false; }
      const result = await post(input.role === 'buyer' ? '/cds/search/stats/buyer' : '/cds/search/stats/supplier', body);
      if (!result.ok) return result;
      const buckets = Array.isArray(result.data.buckets) ? result.data.buckets : [];
      const items = buckets.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
        .map(row => ({ comId: str(row.val), name: str(row.name), count: num(row.count) }))
        .filter(row => row.comId && row.name);
      return success({ hits: num(result.data.hits), items });
    },
    async companyInfo(comId) {
      const result = await post('/cds/company/info', { com_id: comId });
      if (!result.ok) return result;
      const data = result.data;
      return success({
        comId: str(data.uuid) || comId,
        name: str(data.name) || str(data.uname),
        emails: strings(data.email),
        phones: strings(data.phone),
        address: str(data.address),
        country: str(data.country),
        city: strings(data.city),
        postalCode: strings(data.postal_code).length ? strings(data.postal_code) : strings(data.postalCode),
      });
    },
    async companyRecords(input) {
      const body: Record<string, unknown> = {
        source_type: '1', com_uid: input.comId, com_role: input.role,
        date: [input.date.start, input.date.end], page: input.page, page_size: input.pageSize,
      };
      const result = await post('/cds/search/company/record', body);
      if (!result.ok) return result;
      const rows = Array.isArray(result.data.records) ? result.data.records : [];
      return success({ hits: num(result.data.hits), items: rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object').map(record) });
    },
    async dictionaries() {
      const [countries, sources, incoterms, transTypes] = await Promise.all([
        post('/ods/countries/query', {}), post('/ods/data_sources/query', {}),
        post('/ods/incoterms/query', {}), post('/ods/trans_type_code/query', {}),
      ]);
      if (!countries.ok) return countries;
      if (!sources.ok) return sources;
      if (!incoterms.ok) return incoterms;
      if (!transTypes.ok) return transTypes;
      const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object') : [];
      const map = (rows: Record<string, unknown>[], key: string, label: (row: Record<string, unknown>) => string, extra?: (row: Record<string, unknown>) => Partial<TradesparqDictionaryItem>): TradesparqDictionaryItem[] =>
        rows.map(row => ({ key: str(row[key]), label: label(row), ...extra?.(row) })).filter(item => item.key && item.label);
      const flow = (row: Record<string, unknown>): Partial<TradesparqDictionaryItem> => {
        const ie = str(row.ie).toUpperCase();
        return ie === 'I' || ie === 'E' ? { ie } : {};
      };
      return success({
        countries: map(list(countries.data.result), 'code', row => zh(row.zhName) || str(row.enName) || str(row.code)),
        dataSources: map(list(sources.data.result), 'new_key', row => zh(row.info) || str(row.new_key), flow),
        incoterms: map(list(incoterms.data.result), 'key', row => zh(row.remark) || str(row.key)),
        transTypes: map(list(transTypes.data.result), 'key', row => zh(row.remark) || str(row.key)),
      });
    },
  };
}
