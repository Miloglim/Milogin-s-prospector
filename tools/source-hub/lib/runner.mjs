import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { laneForCountry } from './export-map.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const DIST = path.join(ROOT, 'dist-server');
const require = createRequire(import.meta.url);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PAGE_TIMEOUT_MS = 20000;
const IMPORT_BATCH = 500;

const COLUMN_ALIASES = {
  name: ['company', 'companyname', 'company_name', 'name', '公司', '公司名', '企业名称'],
  country: ['country', 'cc', '国家', '国别'],
  email: ['email', '邮箱', '公司邮箱'],
  phone: ['phone', 'tel', 'telephone', '电话'],
  website: ['website', 'site', 'url', '官网', '网站'],
  address: ['address', '地址'],
  person: ['person', 'contact', '负责人', '联系人'],
  title: ['title', 'position', 'role', '岗位', '职位'],
  lane: ['lane', '航线', 'trade_lane'],
};

const LANES = new Set(['sea', 'mir', 'eu', 'bsi', 'na', 'latam', 'af']);

const PROGRAMDATA_ROOT = process.env.ProgramData || 'C:\\ProgramData';
const PRODUCTION_CENTER_DIR = path.join(PROGRAMDATA_ROOT, 'MiloginCenter');
const TEST_CENTER_DIR = path.join(ROOT, '.work', 'pg-crm');

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
}

function originOf(value) {
  try { return new URL(String(value ?? '')).origin; } catch { return ''; }
}

