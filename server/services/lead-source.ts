import { createHash } from 'node:crypto';
import type { Identity } from '../core/auth';
import { failure, success, type Result } from '../core/crm';
import { LEAD_SOURCE_LIMITS, parseTradesparqQuery, type TradesparqAnswer, type TradesparqCompanyHit, type TradesparqCompanyInfo, type TradesparqCompanyStatus, type TradesparqQuery, type TradesparqTradeRecord } from '../core/lead-source';
import type { TradesparqClient } from '../adapters/tradesparq-client';
import type { LeadSourceCachePort } from '../adapters/postgres/lead-source-cache-repository';
import type { HitContext } from '../adapters/postgres/lead-source-pool-repository';

interface AuthPort { me(token: string): Promise<Result<Identity>> }
interface ClockPort { now(): number }
interface LogPort { write(level: 'INFO' | 'WARN' | 'ERROR', context: string, message: string): void }

interface PoolPort {
  rememberHits(items: TradesparqCompanyHit[], context: HitContext): Promise<Result<void>>;
  rememberInfo(info: TradesparqCompanyInfo): Promise<Result<void>>;
  rememberRecords(comId: string, records: TradesparqTradeRecord[]): Promise<Result<void>>;
  status(comIds: string[]): Promise<Result<TradesparqCompanyStatus[]>>;
}

