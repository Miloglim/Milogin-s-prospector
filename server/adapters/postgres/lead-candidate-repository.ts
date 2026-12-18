import type { Pool } from 'pg';
import { failure, success, type LogSink, type Result } from '../../core/crm';
import type { LeadCandidate, LeadCandidateInput, LeadCandidatePage, LeadCandidateSegment, LeadCandidateStatus } from '../../core/lead-candidate';

interface Row {
  id: string; com_id: string; company_name: string; country: string | null; role: 'buyer' | 'supplier'; segment: string | null;
  emails: string[]; phones: string[]; address: string | null; trade_summary: Record<string, unknown> | null;
  status: LeadCandidateStatus; created_at: Date | string; updated_at: Date | string;
  owner_user_id: string;
}

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : String(value);
const map = (row: Row, ownerId?: string): LeadCandidate => ({
  id: row.id, comId: row.com_id, companyName: row.company_name, country: row.country ?? undefined,
  role: row.role, segment: (row.segment || (row.role === 'buyer' ? 'buyer' : 'supplier')) as LeadCandidateSegment,
  emails: row.emails ?? [], phones: row.phones ?? [], address: row.address ?? undefined,
  tradeSummary: row.trade_summary ?? undefined, status: row.status, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  mine: ownerId === undefined ? undefined : row.owner_user_id === ownerId,
});

export class PostgresLeadCandidateRepository {
  constructor(private readonly pool: Pool, private readonly log: LogSink) {}

  async migrate(): Promise<Result<void>> {
    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS crm_lead_candidates (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          com_id text NOT NULL,
          country_key text NOT NULL DEFAULT '',
          company_name text NOT NULL,
          country text,
          role text NOT NULL CHECK (role IN ('buyer','supplier')),
          segment text NOT NULL DEFAULT '',
          emails jsonb NOT NULL DEFAULT '[]'::jsonb,
          phones jsonb NOT NULL DEFAULT '[]'::jsonb,
          address text,
          trade_summary jsonb,
          status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','converted','ignored')),
          owner_user_id uuid NOT NULL,
          created_by uuid NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
      await this.pool.query(`ALTER TABLE crm_lead_candidates ADD COLUMN IF NOT EXISTS segment text NOT NULL DEFAULT ''`);
      await this.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS crm_lead_candidates_com ON crm_lead_candidates(com_id, country_key)`);
      await this.pool.query(`CREATE INDEX IF NOT EXISTS crm_lead_candidates_owner ON crm_lead_candidates(owner_user_id, status, updated_at DESC)`);
      return success(undefined);
    } catch (error) {
      this.log.write('ERROR', 'lead-candidate.migrate', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '候选库迁移失败');
    }
  }

  async add(ownerId: string, input: LeadCandidateInput): Promise<Result<LeadCandidate>> {
    try {
      const countryKey = (input.country ?? '').trim().toLowerCase();
      const inserted = await this.pool.query<Row>(
        `INSERT INTO crm_lead_candidates (com_id, country_key, company_name, country, role, segment, emails, phones, address, trade_summary, owner_user_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10::jsonb,$11,$11)
         ON CONFLICT (com_id, country_key) DO UPDATE SET
           segment = EXCLUDED.segment,
           country = COALESCE(EXCLUDED.country, crm_lead_candidates.country),
           address = COALESCE(EXCLUDED.address, crm_lead_candidates.address),
           emails = CASE WHEN jsonb_array_length(EXCLUDED.emails) > 0 THEN EXCLUDED.emails ELSE crm_lead_candidates.emails END,
           phones = CASE WHEN jsonb_array_length(EXCLUDED.phones) > 0 THEN EXCLUDED.phones ELSE crm_lead_candidates.phones END,
           trade_summary = COALESCE(EXCLUDED.trade_summary, crm_lead_candidates.trade_summary),
           updated_at = now()
         WHERE crm_lead_candidates.owner_user_id = EXCLUDED.owner_user_id
         RETURNING *, (xmax = 0) AS inserted`,
        [input.comId, countryKey, input.companyName, input.country ?? null, input.role, input.segment ?? (input.role === 'buyer' ? 'buyer' : 'supplier'), JSON.stringify(input.emails), JSON.stringify(input.phones), input.address ?? null, input.tradeSummary ? JSON.stringify(input.tradeSummary) : null, ownerId],
      );
      if (inserted.rows[0]) return success(map(inserted.rows[0], ownerId));
      // Another account already holds this company. Return its existing row
      // without letting the caller mutate that owner's contact data.
      const existing = await this.pool.query<Row>(
        `SELECT * FROM crm_lead_candidates WHERE com_id = $1 AND country_key = $2`,
        [input.comId, countryKey],
      );
      return existing.rows[0]
        ? success(map(existing.rows[0], ownerId))
        : failure('DATABASE_ERROR', '候选保存失败');
    } catch (error) {
      this.log.write('ERROR', 'lead-candidate.add', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '候选保存失败');
    }
  }

  async list(ownerId: string, query: { status?: LeadCandidateStatus; search: string; limit: number; offset: number }): Promise<Result<LeadCandidatePage>> {
    try {
      const clauses = ['owner_user_id = $1'];
      const params: unknown[] = [ownerId];
      if (query.status) { params.push(query.status); clauses.push(`status = $${params.length}`); }
      if (query.search) { params.push(`%${query.search}%`); clauses.push(`company_name ILIKE $${params.length}`); }
      const where = clauses.join(' AND ');
      const total = await this.pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM crm_lead_candidates WHERE ${where}`, params);
      params.push(query.limit, query.offset);
      const rows = await this.pool.query<Row>(
        `SELECT * FROM crm_lead_candidates WHERE ${where} ORDER BY updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return success({ items: rows.rows.map(row => map(row, ownerId)), total: Number(total.rows[0]?.count ?? 0) });
    } catch (error) {
      this.log.write('ERROR', 'lead-candidate.list', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '候选列表读取失败');
    }
  }

  async setStatus(ownerId: string, id: string, status: LeadCandidateStatus): Promise<Result<LeadCandidate>> {
    try {
      const rows = await this.pool.query<Row>(
        `UPDATE crm_lead_candidates SET status = $3, updated_at = now() WHERE id = $1 AND owner_user_id = $2 RETURNING *`,
        [id, ownerId, status],
      );
      return rows.rows[0] ? success(map(rows.rows[0])) : failure('NOT_FOUND', '候选不存在');
    } catch (error) {
      this.log.write('ERROR', 'lead-candidate.status', error instanceof Error ? error.message : String(error));
      return failure('DATABASE_ERROR', '候选状态更新失败');
    }
  }
}