/** Test config.json and production postgres.json, normalized to one pool shape. */
function databaseConfig(json, label, file, searchPath) {
  if (!json || typeof json !== 'object') return null;
  const user = typeof json.user === 'string' ? json.user : json.app;
  const password = typeof json.password === 'string' ? json.password : json.appPassword;
  const port = Number(json.port);
  if (typeof json.host !== 'string' || !json.host || !Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  if (typeof json.database !== 'string' || !json.database || typeof user !== 'string' || typeof password !== 'string' || !password) return null;
  return { label, file, host: json.host, port, database: json.database, user, password, ...(searchPath ? { options: `-c search_path=${searchPath}` } : {}) };
}

/** The center the desktop actually talks to, so the hub never writes into a different pool. */
function desktopCenterOrigin() {
  const configured = process.env.PROSPECTOR_CENTER_URL?.trim();
  const asset = readJson(path.join(ROOT, 'assets', 'center.json'));
  return originOf(configured || asset?.baseUrl);
}

function centerCandidates() {
  const list = [];
  const deployment = readJson(path.join(PRODUCTION_CENTER_DIR, 'deployment.json'));
  const production = databaseConfig(readJson(path.join(PRODUCTION_CENTER_DIR, 'postgres.json')), '生产中心', path.join(PRODUCTION_CENTER_DIR, 'postgres.json'), 'prospector,public');
  if (deployment && production) list.push({ origin: originOf(deployment.centerPublicOrigin), config: production });
  const online = readJson(path.join(TEST_CENTER_DIR, 'online.json'));
  const test = databaseConfig(readJson(path.join(TEST_CENTER_DIR, 'config.json')), '测试中心', path.join(TEST_CENTER_DIR, 'config.json'));
  if (online && test) list.push({ origin: originOf(`http://${online.host}:${online.port}`), config: test });
  return list;
}

export function resolveCenterDatabase() {
  if (process.env.SOURCE_HUB_PG) {
    const file = process.env.SOURCE_HUB_PG;
    const json = readJson(file);
    const explicit = databaseConfig(json, '指定中心', file, json?.app ? 'prospector,public' : '');
    if (!explicit) throw new Error(`中心数据库配置无效：${file}`);
    return explicit;
  }
  const origin = desktopCenterOrigin();
  const candidates = centerCandidates();
  const matched = candidates.find(item => item.origin === origin);
  if (matched) return matched.config;
  if (origin) throw new Error(`桌面端中心 ${origin} 在本机找不到对应的数据库配置；请用 SOURCE_HUB_PG 显式指定`);
  if (candidates.length) return candidates[candidates.length - 1].config;
  throw new Error('找不到中心数据库配置：安装版中心 postgres.json 与测试中心 config.json 都不存在');
}

export function centerConfig() {
  const { host, port, database, user, password, options } = resolveCenterDatabase();
  return { host, port, database, user, password, ...(options ? { options } : {}) };
}

function loadDist(relative) {
  const file = path.join(DIST, relative);
  if (!existsSync(file)) throw new Error('dist-server 未构建：先执行 npm run crm:pg:build');
  return require(file);
}

const log = { write: () => {} };

async function openRepository() {
  const { Pool } = require(path.join(ROOT, 'node_modules', 'pg'));
  const pool = new Pool({ ...centerConfig(), connectionTimeoutMillis: 5000 });
  await pool.query('select 1');
  const { PostgresLeadSourcePoolRepository } = loadDist('adapters/postgres/lead-source-pool-repository.js');
  const repo = new PostgresLeadSourcePoolRepository(pool, log);
  const migrated = await repo.migrate();
  if (!migrated.ok) { await pool.end(); throw new Error(migrated.error.message); }
  return { pool, repo };
}

export async function checkCenter() {
  const started = Date.now();
  try {
    const { pool } = await openRepository();
    const stats = await pool.query(`select count(*)::int as total,
        count(*) filter (where jsonb_array_length(emails) > 0)::int as with_email
      from crm_lead_source_pool`);
    await pool.end();
    const config = resolveCenterDatabase();
    return { ok: true, mode: config.label, ms: Date.now() - started, host: `${config.host}:${config.port}`, database: config.database, total: stats.rows[0].total, withEmail: stats.rows[0].with_email };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Read-only browse of the center public pool. */
export async function listPool(filter) {
  const { Pool } = require(path.join(ROOT, 'node_modules', 'pg'));
  const pool = new Pool({ ...centerConfig(), connectionTimeoutMillis: 5000 });
  try {
    const clauses = [];
    const params = [];
    if (filter.search) {
      params.push(`%${filter.search}%`);
      clauses.push(`(company_name ILIKE $${params.length} OR emails::text ILIKE $${params.length} OR coalesce(website,'') ILIKE $${params.length})`);
    }
    if (filter.country) {
      params.push(filter.country.toUpperCase());
      clauses.push(`upper(coalesce(country, country_key)) = $${params.length}`);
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
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const total = await pool.query(`SELECT count(*)::int AS count FROM crm_lead_source_pool ${where}`, params);
    const stats = await pool.query(`
      SELECT count(*)::int AS total,
             (count(*) FILTER (WHERE jsonb_array_length(emails) > 0))::int AS with_email,
             (count(*) FILTER (WHERE jsonb_array_length(coalesce(persons, '[]'::jsonb)) > 0))::int AS with_person,
             (count(*) FILTER (WHERE coalesce(source, 'tradesparq') = 'fiata'))::int AS fiata,
             (count(*) FILTER (WHERE coalesce(source, 'tradesparq') = 'tradesparq'))::int AS tradesparq
      FROM crm_lead_source_pool`);
    params.push(filter.limit, filter.offset);
    const rows = await pool.query(`
      SELECT com_id, company_name, country,
             CASE WHEN source IN ('external','custom-csv') THEN 'external' ELSE coalesce(source,'tradesparq') END AS source,
             lane,
             review_flag,
             coalesce(mf.replies, 0)::int AS reply_count,
             coalesce(mf.bounces, 0)::int AS bounce_count,
             EXISTS (
               SELECT 1 FROM contacts ct
               JOIN crm_customers cu ON cu.company_id = ct.company_id
               WHERE lower(btrim(ct.email)) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
                 AND cu.relationship_stage IN ('quoting','trial','cooperating','closed_won')
             ) AS in_deal,
             emails, phones, website, address, coalesce(persons, '[]'::jsonb) AS persons,
             shipments, last_trade_date, last_seen_at,
             (SELECT count(*)::int FROM crm_lead_source_pool d
               WHERE d.name_key = p.name_key AND d.country_key = p.country_key AND d.com_id <> p.com_id) AS duplicate_count
      FROM crm_lead_source_pool p
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE m.kind = 'replied') AS replies,
               count(*) FILTER (WHERE m.kind = 'bounced') AS bounces
        FROM crm_contact_mail_events m
        WHERE lower(btrim(m.from_email)) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
      ) mf ON true
      ${where}
      ORDER BY ${require(path.join(DIST, 'core', 'lead-source-pool.js')).lanePriorityCase('lane')},
               (jsonb_array_length(emails) > 0) DESC,
               reply_count DESC,
               last_seen_at DESC, company_name ASC
      LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return {
      total: total.rows[0].count,
      stats: stats.rows[0],
      items: rows.rows.map(row => ({
        comId: row.com_id,
        companyName: row.company_name,
        country: row.country,
        source: row.source,
        lane: row.lane ?? undefined,
        reviewFlag: row.review_flag ?? undefined,
        replyCount: Number(row.reply_count ?? 0),
        bounceCount: Number(row.bounce_count ?? 0),
        inDeal: row.in_deal,
        heat: Number(row.reply_count ?? 0) * 3 + (row.in_deal ? 10 : 0) - Number(row.bounce_count ?? 0) * 2,
        priority: (require(path.join(DIST, 'core', 'lead-source-pool.js')).LEAD_LANE_PRIORITY)[row.lane ?? ''] ?? 9,
        emails: row.emails ?? [],
        phones: row.phones ?? [],
        website: row.website,
        address: row.address,
        persons: row.persons ?? [],
        shipments: row.shipments,
        lastTradeDate: row.last_trade_date,
        lastSeenAt: row.last_seen_at,
        duplicateCount: row.duplicate_count,
      })),
    };
  } finally {
    await pool.end();
  }
}

/** Reachability probe used by every source, including ones without an adapter. */
export async function probeUrl(url) {
  if (!url) return { ok: false, error: '未配置地址' };
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: controller.signal });
    const body = await response.text();
    clearTimeout(timer);
    const title = (body.match(/<title[^>]*>([\s\S]{0,80}?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
    return {
      ok: response.ok, status: response.status, ms: Date.now() - started, bytes: body.length, title,
      challenge: /just a moment|cf-challenge|attention required/i.test(body.slice(0, 4000)),
    };
  } catch (error) {
    clearTimeout(timer);
    return { ok: false, ms: Date.now() - started, error: error.name === 'AbortError' ? '超时' : String(error.message ?? error) };
  }
}

function parseCsv(input) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const body = input.replace(/^\uFEFF/, '');
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quoted) {
      if (char === '"') { if (body[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false; }
      else cell += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function columnIndex(header, key) {
  const aliases = COLUMN_ALIASES[key];
  return header.findIndex(cell => aliases.includes(cell.trim().toLowerCase().replace(/\s+/g, '')));
}

function normalizeLane(value) {
  const lane = value.trim().toLowerCase();
  return LANES.has(lane) ? lane : '';
}

export function parseDirectoryCsv(text, source) {
  const { sanitizeDirectoryRow } = loadDist('core/lead-directory.js');
  const table = parseCsv(text);
  const header = table.shift() ?? [];
  const at = {
    name: columnIndex(header, 'name'), country: columnIndex(header, 'country'), email: columnIndex(header, 'email'),
    phone: columnIndex(header, 'phone'), website: columnIndex(header, 'website'), address: columnIndex(header, 'address'),
    person: columnIndex(header, 'person'), title: columnIndex(header, 'title'), lane: columnIndex(header, 'lane'),
  };
  if (at.name < 0 || at.country < 0) throw new Error('CSV 缺少公司名或国家列');
  const merged = new Map();
  let skipped = 0;
  for (const cells of table) {
    if (!cells.some(cell => cell.trim())) continue;
    const pick = index => index >= 0 ? (cells[index] ?? '').trim() : '';
    const result = sanitizeDirectoryRow({
      source,
      name: pick(at.name), country: pick(at.country),
      emails: pick(at.email) ? [pick(at.email)] : [],
      phones: pick(at.phone) ? [pick(at.phone)] : [],
      website: pick(at.website) || undefined,
      address: pick(at.address) || undefined,
      persons: pick(at.person) ? [{ name: pick(at.person), title: pick(at.title) }] : [],
    });
    if (!result.ok) { skipped += 1; continue; }
    const row = { ...result.data, lane: normalizeLane(pick(at.lane)) };
    const key = `${row.source}|${row.country}|${row.name.toLowerCase()}`;
    const existing = merged.get(key);
    if (!existing) { merged.set(key, { ...row }); continue; }
    for (const email of row.emails) if (!existing.emails.includes(email)) existing.emails.push(email);
    for (const phone of row.phones) if (!existing.phones.includes(phone)) existing.phones.push(phone);
    existing.website ??= row.website;
    existing.address ??= row.address;
    if (!existing.lane && row.lane) existing.lane = row.lane;
    for (const person of row.persons) if (!existing.persons.some(item => item.name === person.name && item.title === person.title)) existing.persons.push(person);
  }
  return { rows: [...merged.values()], skipped };
}

function summarize(rows) {
  return {
    fetched: rows.length,
    withEmail: rows.filter(row => row.emails.length).length,
    withPerson: rows.filter(row => row.persons.length).length,
    withWebsite: rows.filter(row => row.website).length,
  };
}

async function withDirectory(fn) {
  const { pool, repo } = await openRepository();
  try {
    return await fn(repo);
  } finally {
    await pool.end();
  }
}

async function writeRows(repo, rows, queryKey) {
  const total = { written: 0, inserted: 0, updated: 0, unchanged: 0 };
  for (let start = 0; start < rows.length; start += IMPORT_BATCH) {
    const result = await repo.importDirectory(rows.slice(start, start + IMPORT_BATCH), queryKey);
    if (!result.ok) throw new Error(result.error.message);
    total.written += result.data.written;
    total.inserted += result.data.inserted;
    total.updated += result.data.updated;
    total.unchanged += result.data.unchanged;
  }
  return total;
}

export async function runSource(source, { dry = false } = {}) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const steps = [];
  try {
    if (source.kind === 'fiata') {
      const { fetchFiataDirectory, listFiataCountries } = loadDist('adapters/fiata-directory.js');
      const { shardCountries } = loadDist('core/lead-directory.js');
      const requested = (source.countries ?? '').trim();
      const all = !requested || requested === 'all'
        ? await listFiataCountries()
        : requested.split(',').map(value => value.trim().toLowerCase()).filter(value => /^[a-z]{2}$/.test(value));
      if (!all.length) throw new Error('没有有效的国家代码');
      const shardDays = Math.max(1, Number(source.shardDays ?? 7) || 7);
      const cursor = Math.max(0, Number(source.cursor ?? 0) || 0);
      const { picked: countries, nextCursor } = shardCountries(all, shardDays, cursor);
      steps.push(`国家 ${countries.length}/${all.length}（每 ${shardDays} 天轮一遍）`);
      return await withDirectory(async repo => {
        const stateResult = source.full ? null : await repo.pageStates('fiata');
        const previous = stateResult?.ok ? stateResult.data : new Map();
        const fetched = await fetchFiataDirectory(countries, { previous });
        const rows = fetched.rows.map(row => ({ ...row, lane: row.lane || laneForCountry(row.country) }));
        const { failed, pages, unchanged } = fetched;
        steps.push(`抓取 ${rows.length} 家，页面未变 ${unchanged}，失败 ${failed.length} 国`);
        const summary = summarize(rows);
        let written = { written: 0, inserted: 0, updated: 0, unchanged: 0 };
        if (!dry) {
          written = await writeRows(repo, rows, `hub:${source.id}`);
          const saved = await repo.savePageStates('fiata', pages.map(page => ({ pageKey: page.country, hash: page.hash, rows: page.rows })));
          if (!saved.ok) steps.push(`页面状态保存失败：${saved.error.message}`);
          steps.push(`写库 新增 ${written.inserted} 更新 ${written.updated} 未变 ${written.unchanged}`);
        } else {
          steps.push('试跑不写库');
        }
        return { ok: true, startedAt, ms: Date.now() - started, ...summary, written: written.written, inserted: written.inserted, updated: written.updated, unchangedRows: written.unchanged, pagesUnchanged: unchanged, countries: countries.length, nextCursor, failedCountries: failed.slice(0, 10), steps };
      });
    }
    if (source.kind === 'freightnet') {
      const { listFreightnetProfiles, fetchFreightnetProfiles } = loadDist('adapters/freightnet-directory.js');
      const all = await listFreightnetProfiles();
      const perRun = Math.max(20, Math.min(2000, Number(source.limitPerRun ?? 400) || 400));
      const cursor = Math.max(0, Number(source.cursor ?? 0) || 0);
      const urls = all.slice(cursor, cursor + perRun);
      steps.push(`主页 ${urls.length}/${all.length}（每次上限 ${perRun}）`);
      return await withDirectory(async repo => {
        const stateResult = await repo.pageStates('freightnet');
        const previous = stateResult?.ok ? stateResult.data : new Map();
        const fetched = await fetchFreightnetProfiles(urls, { previous });
        const rows = fetched.rows.map(row => ({ ...row, lane: row.lane || laneForCountry(row.country) }));
        const { failed, pages, unchanged } = fetched;
        const summary = summarize(rows);
        steps.push(`解析 ${rows.length} 家，未变 ${unchanged}，失败 ${failed.length}`);
        let written = { written: 0, inserted: 0, updated: 0, unchanged: 0 };
        if (!dry) {
          written = await writeRows(repo, rows, `hub:${source.id}`);
          await repo.savePageStates('freightnet', pages.map(page => ({ pageKey: page.country, hash: page.hash, rows: page.rows })));
          steps.push(`写库 新增 ${written.inserted} 更新 ${written.updated} 未变 ${written.unchanged}`);
        } else steps.push('试跑不写库');
        const nextCursor = cursor + urls.length >= all.length ? 0 : cursor + urls.length;
        return { ok: true, startedAt, ms: Date.now() - started, ...summary, written: written.written, inserted: written.inserted, updated: written.updated, unchangedRows: written.unchanged, pagesUnchanged: unchanged, countries: 0, totalProfiles: all.length, nextCursor, failedCountries: failed.slice(0, 10), steps };
      });
    }
    if (source.kind === 'csv') {
      if (!source.url) throw new Error('未配置 CSV 地址或路径');
      const text = /^https?:\/\//i.test(source.url)
        ? await (await fetch(source.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) })).text()
        : readFileSync(source.url, 'utf8');
      const { rows, skipped } = parseDirectoryCsv(text, source.id);
      steps.push(`CSV 解析 ${rows.length} 家，跳过 ${skipped} 行`);
      const summary = summarize(rows);
      const written = dry ? { written: 0, inserted: 0, updated: 0, unchanged: 0 } : await withDirectory(repo => writeRows(repo, rows, `hub:${source.id}`));
      steps.push(dry ? '试跑不写库' : `写库 新增 ${written.inserted} 更新 ${written.updated} 未变 ${written.unchanged}`);
      return { ok: true, startedAt, ms: Date.now() - started, ...summary, written: written.written, inserted: written.inserted, updated: written.updated, unchangedRows: written.unchanged, steps };
    }
    const probe = await probeUrl(source.url);
    steps.push(probe.ok ? `连通 ${probe.status} ${probe.ms}ms` : `连通失败 ${probe.error ?? probe.status}`);
    return { ok: probe.ok, startedAt, ms: Date.now() - started, fetched: 0, written: 0, steps, probe };
  } catch (error) {
    return { ok: false, startedAt, ms: Date.now() - started, fetched: 0, written: 0, steps, error: error instanceof Error ? error.message : String(error) };
  }
}
