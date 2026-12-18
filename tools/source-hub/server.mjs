import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appendRun, loadSources, readRuns, saveSources } from './lib/sources.mjs';
import { centerConfig, checkCenter, listPool, probeUrl, resolveCenterDatabase, runSource } from './lib/runner.mjs';
import { monitorSnapshot } from './lib/monitor.mjs';
import { exportPool } from './lib/export.mjs';

const PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const TICK_MS = 30000;
const MAX_BODY = 64 * 1024;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const args = new Map(process.argv.slice(2).map(arg => {
  const [key, value = '1'] = arg.replace(/^--/, '').split('=');
  return [key, value];
}));

const state = {
  running: new Map(),          // source id -> startedAt
  lastCheck: null,
  log: [],
};

function log(line) {
  const entry = { at: new Date().toISOString(), line };
  state.log.push(entry);
  if (state.log.length > 200) state.log.shift();
  console.log(`[${entry.at}] ${line}`);
}

function json(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(body);
}

async function body(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function nextRunAt(source) {
  if (!source.enabled || !source.lastRunAt) return null;
  return new Date(new Date(source.lastRunAt).getTime() + source.intervalHours * 3600 * 1000).toISOString();
}

function snapshot() {
  const sources = loadSources();
  return {
    now: new Date().toISOString(),
    centerConfig: (() => {
      try {
        const { label, file, database, host, port } = resolveCenterDatabase();
        return { mode: label, file, database, host, port };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    })(),
    center: state.lastCheck,
    sources: sources.map(source => ({
      ...source,
      running: state.running.has(source.id),
      nextRunAt: nextRunAt(source),
    })),
    log: state.log.slice(-40).reverse(),
  };
}

async function execute(source, mode) {
  if (state.running.has(source.id)) return { ok: false, error: '该源正在运行' };
  state.running.set(source.id, new Date().toISOString());
  const label = mode === 'test' ? '试跑' : '拉取';
  log(`${label}开始：${source.name}`);
  try {
    const result = await runSource(source, { dry: mode === 'test' });
    const record = { sourceId: source.id, sourceName: source.name, mode, ...result };
    appendRun(record);
    const sources = loadSources();
    const target = sources.find(item => item.id === source.id);
    if (target) {
      if (mode === 'run') {
        if (record.ok) {
          target.lastRunAt = new Date().toISOString();
          target.consecutiveFailures = 0;
          target.nextRetryAt = null;
          if (record.nextCursor !== undefined) target.cursor = record.nextCursor;
        } else {
          const failures = (target.consecutiveFailures ?? 0) + 1;
          target.consecutiveFailures = failures;
          const delayMs = Math.min(30 * 60 * 1000 * 2 ** (failures - 1), 6 * 60 * 60 * 1000);
          target.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
        }
        target.lastResult = {
          at: record.startedAt, ok: record.ok, mode,
          fetched: record.fetched ?? 0, written: record.written ?? 0,
          inserted: record.inserted ?? 0, updated: record.updated ?? 0,
          withEmail: record.withEmail ?? 0, withPerson: record.withPerson ?? 0, ms: record.ms,
          error: record.error ?? null,
        };
      }
      saveSources(sources);
    }
    log(`${label}结束：${source.name} ${result.ok ? '成功' : '失败'} 抓取 ${result.fetched ?? 0} 写入 ${result.written ?? 0} 用时 ${result.ms}ms${result.error ? ` 错误：${result.error}` : ''}`);
    return record;
  } catch (error) {
    log(`${label}异常：${source.name} ${error instanceof Error ? error.message : error}`);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    state.running.delete(source.id);
    state.lastCheck = await checkCenter();
  }
}

async function tick() {
  if (state.running.size) return;
  const sources = loadSources();
  const now = Date.now();
  for (const source of sources) {
    if (!source.enabled || source.kind === 'login' || source.kind === 'registry' || source.kind === 'unsupported') continue;
    if (source.nextRetryAt && Date.now() < Date.parse(source.nextRetryAt)) continue;
    const due = !source.lastRunAt || now - new Date(source.lastRunAt).getTime() >= source.intervalHours * 3600 * 1000;
    if (due) { await execute(source, 'run'); return; }
  }
}

async function handleApi(request, response, url) {
  if (url.pathname === '/api/state') { json(response, 200, snapshot()); return; }
  if (url.pathname === '/api/monitor') { json(response, 200, await monitorSnapshot(centerConfig())); return; }
  if (url.pathname === '/api/runs') { json(response, 200, { runs: readRuns(Number(url.searchParams.get('limit') ?? 40)) }); return; }
  if (url.pathname === '/api/pool') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 200);
    const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
    json(response, 200, await listPool({
      search: (url.searchParams.get('search') ?? '').trim().slice(0, 100),
      country: (url.searchParams.get('country') ?? '').trim().slice(0, 8),
      source: (url.searchParams.get('source') ?? '').trim().slice(0, 20),
      lane: (url.searchParams.get('lane') ?? '').trim().slice(0, 20),
      lane: (url.searchParams.get('lane') ?? '').trim().slice(0, 20),
      review: (url.searchParams.get('review') ?? '').trim().slice(0, 30),
      hasEmail: url.searchParams.get('hasEmail') === '1',
      limit, offset,
    }));
    return;
  }
  if (url.pathname === '/api/export' && request.method === 'POST') {
    const input = await body(request);
    json(response, 200, await exportPool({
      search: String(input.search ?? '').trim().slice(0, 100),
      source: String(input.source ?? '').trim().slice(0, 20),
      country: String(input.country ?? '').trim().slice(0, 8),
      lane: String(input.lane ?? '').trim().slice(0, 20),
      hasEmail: input.hasEmail === true,
      out: String(input.out ?? '').trim().slice(0, 500),
    }));
    return;
  }
  if (url.pathname === '/api/center-check' && request.method === 'POST') {
    state.lastCheck = await checkCenter();
    json(response, 200, state.lastCheck);
    return;
  }
  if (url.pathname === '/api/probe' && request.method === 'POST') {
    const input = await body(request);
    json(response, 200, await probeUrl(String(input.url ?? '')));
    return;
  }
  if (url.pathname === '/api/run' && request.method === 'POST') {
    const input = await body(request);
    const sources = loadSources();
    const source = sources.find(item => item.id === input.id);
    if (!source) { json(response, 404, { ok: false, error: '源不存在' }); return; }
    json(response, 200, await execute(source, input.mode === 'test' ? 'test' : 'run'));
    return;
  }
  if (url.pathname === '/api/run-all' && request.method === 'POST') {
    const sources = loadSources().filter(source => source.enabled && !['login', 'registry', 'unsupported'].includes(source.kind));
    const results = [];
    for (const source of sources) results.push(await execute(source, 'run'));
    json(response, 200, { ok: true, results });
    return;
  }
  if (url.pathname === '/api/source' && request.method === 'POST') {
    const input = await body(request);
    const sources = loadSources();
    const source = sources.find(item => item.id === input.id);
    if (!source) { json(response, 404, { ok: false, error: '源不存在' }); return; }
    const patch = input.patch && typeof input.patch === 'object' ? input.patch : {};
    if (typeof patch.enabled === 'boolean') source.enabled = patch.enabled;
    if (typeof patch.name === 'string' && patch.name.trim()) source.name = patch.name.trim().slice(0, 60);
    if (patch.intervalHours !== undefined) {
      const hours = Number(patch.intervalHours);
      if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 30) { json(response, 400, { ok: false, error: '间隔需在 1-720 小时之间' }); return; }
      source.intervalHours = hours;
    }
    if (typeof patch.countries === 'string') source.countries = patch.countries.trim().slice(0, 400);
    if (typeof patch.url === 'string') source.url = patch.url.trim().slice(0, 500);
    saveSources(sources);
    json(response, 200, { ok: true, source });
    return;
  }
  json(response, 404, { ok: false, error: '接口不存在' });
}

