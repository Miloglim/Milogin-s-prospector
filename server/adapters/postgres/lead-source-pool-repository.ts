import type { Pool } from 'pg';
import { failure, success, type LogSink, type Result } from '../../core/crm';
import type { TradesparqCompanyHit, TradesparqCompanyInfo, TradesparqCompanyStatus, TradesparqTradeRecord } from '../../core/lead-source';
import { directoryComId, directoryContentHash, type LeadDirectoryRow } from '../../core/lead-directory';
import { detectCountryMismatch } from '../../core/lead-country';
import { laneForCountry, lanePriority, lanePriorityCase, type LeadSourcePoolFilter, type LeadSourcePoolPage, type LeadSourcePoolRow, type LeadSourcePoolStats } from '../../core/lead-source-pool';

export interface HitContext {
  role: 'buyer' | 'supplier';
  segment: string;
  country?: string;
  queryKey: string;
}

interface Row {
  com_id: string; company_name: string; country: string | null; role: 'buyer' | 'supplier'; segment: string;
  emails: string[] | null; phones: string[] | null; address: string | null; shipments: number | null;
  website: string | null; persons: Array<{ name: string; title: string }> | null; source: string | null;
  lane: string | null;
  review_flag: string | null;
  last_trade_date: Date | string | null; seen_count: number | string; first_seen_at: Date | string; last_seen_at: Date | string;
  duplicate_count: number | string; in_crm: boolean; in_candidates: boolean;
  reply_count: number | string; bounce_count: number | string; in_deal: boolean;
}

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : String(value);
const day = (value: Date | string | null): string | undefined => value ? iso(value).slice(0, 10) : undefined;

export function leadNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim().replace(/\s+/g, ' ');
}

const sqlNameKey = (column: string): string =>
  `btrim(regexp_replace(regexp_replace(lower(btrim(normalize(${column}, NFKC))), '[^a-z0-9一-龥]+', ' ', 'g'), '\\s+', ' ', 'g'))`;

const countryKey = (country?: string): string => (country ?? '').trim().toLowerCase();

const BASE_SQL = `
  SELECT p.*,
    coalesce(mf.replies, 0)::int AS reply_count,
    coalesce(mf.bounces, 0)::int AS bounce_count,
    EXISTS (
      SELECT 1 FROM contacts ct
      JOIN crm_customers cu ON cu.company_id = ct.company_id
      WHERE lower(btrim(ct.email)) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
        AND ct.crm_deleted_at IS NULL
        AND cu.relationship_stage IN ('quoting', 'trial', 'cooperating', 'closed_won')
    ) AS in_deal,
    (SELECT count(*)::int FROM crm_lead_source_pool d
      WHERE d.name_key = p.name_key AND d.country_key = p.country_key AND d.com_id <> p.com_id) AS duplicate_count,
    (
      EXISTS (
        SELECT 1 FROM crm_customers cu
        JOIN companies co ON co.id = cu.company_id
        WHERE co.crm_deleted_at IS NULL AND ${sqlNameKey('co.name')} = p.name_key
      )
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p.emails) e
        JOIN contacts c ON lower(btrim(c.email)) = lower(e.value) AND c.crm_deleted_at IS NULL
      )
    ) AS in_crm,
    (
      EXISTS (SELECT 1 FROM crm_lead_candidates lc WHERE lc.com_id = p.com_id)
      OR EXISTS (SELECT 1 FROM crm_lead_candidates lc WHERE ${sqlNameKey('lc.company_name')} = p.name_key)
      OR EXISTS (
        SELECT 1 FROM crm_lead_candidates lc
        WHERE EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(lc.emails) le
          WHERE lower(le.value) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
        )
      )
    ) AS in_candidates
  FROM crm_lead_source_pool p
  LEFT JOIN LATERAL (
    SELECT
      count(*) FILTER (WHERE m.kind = 'replied') AS replies,
      count(*) FILTER (WHERE m.kind = 'bounced') AS bounces
    FROM crm_contact_mail_events m
    WHERE lower(btrim(m.from_email)) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
  ) mf ON true
`;

