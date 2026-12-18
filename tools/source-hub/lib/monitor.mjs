// Aggregated read-only metrics for the lead monitoring page.
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const require = createRequire(import.meta.url);

export async function monitorSnapshot(centerConfig) {
  const { Pool } = require(path.join(ROOT, 'node_modules', 'pg'));
  const pool = new Pool({ ...centerConfig, connectionTimeoutMillis: 5000 });
  try {
    const totals = (await pool.query(`
      SELECT count(*)::int AS total,
             (count(*) FILTER (WHERE jsonb_array_length(emails) > 0))::int AS with_email,
             (count(*) FILTER (WHERE jsonb_array_length(coalesce(persons, '[]'::jsonb)) > 0))::int AS with_person,
             (count(*) FILTER (WHERE coalesce(review_flag, '') <> ''))::int AS needs_review,
             (count(*) FILTER (WHERE coalesce(lane, '') <> ''))::int AS with_lane,
             (count(DISTINCT coalesce(nullif(upper(country), ''), upper(country_key))))::int AS countries,
             (count(*) FILTER (WHERE first_seen_at >= date_trunc('day', now())))::int AS today
      FROM crm_lead_source_pool`)).rows[0];

    const bySource = (await pool.query(`
      SELECT CASE WHEN source IN ('external', 'custom-csv') THEN 'external'
                  ELSE coalesce(source, 'tradesparq') END AS source,
             count(*)::int AS n
      FROM crm_lead_source_pool GROUP BY 1 ORDER BY n DESC`)).rows;

    const byLane = (await pool.query(`
      SELECT coalesce(nullif(lane, ''), '') AS lane, count(*)::int AS n
      FROM crm_lead_source_pool GROUP BY 1 ORDER BY n DESC`)).rows;

    const daily = (await pool.query(`
      SELECT to_char(first_seen_at, 'YYYY-MM-DD') AS day, count(*)::int AS n
      FROM crm_lead_source_pool
      WHERE first_seen_at >= now() - interval '13 days'
      GROUP BY 1 ORDER BY 1`)).rows;

    const topCountries = (await pool.query(`
      SELECT upper(coalesce(nullif(country, ''), country_key)) AS country, count(*)::int AS n
      FROM crm_lead_source_pool
      GROUP BY 1 HAVING upper(coalesce(nullif(country, ''), country_key)) <> ''
      ORDER BY n DESC LIMIT 12`)).rows;

    const candidates = (await pool.query(`
      SELECT count(*)::int AS total,
             (count(*) FILTER (WHERE status = 'new'))::int AS pending,
             (count(*) FILTER (WHERE status = 'converted'))::int AS converted
      FROM crm_lead_candidates`)).rows[0];

    return {
      generatedAt: new Date().toISOString(),
      totals, bySource, byLane, daily, topCountries, candidates,
      outputs: recentOutputs(),
    };
  } finally {
    await pool.end();
  }
}

/** Daily automation artifacts, so the page shows whether the pipeline actually ran. */
function recentOutputs(limit = 10) {
  const dirs = [
    path.join(ROOT, '.work', 'source-hub'),
    path.join(ROOT, '.work', 'lead-hunt'),
  ];
  const rows = [];
  for (const base of dirs) {
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      const dir = path.join(base, name);
      try {
        const files = readdirSync(dir);
        rows.push({
          day: name,
          pipeline: path.basename(base),
          files: files.length,
          xlsx: files.filter(file => file.endsWith('.xlsx')).length,
          bytes: files.reduce((sum, file) => sum + statSync(path.join(dir, file)).size, 0),
        });
      } catch { /* a half-written day directory is not worth failing the whole page */ }
    }
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day)).slice(0, limit);
}
