import type { Pool } from 'pg';
import { failure, success, type LogSink, type Result } from '../../core/crm';

export interface LeadSourceCacheEntry {
  payload: unknown;
  fetchedAt: string;
  expiresAt: string;
}

export interface LeadSourceCachePort {
  get(key: string): Promise<Result<LeadSourceCacheEntry | null>>;
  set(key: string, kind: string, query: unknown, payload: unknown, expiresAt: Date): Promise<Result<void>>;
}

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : String(value);

export class PostgresLeadSourceCacheRepository implements LeadSourceCachePort {
  constructor(private readonly pool: Pool, private readonly log: LogSink) {}

  async migrate(): Promise<Result<void>> {
    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS crm_lead_source_cache (
          cache_key text PRIMARY KEY,
          kind text NOT NULL,
          query jsonb NOT NULL DEFAULT '{}'::jsonb,
          payload jsonb NOT NULL,
          fetched_at timestamptz NOT NULL DEFAULT now(),
          expires_at timestamptz NOT NULL
        )`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_source_cache_expiry ON crm_lead_source_cache(expires_at)`);
      await this.pool.query(`DELETE FROM crm_lead_source_cache WHERE expires_at < now()`);
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-cache.migrate', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '查询缓存迁移失败');
    }
  }

  async get(key: string): Promise<Result<LeadSourceCacheEntry | null>> {
    try {
      const rows = await this.pool.query<{ payload: unknown; fetched_at: Date | string; expires_at: Date | string }>(
        `SELECT payload, fetched_at, expires_at FROM crm_lead_source_cache WHERE cache_key = $1 AND expires_at > now()`,
        [key],
      );
      const row = rows.rows[0];
      return success(row ? { payload: row.payload, fetchedAt: iso(row.fetched_at), expiresAt: iso(row.expires_at) } : null);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-cache.get', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '查询缓存读取失败');
    }
  }

  async set(key: string, kind: string, query: unknown, payload: unknown, expiresAt: Date): Promise<Result<void>> {
    try {
      await this.pool.query(
        `INSERT INTO crm_lead_source_cache (cache_key, kind, query, payload, fetched_at, expires_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, now(), $5)
         ON CONFLICT (cache_key) DO UPDATE SET
           kind = EXCLUDED.kind,
           query = EXCLUDED.query,
           payload = EXCLUDED.payload,
           fetched_at = now(),
           expires_at = EXCLUDED.expires_at`,
        [key, kind, JSON.stringify(query ?? {}), JSON.stringify(payload), expiresAt],
      );
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-source-cache.set', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '查询缓存写入失败');
    }
  }
}