export interface LeadSourceService {
  search(token: string, input: unknown): Promise<Result<TradesparqAnswer>>;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MEMORY_ENTRY_LIMIT = LEAD_SOURCE_LIMITS.cacheEntries;

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function cacheKey(query: TradesparqQuery): string {
  if (query.kind === 'companyInfo') return `company:${query.comId}`;
  if (query.kind === 'dictionaries') return 'dictionaries:v1';
  return `${query.kind}:${hash(query)}`;
}

function ttlSeconds(query: TradesparqQuery): number {
  if (query.kind === 'companyInfo' || query.kind === 'companyBatch') return LEAD_SOURCE_LIMITS.companyTtlSeconds;
  if (query.kind === 'companyRecords') return LEAD_SOURCE_LIMITS.recordTtlSeconds;
  if (query.kind === 'dictionaries') return LEAD_SOURCE_LIMITS.dictionaryTtlSeconds;
  return LEAD_SOURCE_LIMITS.cacheTtlSeconds;
}

export function createLeadSourceService(deps: {
  auth: AuthPort; tradesparq: TradesparqClient; clock: ClockPort; log: LogPort;
  cache?: LeadSourceCachePort;
  pool?: PoolPort;
  perUserPerMinute?: number;
}): LeadSourceService {
  const perUser = deps.perUserPerMinute ?? LEAD_SOURCE_LIMITS.perUserPerMinute;
  const usage = new Map<string, number[]>();
  const memory = new Map<string, { expiresAt: number; value: TradesparqAnswer }>();

  const allowed = (userId: string): boolean => {
    const now = deps.clock.now();
    const recent = (usage.get(userId) ?? []).filter(at => now - at < 60_000);
    if (recent.length >= perUser) { usage.set(userId, recent); return false; }
    recent.push(now); usage.set(userId, recent); return true;
  };

  const remember = (key: string, value: TradesparqAnswer, ttl: number): void => {
    memory.set(key, { expiresAt: deps.clock.now() + ttl * 1000, value });
    while (memory.size > MEMORY_ENTRY_LIMIT) memory.delete(memory.keys().next().value as string);
  };

  async function read(key: string): Promise<TradesparqAnswer | null> {
    const hit = memory.get(key);
    if (hit && hit.expiresAt > deps.clock.now()) return { ...hit.value, cached: true } as TradesparqAnswer;
    if (!deps.cache) return null;
    const stored = await deps.cache.get(key);
    if (!stored.ok) {
      deps.log.write('WARN', 'lead-source.cache', `缓存读取失败 key=${key.slice(0, 16)} code=${stored.error.code}`);
      return null;
    }
    if (!stored.data) return null;
    const value = stored.data.payload as TradesparqAnswer;
    remember(key, value, Math.max(1, Math.floor((Date.parse(stored.data.expiresAt) - deps.clock.now()) / 1000)));
    return { ...value, cached: true } as TradesparqAnswer;
  }

  async function write(key: string, query: TradesparqQuery, value: TradesparqAnswer, ttl: number): Promise<void> {
    remember(key, value, ttl);
    if (!deps.cache) return;
    const stored = await deps.cache.set(key, query.kind, query, value, new Date(deps.clock.now() + ttl * 1000));
    if (!stored.ok) deps.log.write('WARN', 'lead-source.cache', `缓存写入失败 key=${key.slice(0, 16)} code=${stored.error.code}`);
  }

  function segmentFor(query: Extract<TradesparqQuery, { kind: 'buyerStats' }>): string {
    if (query.role === 'buyer' && query.logistics === 'only-log') return 'overseas-agent';
    return query.role;
  }

  async function rememberAnswer(answer: TradesparqAnswer, query: TradesparqQuery): Promise<void> {
    if (!deps.pool) return;
    let stored: Result<void> | null = null;
    if (answer.kind === 'buyerStats' && query.kind === 'buyerStats') {
      stored = await deps.pool.rememberHits(answer.items, { role: query.role, segment: segmentFor(query), country: query.destCountry, queryKey: cacheKey(query) });
    } else if (answer.kind === 'companyInfo') {
      stored = await deps.pool.rememberInfo(answer.company);
    } else if (answer.kind === 'companyRecords' && query.kind === 'companyRecords') {
      stored = await deps.pool.rememberRecords(query.comId, answer.items);
    }
    if (stored && !stored.ok) deps.log.write('WARN', 'lead-source.pool', `公海写入失败 kind=${answer.kind} code=${stored.error.code}`);
  }

  async function fetchOne(query: Exclude<TradesparqQuery, { kind: 'companyBatch' }>): Promise<Result<TradesparqAnswer>> {
    const now = deps.clock.now();
    const fetchedAt = new Date(now).toISOString();
    if (query.kind === 'buyerStats') {
      const result = await deps.tradesparq.buyerStats(query);
      return result.ok ? success({ kind: 'buyerStats', hits: result.data.hits, items: result.data.items, page: query.page, pageSize: query.pageSize, cached: false, fetchedAt }) : result;
    }
    if (query.kind === 'companyInfo') {
      const result = await deps.tradesparq.companyInfo(query.comId);
      return result.ok ? success({ kind: 'companyInfo', company: result.data, cached: false, fetchedAt }) : result;
    }
    if (query.kind === 'companyRecords') {
      const result = await deps.tradesparq.companyRecords(query);
      return result.ok ? success({ kind: 'companyRecords', hits: result.data.hits, items: result.data.items, page: query.page, pageSize: query.pageSize, cached: false, fetchedAt }) : result;
    }
    const result = await deps.tradesparq.dictionaries();
    return result.ok ? success({ kind: 'dictionaries', dictionaries: result.data, cached: false, fetchedAt }) : result;
  }

  async function companyBatch(query: Extract<TradesparqQuery, { kind: 'companyBatch' }>, userId: string): Promise<Result<TradesparqAnswer>> {
    const found = new Map<string, Extract<TradesparqAnswer, { kind: 'companyInfo' }>['company']>();
    const missing: string[] = [];
    for (const comId of query.comIds) {
      const cached = await read(`company:${comId}`);
      if (cached?.kind === 'companyInfo') found.set(comId, cached.company);
      else missing.push(comId);
    }
    if (missing.length && !allowed(userId)) return failure('RATE_LIMITED', '查询过于频繁，请稍后再试');
    for (const comId of missing) {
      if (!deps.tradesparq.configured) return failure('UNAVAILABLE', '外贸公社查询服务未配置');
      const result = await deps.tradesparq.companyInfo(comId);
      if (!result.ok) {
        deps.log.write('WARN', 'lead-source.tradesparq', `批量补联系人失败 com=${comId.slice(0, 8)} code=${result.error.code}`);
        continue;
      }
      const answer: TradesparqAnswer = { kind: 'companyInfo', company: result.data, cached: false, fetchedAt: new Date(deps.clock.now()).toISOString() };
      await write(`company:${comId}`, { kind: 'companyInfo', comId }, answer, LEAD_SOURCE_LIMITS.companyTtlSeconds);
      found.set(comId, result.data);
    }
    const companies = query.comIds.map(comId => found.get(comId)).filter((value): value is NonNullable<typeof value> => Boolean(value));
    let statuses: TradesparqCompanyStatus[] = [];
    if (deps.pool) {
      for (const company of companies) {
        const stored = await deps.pool.rememberInfo(company);
        if (!stored.ok) deps.log.write('WARN', 'lead-source.pool', `批量联系方式入公海失败 com=${company.comId.slice(0, 8)} code=${stored.error.code}`);
      }
      const poolStatus = await deps.pool.status(query.comIds);
      if (poolStatus.ok) statuses = poolStatus.data;
      else deps.log.write('WARN', 'lead-source.pool', `批量状态读取失败 code=${poolStatus.error.code}`);
    }
    return success({
      kind: 'companyBatch', companies,
      statuses,
      failed: query.comIds.filter(comId => !found.has(comId)),
      cached: missing.length === 0, fetchedAt: new Date(deps.clock.now()).toISOString(),
    });
  }

  return {
    async search(token, input) {
      if (!TOKEN.test(token)) return failure('UNAUTHORIZED', '会话无效');
      const identity = await deps.auth.me(token);
      if (!identity.ok) return identity;
      const parsed = parseTradesparqQuery(input);
      if (!parsed.ok) return parsed;
      const query = parsed.data;
      if (query.kind === 'companyBatch') {
        const result = await companyBatch(query, identity.data.userId);
        deps.log.write(result.ok ? 'INFO' : 'WARN', 'lead-source.tradesparq', `批量企业 kind=companyBatch user=${identity.data.userId} count=${query.comIds.length} ok=${result.ok}`);
        return result;
      }

      const key = cacheKey(query);
      const hit = await read(key);
      if (hit) {
        await rememberAnswer(hit, query);
        deps.log.write('INFO', 'lead-source.tradesparq', `查询 kind=${query.kind} user=${identity.data.userId} cache=hit`);
        return success(hit);
      }
      if (!deps.tradesparq.configured) return failure('UNAVAILABLE', '外贸公社查询服务未配置');
      if (!allowed(identity.data.userId)) return failure('RATE_LIMITED', '查询过于频繁，请稍后再试');

      const started = deps.clock.now();
      const answer = await fetchOne(query);
      const span = deps.clock.now() - started;
      if (answer.ok) {
        await write(key, query, answer.data, ttlSeconds(query));
        await rememberAnswer(answer.data, query);
        deps.log.write('INFO', 'lead-source.tradesparq', `查询 kind=${query.kind} user=${identity.data.userId} ms=${span} cache=miss`);
      } else {
        deps.log.write('WARN', 'lead-source.tradesparq', `查询失败 kind=${query.kind} user=${identity.data.userId} ms=${span} code=${answer.error.code}`);
      }
      return answer;
    },
  };
}
