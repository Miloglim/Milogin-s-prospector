import type { Pool } from 'pg';
import { failure, success, type LogSink, type Result } from '../../core/crm';
import type { TradesparqCompanyHit, TradesparqCompanyInfo, TradesparqCompanyStatus, TradesparqTradeRecord } from '../../core/lead-source';
import type { LeadSourcePoolFilter, LeadSourcePoolPage, LeadSourcePoolRow, LeadSourcePoolStats } from '../../core/lead-source-pool';

export interface HitContext {
  role: 'buyer' | 'supplier';
  segment: string;
  country?: string;
  queryKey: string;
}

interface Row {
  com_id: string; company_name: string; country: string | null; role: 'buyer' | 'supplier'; segment: string;
  emails: string[] | null; phones: string[] | null; address: string | null; shipments: number | null;
  last_trade_date: Date | string | null; seen_count: number | string; first_seen_at: Date | string; last_seen_at: Date | string;
  duplicate_count: number | string; in_crm: boolean; in_candidates: boolean;
}

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : String(value);
const day = (value: Date | string | null): string | undefined => value ? iso(value).slice(0, 10) : undefined;

export function leadNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim().replace(/\s+/g, ' ');
}

const countryKey = (country?: string): string => (country ?? '').trim().toLowerCase();

const BASE_SQL = `
  SELECT p.*,
    (SELECT count(*)::int FROM crm_lead_source_pool d
      WHERE d.name_key = p.name_key AND d.country_key = p.country_key AND d.com_id <> p.com_id) AS duplicate_count,
    (
      EXISTS (
        SELECT 1 FROM crm_customers cu
        JOIN companies co ON co.id = cu.company_id
        WHERE co.crm_deleted_at IS NULL AND lower(btrim(co.name)) = p.name_key
      )
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p.emails) e
        JOIN contacts c ON lower(btrim(c.email)) = lower(e.value)
      )
    ) AS in_crm,
    (
      EXISTS (SELECT 1 FROM crm_lead_candidates lc WHERE lc.com_id = p.com_id)
      OR EXISTS (SELECT 1 FROM crm_lead_candidates lc WHERE lower(btrim(lc.company_name)) = p.name_key)
      OR EXISTS (
        SELECT 1 FROM crm_lead_candidates lc
        WHERE EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(lc.emails) le
          WHERE lower(le.value) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
        )
      )
    ) AS in_candidates
  FROM crm_lead_source_pool p
`;

const map = (row: Row): LeadSourcePoolRow => ({
  comId: row.com_id, companyName: row.company_name, country: row.country ?? undefined,
  role: row.role, segment: row.segment || undefined,
  emails: row.emails ?? [], phones: row.phones ?? [], address: row.address ?? undefined,
  shipments: row.shipments ?? undefined, lastTradeDate: day(row.last_trade_date),
  seenCount: Number(row.seen_count), firstSeenAt: iso(row.first_seen_at), lastSeenAt: iso(row.last_seen_at),
  duplicateCount: Number(row.duplicate_count), inCrm: row.in_crm, inCandidates: row.in_candidates,
});

export class PostgresLeadSourcePoolRepository {
  constructor(private readonly pool: Pool, private readonly log: LogSink) {}