async function handleStatic(response, url) {
  const name = url.pathname === '/' ? 'index.html'
    : url.pathname === '/monitor' ? 'monitor.html'
    : url.pathname.replace(/^\//, '');
  if (name.includes('..') || name.includes('/')) { response.writeHead(404); response.end('not found'); return; }
  try {
    const file = await readFile(path.join(PUBLIC_DIR, name));
    response.writeHead(200, { 'content-type': MIME[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(file);
  } catch {
    response.writeHead(404);
    response.end('not found');
  }
}

const preferred = Number(args.get('port') ?? process.env.SOURCE_HUB_PORT ?? 8791);
let server = null;
for (let offset = 0; offset < 10 && !server; offset += 1) {
  const port = preferred + offset;
  const candidate = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) await handleApi(request, response, url);
      else await handleStatic(response, url);
    } catch (error) {
      json(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
  server = await new Promise(resolve => {
    candidate.once('error', () => resolve(null));
    candidate.listen(port, '127.0.0.1', () => resolve(candidate));
  });
  if (server) {
    log(`采集控制台已启动：http://127.0.0.1:${port}`);
    state.lastCheck = await checkCenter();
    log(state.lastCheck.ok ? `中心库连接正常 ${state.lastCheck.host}/${state.lastCheck.database}，公海 ${state.lastCheck.total} 家` : `中心库连接失败：${state.lastCheck.error}`);
  }
}

if (!server) {
  console.error('端口 8791-8800 都被占用，请用 --port= 指定其它端口');
  process.exit(1);
}

setInterval(() => { void tick(); }, TICK_MS);
setTimeout(() => { void tick(); }, 5000);