const HEAT_REPLY = 3;
const HEAT_DEAL = 10;
const HEAT_BOUNCE = 2;

const map = (row: Row): LeadSourcePoolRow => ({
  comId: row.com_id, companyName: row.company_name, country: row.country ?? undefined,
  role: row.role, segment: row.segment || undefined,
  emails: row.emails ?? [], phones: row.phones ?? [], address: row.address ?? undefined,
  website: row.website ?? undefined, persons: row.persons ?? [],
  source: row.source === 'custom-csv' ? 'external' : (row.source ?? 'tradesparq'),
  lane: row.lane ?? undefined,
  reviewFlag: row.review_flag ?? undefined,
  shipments: row.shipments ?? undefined, lastTradeDate: day(row.last_trade_date),
  seenCount: Number(row.seen_count), firstSeenAt: iso(row.first_seen_at), lastSeenAt: iso(row.last_seen_at),
  duplicateCount: Number(row.duplicate_count), inCrm: row.in_crm, inCandidates: row.in_candidates,
  replyCount: Number(row.reply_count ?? 0), bounceCount: Number(row.bounce_count ?? 0), inDeal: row.in_deal,
  heat: Number(row.reply_count ?? 0) * HEAT_REPLY + (row.in_deal ? HEAT_DEAL : 0) - Number(row.bounce_count ?? 0) * HEAT_BOUNCE,
  priority: lanePriority(row.lane ?? undefined),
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
          website text,
          persons jsonb NOT NULL DEFAULT '[]'::jsonb,
          content_hash text,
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
      await this.pool.query(`ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS website text`);
      await this.pool.query(`ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS persons jsonb NOT NULL DEFAULT '[]'::jsonb`);
      await this.pool.query(`ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS content_hash text`);
      await this.pool.query(`ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS lane text`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_pool_lane ON crm_lead_source_pool(lane, country_key)`);
      await this.pool.query(`ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS review_flag text`);
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS crm_lead_directory_pages (
          source text NOT NULL,
          page_key text NOT NULL,
          content_hash text NOT NULL DEFAULT '',
          rows integer NOT NULL DEFAULT 0,
          fetched_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (source, page_key)
        )`);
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

  /** Bulk upsert of directory members (FIATA etc). Ids are md5 of source|country|name so re-imports update instead of duplicating; unchanged rows are skipped by content hash. */
  async importDirectory(items: LeadDirectoryRow[], queryKey: string): Promise<Result<{ written: number; inserted: number; updated: number; unchanged: number }>> {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    try {
      // Same name in one country can be several branches (e.g. three TNN LOGISTICS offices);
      // keep the first as the base id and give the rest stable branch suffixes sorted by address.
      const groups = new Map<string, LeadDirectoryRow[]>();
      for (const item of items) {
        const base = directoryComId(item.source, item.country, item.name);
        const group = groups.get(base);
        if (group) group.push(item); else groups.set(base, [item]);
      }
      const keyed: Array<{ item: LeadDirectoryRow; comId: string }> = [];
      for (const [base, group] of groups) {
        if (group.length === 1) { keyed.push({ item: group[0]!, comId: base }); continue; }
        group.sort((a, b) => (a.address ?? '').localeCompare(b.address ?? ''));
        group.forEach((item, index) => keyed.push({ item, comId: index === 0 ? base : directoryComId(item.source, item.country, item.name, index) }));
      }
      for (const { item, comId } of keyed) {
        const result = await this.pool.query<{ inserted: boolean }>(
          `INSERT INTO crm_lead_source_pool
             (com_id, company_name, name_key, country, country_key, role, segment, emails, phones, address, website, persons, content_hash, source, lane, review_flag, first_query_key, last_query_key)
           VALUES ($1,$2,$3,$4,$5,'buyer','company',$6::jsonb,$7::jsonb,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$15)
           ON CONFLICT (com_id) DO UPDATE SET
             company_name = EXCLUDED.company_name,
             name_key = EXCLUDED.name_key,
             country = COALESCE(EXCLUDED.country, crm_lead_source_pool.country),
             country_key = CASE WHEN crm_lead_source_pool.country_key = '' THEN EXCLUDED.country_key ELSE crm_lead_source_pool.country_key END,
             emails = CASE WHEN jsonb_array_length(EXCLUDED.emails) > 0 THEN EXCLUDED.emails ELSE crm_lead_source_pool.emails END,
             phones = CASE WHEN jsonb_array_length(EXCLUDED.phones) > 0 THEN EXCLUDED.phones ELSE crm_lead_source_pool.phones END,
             address = COALESCE(EXCLUDED.address, crm_lead_source_pool.address),
             website = COALESCE(EXCLUDED.website, crm_lead_source_pool.website),
             persons = CASE WHEN jsonb_array_length(EXCLUDED.persons) > 0 THEN EXCLUDED.persons ELSE crm_lead_source_pool.persons END,
             content_hash = EXCLUDED.content_hash,
             lane = COALESCE(EXCLUDED.lane, crm_lead_source_pool.lane),
             review_flag = COALESCE(NULLIF(EXCLUDED.review_flag, ''), crm_lead_source_pool.review_flag),
             last_query_key = EXCLUDED.last_query_key,
             last_seen_at = now()
           WHERE crm_lead_source_pool.content_hash IS DISTINCT FROM EXCLUDED.content_hash
              OR coalesce(crm_lead_source_pool.review_flag, '') IS DISTINCT FROM coalesce(nullif(EXCLUDED.review_flag, ''), crm_lead_source_pool.review_flag, '')
           RETURNING (xmax = 0) AS inserted`,
          [comId, item.name, leadNameKey(item.name), item.country, countryKey(item.country),
            JSON.stringify(item.emails), JSON.stringify(item.phones), item.address ?? null,
            item.website ?? null, JSON.stringify(item.persons), directoryContentHash(item), item.source,
            (item.lane || laneForCountry(item.country)) || null,
            detectCountryMismatch(item.country, item.address), queryKey],
        );
        if (!result.rowCount) { unchanged += 1; continue; }
        if (result.rows[0]?.inserted) inserted += 1; else updated += 1;
      }
      return success({ written: inserted + updated, inserted, updated, unchanged });
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.directory', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '名录写入公海失败');
    }
  }

  async pageStates(source: string): Promise<Result<Map<string, { hash: string; rows: number }>>> {
    try {
      const result = await this.pool.query<{ page_key: string; content_hash: string; rows: number }>(
        `SELECT page_key, content_hash, rows FROM crm_lead_directory_pages WHERE source = $1`, [source]);
      return success(new Map(result.rows.map(row => [row.page_key, { hash: row.content_hash, rows: row.rows }])));
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.pages', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '名录页面状态读取失败');
    }
  }

  async savePageStates(source: string, pages: Array<{ pageKey: string; hash?: string; rows: number }>): Promise<Result<void>> {
    try {
      for (const page of pages) {
        if (!page.hash) continue;
        await this.pool.query(
          `INSERT INTO crm_lead_directory_pages (source, page_key, content_hash, rows, fetched_at)
           VALUES ($1,$2,$3,$4,now())
           ON CONFLICT (source, page_key) DO UPDATE SET content_hash = EXCLUDED.content_hash, rows = EXCLUDED.rows, fetched_at = now()`,
          [source, page.pageKey, page.hash, page.rows],
        );
      }
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-pool.savePages', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '名录页面状态写入失败');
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
      if (filter.source) {
        params.push(filter.source);
        clauses.push(`(CASE WHEN source IN ('external','custom-csv') THEN 'external' ELSE coalesce(source,'tradesparq') END) = $${params.length}`);
      }
      if (filter.lane) {
        params.push(filter.lane);
        clauses.push(`lane = $${params.length}`);
      }
      if (filter.review) {
        params.push(filter.review);
        clauses.push(`review_flag = $${params.length}`);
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
        // Primary lanes first, then reachable leads, then proven interest (heat), then recency.
        `SELECT * FROM (${BASE_SQL}) b ${where}
           ORDER BY ${lanePriorityCase('b.lane')},
                    (jsonb_array_length(b.emails) > 0) DESC,
                    b.reply_count DESC,
                    b.last_seen_at DESC, b.company_name ASC
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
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