  async migrate(): Promise<Result<void>> {
    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS crm_lead_source_pool (
          com_id text PRIMARY KEY,
          company_name text NOT NULL,
          name_key text NOT NULL DEFAULT '',
          country text,
          country_key text NOT NULL DEFAULT '',
          role text NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer','supplier')),
          segment text NOT NULL DEFAULT '',
          emails jsonb NOT NULL DEFAULT '[]'::jsonb,
          phones jsonb NOT NULL DEFAULT '[]'::jsonb,
          address text,
          shipments integer,
          last_trade_date date,
          source text NOT NULL DEFAULT 'tradesparq',
          first_query_key text,
          last_query_key text,
          seen_count integer NOT NULL DEFAULT 1,
          first_seen_at timestamptz NOT NULL DEFAULT now(),
          last_seen_at timestamptz NOT NULL DEFAULT now(),
          info_fetched_at timestamptz
        )`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_pool_name ON crm_lead_source_pool(name_key, country_key)`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_pool_country ON crm_lead_source_pool(country_key, segment)`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_pool_seen ON crm_lead_source_pool(last_seen_at DESC)`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_pool_emails ON crm_lead_source_pool USING gin(emails)`);
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.migrate', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海线索库迁移失败');
    }
  }

  async rememberHits(items: TradesparqCompanyHit[], context: HitContext): Promise<Result<void>> {
    try {
      for (const item of items) {
        await this.pool.query(
          `INSERT INTO crm_lead_source_pool
             (com_id, company_name, name_key, country, country_key, role, segment, shipments, source, first_query_key, last_query_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'tradesparq',$9,$9)
           ON CONFLICT (com_id) DO UPDATE SET
             company_name = EXCLUDED.company_name,
             name_key = EXCLUDED.name_key,
             country = COALESCE(crm_lead_source_pool.country, EXCLUDED.country),
             country_key = CASE WHEN crm_lead_source_pool.country_key = '' THEN EXCLUDED.country_key ELSE crm_lead_source_pool.country_key END,
             role = EXCLUDED.role,
             segment = CASE WHEN EXCLUDED.segment <> '' THEN EXCLUDED.segment ELSE crm_lead_source_pool.segment END,
             shipments = GREATEST(COALESCE(crm_lead_source_pool.shipments, 0), EXCLUDED.shipments),
             last_query_key = EXCLUDED.last_query_key,
             seen_count = crm_lead_source_pool.seen_count + 1,
             last_seen_at = now()`,
          [item.comId, item.name, leadNameKey(item.name), context.country ?? null, countryKey(context.country), context.role, context.segment, item.count, context.queryKey],
        );
      }
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.hits', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海线索写入失败');
    }
  }

  async rememberInfo(info: TradesparqCompanyInfo): Promise<Result<void>> {
    try {
      await this.pool.query(
        `INSERT INTO crm_lead_source_pool
           (com_id, company_name, name_key, country, country_key, role, segment, emails, phones, address, source, info_fetched_at)
         VALUES ($1,$2,$3,$4,$5,'buyer','',$6::jsonb,$7::jsonb,$8,'tradesparq',now())
         ON CONFLICT (com_id) DO UPDATE SET
           company_name = EXCLUDED.company_name,
           name_key = EXCLUDED.name_key,
           country = COALESCE(crm_lead_source_pool.country, EXCLUDED.country),
           country_key = CASE WHEN crm_lead_source_pool.country_key = '' THEN EXCLUDED.country_key ELSE crm_lead_source_pool.country_key END,
           emails = CASE WHEN jsonb_array_length(EXCLUDED.emails) > 0 THEN EXCLUDED.emails ELSE crm_lead_source_pool.emails END,
           phones = CASE WHEN jsonb_array_length(EXCLUDED.phones) > 0 THEN EXCLUDED.phones ELSE crm_lead_source_pool.phones END,
           address = COALESCE(EXCLUDED.address, crm_lead_source_pool.address),
           info_fetched_at = now(),
           last_seen_at = now()`,
        [info.comId, info.name, leadNameKey(info.name), info.country || null, countryKey(info.country), JSON.stringify(info.emails), JSON.stringify(info.phones), info.address || null],
      );
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.info', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海联系方式写入失败');
    }
  }

  async rememberRecords(comId: string, records: TradesparqTradeRecord[]): Promise<Result<void>> {
    const latest = records.map(record => record.date.slice(0, 10)).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort().at(-1);
    if (!latest) return success(undefined);
    try {
      await this.pool.query(
        `UPDATE crm_lead_source_pool
         SET last_trade_date = GREATEST(COALESCE(last_trade_date, '0001-01-01'::date), $2::date), last_seen_at = now()
         WHERE com_id = $1`,
        [comId, latest],
      );
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.records', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海贸易日期写入失败');
    }
  }

  async status(comIds: string[]): Promise<Result<TradesparqCompanyStatus[]>> {
    if (!comIds.length) return success([]);
    try {
      const rows = await this.pool.query<Pick<Row, 'com_id' | 'duplicate_count' | 'in_crm' | 'in_candidates'>>(
        `SELECT com_id, duplicate_count, in_crm, in_candidates FROM (${BASE_SQL}) b WHERE b.com_id = ANY($1::text[])`,
        [comIds],
      );
      return success(rows.rows.map(row => ({
        comId: row.com_id, duplicateCount: Number(row.duplicate_count), inCrm: row.in_crm, inCandidates: row.in_candidates,
      })));
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.status', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海重复状态读取失败');
    }
  }

  async list(filter: LeadSourcePoolFilter): Promise<Result<LeadSourcePoolPage>> {
    try {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.search) {
        params.push(`%${filter.search}%`);
        clauses.push(`(company_name ILIKE $${params.length} OR emails::text ILIKE $${params.length} OR phones::text ILIKE $${params.length})`);
      }
      if (filter.country) {
        params.push(filter.country);
        clauses.push(`(upper(country_key) = $${params.length} OR upper(coalesce(country,'')) = $${params.length})`);
      }
      if (filter.segment) {
        params.push(filter.segment);
        clauses.push(`segment = $${params.length}`);
      }
      if (filter.hasEmail) clauses.push(`jsonb_array_length(emails) > 0`);
      if (filter.status === 'duplicates') clauses.push(`duplicate_count > 0`);
      if (filter.status === 'in-crm') clauses.push(`in_crm`);
      if (filter.status === 'in-candidates') clauses.push(`in_candidates`);
      if (filter.status === 'unique') clauses.push(`duplicate_count = 0`);
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

      const total = await this.pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM (${BASE_SQL}) b ${where}`, params);
      const stats = await this.pool.query<{ total: number; with_email: number; duplicates: number; in_crm: number; in_candidates: number }>(
        `SELECT count(*)::int AS total,
                (count(*) FILTER (WHERE jsonb_array_length(emails) > 0))::int AS with_email,
                (count(*) FILTER (WHERE duplicate_count > 0))::int AS duplicates,
                (count(*) FILTER (WHERE in_crm))::int AS in_crm,
                (count(*) FILTER (WHERE in_candidates))::int AS in_candidates
         FROM (${BASE_SQL}) b`,
      );
      params.push(filter.limit, filter.offset);
      const rows = await this.pool.query<Row>(
        `SELECT * FROM (${BASE_SQL}) b ${where} ORDER BY last_seen_at DESC, company_name ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const s = stats.rows[0];
      const stat: LeadSourcePoolStats = { total: Number(s?.total ?? 0), withEmail: Number(s?.with_email ?? 0), duplicates: Number(s?.duplicates ?? 0), inCrm: Number(s?.in_crm ?? 0), inCandidates: Number(s?.in_candidates ?? 0) };
      return success({ items: rows.rows.map(map), total: Number(total.rows[0]?.count ?? 0), stats: stat });
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.list', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '公海线索库读取失败');
    }
  }
}
