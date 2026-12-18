import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import type { KbCredentials } from '../../core/ai-kb';
import { decryptAiSecret, encryptAiSecret } from '../ai-secret';

export const AI_KB_SCHEMA_VERSION = '086-ai-kb-credentials';
const SQL = `
CREATE TABLE IF NOT EXISTS public.ai_kb_credentials (
  user_id uuid PRIMARY KEY REFERENCES public.identity_users(user_id),
  refresh_ciphertext text,
  token_ciphertext text,
  expires_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
`;

export class PostgresAiKbRepository {
  constructor(private pool: Pool, private log: { write(level: string, context: string, message: string): void }) {}

  async migrate() {
    const client = await this.pool.connect();
    try {
      const checksum = createHash('sha256').update(SQL).digest('hex');
      const old = await client.query('SELECT checksum FROM crm_schema_migrations WHERE version=$1', [AI_KB_SCHEMA_VERSION]);
      if (old.rows.length && old.rows[0].checksum !== checksum) return { ok: false as const, error: 'KB 凭证迁移校验不一致' };
      if (!old.rows.length) {
        await client.query('BEGIN');
        try {
          await client.query(SQL);
          await client.query('INSERT INTO crm_schema_migrations(version,checksum) VALUES($1,$2)', [AI_KB_SCHEMA_VERSION, checksum]);
          await client.query('COMMIT');
          this.log.write('INFO', 'ai.kb.migrate', `迁移完成 version=${AI_KB_SCHEMA_VERSION}`);
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      return { ok: true as const };
    } finally {
      client.release();
    }
  }

  async get(userId: string): Promise<KbCredentials> {
    const result = await this.pool.query(
      'SELECT refresh_ciphertext,token_ciphertext,expires_at,last_error FROM public.ai_kb_credentials WHERE user_id=$1',
      [userId],
    );
    const row = result.rows[0];
    if (!row) return { refreshToken: null, token: null, expiresAt: null, lastError: null };
    return {
      refreshToken: decryptAiSecret(row.refresh_ciphertext),
      token: decryptAiSecret(row.token_ciphertext),
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      lastError: row.last_error ?? null,
    };
  }

  async save(userId: string, patch: Partial<KbCredentials>): Promise<KbCredentials> {
    const current = await this.get(userId);
    const next: KbCredentials = {
      refreshToken: patch.refreshToken === undefined ? current.refreshToken : patch.refreshToken,
      token: patch.token === undefined ? current.token : patch.token,
      expiresAt: patch.expiresAt === undefined ? current.expiresAt : patch.expiresAt,
      lastError: patch.lastError === undefined ? current.lastError : patch.lastError,
    };
    await this.pool.query(
      `INSERT INTO public.ai_kb_credentials(user_id,refresh_ciphertext,token_ciphertext,expires_at,last_error,updated_at)
       VALUES($1,$2,$3,$4,$5,clock_timestamp())
       ON CONFLICT(user_id) DO UPDATE SET refresh_ciphertext=EXCLUDED.refresh_ciphertext,
         token_ciphertext=EXCLUDED.token_ciphertext,expires_at=EXCLUDED.expires_at,
         last_error=EXCLUDED.last_error,updated_at=clock_timestamp()`,
      [userId,
       next.refreshToken ? encryptAiSecret(next.refreshToken) : null,
       next.token ? encryptAiSecret(next.token) : null,
       next.expiresAt,
       next.lastError],
    );
    return next;
  }
}
