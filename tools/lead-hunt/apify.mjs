#!/usr/bin/env node
// External lead hunt through Apify actors.
//
// Reads nothing from Prospector's pool or cache: every company comes from an
// outside source. Writes JSONL only, one file per lane, meant for
// make-workbook.mjs. The API token is read from the environment or a protected
// local env file and is never printed.
//
// Usage:
//   node tools/lead-hunt/apify.mjs verify
//   node tools/lead-hunt/apify.mjs maps --lane sea --city "Ho Chi Minh City" --cap 40 --dry-run
//   node tools/lead-hunt/apify.mjs maps --lane sea --max-cities 2 --cap 30
//   node tools/lead-hunt/apify.mjs crawl --file .work/lead-hunt/2026-12-05/sea-candidates.jsonl

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { LANES, QUERIES, citiesFor, rotationFor, locationQuery, rotateCities } from './lanes.mjs';
import { qualify, toLeadRow, emailsFromText, normalizeKey, domainOf, isJunkEmail } from './qualify.mjs';

const API = 'https://api.apify.com/v2';
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const WORK = path.join(ROOT, '.work', 'lead-hunt');
const SEEN_FILE = path.join(WORK, 'seen.json');
const CITY_YIELD_FILE = path.join(WORK, 'city-yield.json');
const POLL_MS = 5000;
const MAX_WAIT_MS = 20 * 60 * 1000;

// Unit prices in USD per 1,000 results, read from the public Apify Store API on
// 2026-12-04. They move; `verify` reprints the stored numbers so a stale table
// is visible instead of silent.
export const ACTORS = {
  maps: { id: 'compass/crawler-google-places', label: 'Google Maps', per1000: { place: 4, contact: 2 } },
  crawl: { id: 'apify/website-content-crawler', label: 'Website Crawler', per1000: { page: 0.35 } },
  search: { id: 'apify/google-search-scraper', label: 'Google Search', per1000: { result: 4.5 } },
  linkedin: { id: 'logical_scrapers/linkedin-company-scraper', label: 'LinkedIn Company', per1000: { company: 5.99 } },
  instagram: { id: 'apify/instagram-scraper', label: 'Instagram', per1000: { result: 2.7 } },
  facebook: { id: 'apify/facebook-pages-scraper', label: 'Facebook Pages', per1000: { page: 12 } },
};

const TOKEN_ENV = 'APIFY_TOKEN';

function parseEnvFile(file) {
  if (!existsSync(file)) return '';
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*APIFY_TOKEN\s*=\s*(.+?)\s*$/);
    if (match) return match[1].replace(/^["']|["']$/g, '');
  }
  return '';
}

export function resolveToken(tokenFile) {
  const fromEnv = process.env[TOKEN_ENV];
  if (fromEnv) return { token: fromEnv, source: 'env' };
  const file = tokenFile || path.join(os.homedir(), '.codex', 'apify.env');
  const fromFile = parseEnvFile(file);
  if (fromFile) return { token: fromFile, source: file };
  // apify-cli writes its own session here after `apify login`; reuse it instead
  // of asking the operator to copy a token around.
  const cliAuth = path.join(os.homedir(), '.apify', 'auth.json');
  if (existsSync(cliAuth)) {
    try {
      const parsed = JSON.parse(readFileSync(cliAuth, 'utf8'));
      const found = Object.values(parsed).find(value => typeof value === 'string' && value.startsWith('apify_api_'));
      if (found) return { token: found, source: `${cliAuth} (apify login)` };
    } catch { /* malformed cli session: fall through to missing-token error */ }
  }
  return { token: '', source: '' };
}

export async function api(pathname, { method = 'GET', body, timeoutMs = 60000 } = {}) {
  const { token } = resolveToken(TOKEN_FILE);
  if (!token) throw new Error(`APIFY_TOKEN missing. Put it in %USERPROFILE%\\.codex\\apify.env as ${TOKEN_ENV}=... (never in chat or repo).`);
  const url = new URL(`${API}${pathname}`);
  url.searchParams.set('token', token);
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { /* error bodies are sometimes html */ }
  if (!res.ok) {
    const message = json?.error?.message ?? raw.slice(0, 300);
    throw new Error(`apify ${res.status} ${method} ${pathname.replace(/^\/acts\//, "").split("/")[0]}: ${message}`);
  }
  return json;
}

async function waitForRun(runId, onTick) {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < MAX_WAIT_MS) {
    const { data } = await api(`/actor-runs/${runId}`);
    if (data.status !== last) { last = data.status; onTick?.(data); }
    if (['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(data.status)) return data;
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`run ${runId} exceeded ${MAX_WAIT_MS / 60000} minutes`);
}

export async function runActor(actorId, input, { dryRun, log = console.log } = {}) {
  if (dryRun) {
    log(`[dry-run] ${actorId}`);
    log(JSON.stringify(input, null, 2));
    return { dryRun: true };
  }
  const { data: started } = await api(`/acts/${actorId.replace('/', '~')}/runs?timeout=900&memory=2048`, { method: 'POST', body: input });
  log(`  started ${actorId} run=${started.id}`);
  const run = await waitForRun(started.id, data => log(`  ${data.status} ${data.stats?.computingUnits ? `${data.stats.computingUnits.toFixed(2)}CU` : ''}`));
  if (run.status !== 'SUCCEEDED') throw new Error(`run ${run.id} ${run.status}`);
  return { ...(await fetchDataset(run.defaultDatasetId)), runId: run.id, usageUsd: run.usageTotalUsd ?? 0 };
}

// Reusing a finished dataset keeps a failed mapping step from costing another run.
export async function fetchDataset(datasetId, log = console.log) {
  const items = [];
  let offset = 0;
  for (;;) {
    // The items endpoint returns a bare array, not { data }. Some Apify
    // endpoints wrap responses, this one does not.
    const page = await api(`/datasets/${datasetId}/items?format=json&clean=true&limit=1000&offset=${offset}`);
    const batch = Array.isArray(page) ? page : (page?.data ?? []);
    if (!batch.length) break;
    items.push(...batch);
    if (batch.length < 1000) break;
    offset += batch.length;
  }
  log(`  dataset ${datasetId}: ${items.length} items`);
  return { items };
}

function loadSeen() {
  if (!existsSync(SEEN_FILE)) return {};
  try { return JSON.parse(readFileSync(SEEN_FILE, 'utf8')); } catch { return {}; }
}

function saveSeen(seen) {
  mkdirSync(WORK, { recursive: true });
  writeFileSync(SEEN_FILE, JSON.stringify(seen, null, 0));
}

function loadCityYield() {
  if (!existsSync(CITY_YIELD_FILE)) return {};
  try { return JSON.parse(readFileSync(CITY_YIELD_FILE, 'utf8')); } catch { return {}; }
}

/**
 * A city is exhausted when the last run mostly hit companies we already knew.
 * Such cities are skipped so the daily budget goes to fresh ground.
 */
function isExhaustedCity(yieldBook, city, todayIso) {
  const entry = yieldBook[city];
  if (!entry || !entry.places) return false;
  const ageDays = (Date.parse(todayIso) - Date.parse(entry.date)) / 86400000;
  if (!Number.isFinite(ageDays) || ageDays > 30) return false;
  return entry.fresh / entry.places < EXHAUSTED_RATIO;
}

function argList(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === `--${name}` && args[i + 1]) out.push(args[i + 1]);
  }
  return out;
}

function argValue(args, name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const today = () => new Date().toISOString().slice(0, 10);
const usd = value => `$${value.toFixed(2)}`;
const EXHAUSTED_RATIO = 0.2;

function estimateMaps(placeCount, withContacts) {
  const { place, contact } = ACTORS.maps.per1000;
  return (placeCount / 1000) * place + (withContacts ? (placeCount / 1000) * contact : 0);
}

async function commandVerify(args) {
  const { token, source } = resolveToken(argValue(args, 'token-file'));
  console.log(`token: ${token ? `present (${source})` : 'MISSING -> %USERPROFILE%\\.codex\\apify.env'}`);
  console.log('');
  for (const [key, actor] of Object.entries(ACTORS)) {
    const price = Object.entries(actor.per1000).map(([unit, value]) => `${usd(value)}/1k ${unit}`).join(' + ');
    console.log(`${key.padEnd(9)} ${actor.id.padEnd(44)} ${price}`);
  }
  if (!token) return;
  const { data } = await api('/users/me');
  console.log('');
  console.log(`account: ${data.username} plan=${data.plan?.id ?? '?'} monthlyUsage=${usd(data.plan?.monthlyUsageUsd ?? 0)} limit=${usd(data.plan?.monthlyUsageLimitUsd ?? 0)}`);
  const todayRotation = rotationFor(new Date());
  console.log(`today lanes: ${todayRotation.map(key => LANES[key].label).join(' + ') || 'none'}`);
}

function mapsInput(city, country, cap, queries) {
  return {
    searchStringsArray: queries,
    locationQuery: locationQuery(city, country),
    countryCode: country.toLowerCase(),
    maxCrawledPlacesPerSearch: cap,
    language: 'en',
    skipClosedPlaces: true,
    scrapePlaceDetailPage: false,
    scrapeContacts: true,
    maximumLeadsEnrichmentRecords: 0,
    scrapeReviewsPersonalData: false,
    website: 'allPlaces',
    searchMatching: 'all',
  };
}

async function commandMaps(args) {
  const dryRun = args.includes('--dry-run');
  const lane = argValue(args, 'lane', 'sea');
  const cities = argList(args, 'city').map(pair => pair.split(','));
  const maxCities = Number(argValue(args, 'max-cities', '3'));
  const yieldBook = loadCityYield();
  const todayIso = today();
  const skipped = [];
  const pool = citiesFor(lane).filter(([city]) => {
    if (isExhaustedCity(yieldBook, city, todayIso)) { skipped.push(city); return false; }
    return true;
  });
  const targets = cities.length ? cities : rotateCities(pool, maxCities, new Date());
  if (skipped.length) console.log(`skip exhausted cities: ${skipped.join(', ')}`);
  if (!targets.length) throw new Error('this lane has no fresh city left; widen --max-cities or reset city-yield.json');
  const cap = Number(argValue(args, 'cap', '30'));
  const queries = argList(args, 'query');
  const searchQueries = queries.length ? queries : QUERIES.slice(0, 2);
  const maxUsd = Number(argValue(args, 'max-usd', '3'));
  // --dataset skips the actor and re-maps an existing run: no extra charge.
  const reuseDataset = argValue(args, 'dataset', '');
  const placesTotal = targets.length * searchQueries.length * cap;
  const estimate = estimateMaps(placesTotal, true);
  console.log(`lane=${lane} targets=${targets.length} queries=${searchQueries.length} cap/search=${cap} places<=${placesTotal} estimate=${usd(estimate)} limit=${usd(maxUsd)}`);
  if (estimate > maxUsd) throw new Error(`estimate ${usd(estimate)} exceeds --max-usd ${usd(maxUsd)}; lower --cap/--query or raise the cap deliberately`);

  const outDir = path.join(WORK, today());
  mkdirSync(outDir, { recursive: true });
  const leadsFile = path.join(outDir, `${lane}-leads.jsonl`);
  const candidatesFile = path.join(outDir, `${lane}-candidates.jsonl`);
  // Raw keeps every role-matched row (A and B) so re-classification can be
  // replayed without paying for another scrape.
  const rawFile = path.join(outDir, `${lane}-raw.jsonl`);
  const seen = loadSeen();
  const ignoreSeen = args.includes('--ignore-seen');
  const stats = { places: 0, tierA: 0, tierB: 0, tierC: 0, seen: 0, emails: 0 };

  for (const [rawCity, rawCountry] of targets) {
    const city = rawCity.trim();
    const country = (rawCountry ?? '').trim().toUpperCase();
    if (!city || !/^[A-Z]{2}$/.test(country)) { console.log(`skip invalid target ${rawCity},${rawCountry}`); continue; }
    const input = mapsInput(city, country, cap, searchQueries);
    const result = reuseDataset
      ? await fetchDataset(reuseDataset)
      : await runActor(ACTORS.maps.id, input, { dryRun });
    if (dryRun) continue;
    stats.places += result.items.length;
    const freshBefore = stats.tierA + stats.tierB + stats.tierC;
    for (const item of result.items) {
      if (item.permanentlyClosed) { stats.tierC += 1; continue; }
      const companyName = item.title ?? item.name;
      const key = `${normalizeKey(companyName)}|${country}`;
      const domain = domainOf(item.website ?? '');
      if (!ignoreSeen && (seen[key] || (domain && seen[`domain:${domain}`]))) { stats.seen += 1; continue; }
      const emails = Array.isArray(item.emails) ? item.emails.filter(Boolean).filter(email => !isJunkEmail(email)) : [];
      const row = toLeadRow({
        companyName,
        country: item.countryCode || country,
        website: item.website || '',
        phone: item.phone || item.phoneUnformatted || '',
        email: emails[0] || '',
        sourceLevel1: 'Google Maps',
        sourceLevel2: `${city}·${item.categoryName ?? 'business'}`,
      }, {
        evidence: item.url || item.googleMapsUrl || '',
        city,
        address: item.address ?? '',
        category: item.categoryName ?? '',
      });
      const verdict = qualify({ companyName: row.companyName, category: row.category, website: row.website });
      row.tier = verdict.tier;
      row.intentWhy = verdict.why;
      seen[key] = today();
      if (domain) seen[`domain:${domain}`] = today();
      if (row.email) stats.emails += 1;
      if (verdict.tier === 'A' || verdict.tier === 'B') appendFileSync(rawFile, `${JSON.stringify(row)}\n`);
      if (verdict.tier === 'A') { stats.tierA += 1; appendFileSync(leadsFile, `${JSON.stringify(row)}\n`); }
      else if (verdict.tier === 'B') { stats.tierB += 1; appendFileSync(candidatesFile, `${JSON.stringify(row)}\n`); }
      else stats.tierC += 1;
    }
    saveSeen(seen);
    const places = result.items.length;
    const fresh = stats.tierA + stats.tierB + stats.tierC - freshBefore;
    yieldBook[city] = { date: todayIso, places, fresh };
    mkdirSync(WORK, { recursive: true });
    writeFileSync(CITY_YIELD_FILE, JSON.stringify(yieldBook, null, 0));
  }
  if (!dryRun) {
    console.log(JSON.stringify(stats));
    console.log(`leads      ${leadsFile} (${stats.tierA})`);
    console.log(`candidates ${candidatesFile} (${stats.tierB}, need website enrichment)`);
  }
}

function crawlInput(urls, maxPages) {
  return {
    startUrls: urls.map(url => ({ url })),
    crawlerType: 'cheerio',
    maxCrawlPages: maxPages,
    maxCrawlDepth: 1,
    saveMarkdown: true,
    saveHtml: false,
    useSitemaps: false,
    respectRobotsTxtFile: true,
    maxConcurrency: 8,
    proxyConfiguration: { useApifyProxy: true },
  };
}

function readJsonl(file) {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function commandCrawl(args) {
  const dryRun = args.includes('--dry-run');
  const file = argValue(args, 'file');
  if (!file) throw new Error('crawl needs --file <candidates.jsonl>');
  const input = path.resolve(ROOT, file);
  const rows = readJsonl(input);
  const maxDomains = Number(argValue(args, 'max-domains', '60'));
  const maxPages = Number(argValue(args, 'max-pages', '240'));
  const byDomain = new Map();
  for (const row of rows) {
    // Crawl every company with a site, not only the ones missing an email: the
    // main reason to read a site is to decide whether they actually move
    // China-origin cargo.
    const domain = domainOf(row.website ?? '');
    if (!domain) continue;
    if (!byDomain.has(domain)) byDomain.set(domain, []);
    byDomain.get(domain).push(row);
  }
  const domains = [...byDomain.keys()].slice(0, maxDomains);
  const urls = domains.map(domain => `https://${domain}`);
  // Four pages per site covers home + contact + about + one landing page.
  const pages = Math.min(maxPages, urls.length * 4);
  const estimate = (pages / 1000) * ACTORS.crawl.per1000.page;
  console.log(`domains=${urls.length} pages=${pages} estimate=${usd(estimate)}`);
  if (!urls.length) { console.log('nothing to enrich'); return; }

  const reuseDataset = argValue(args, 'dataset', '');
  const result = reuseDataset
    ? await fetchDataset(reuseDataset)
    : await runActor(ACTORS.crawl.id, crawlInput(urls, pages), { dryRun });
  if (dryRun) return;

  const siteByDomain = new Map();
  for (const item of result.items) {
    const domain = domainOf(item.url ?? '');
    if (!domain) continue;
    const text = [item.markdown, item.text].filter(Boolean).join('\n');
    siteByDomain.set(domain, `${siteByDomain.get(domain) ?? ''}\n${text}`);
  }

  let upgraded = 0, emails = 0;
  const outRows = rows.map(row => {
    const domain = domainOf(row.website ?? '');
    const siteText = siteByDomain.get(domain);
    if (!siteText) return row;
    const found = emailsFromText(siteText);
    const verdict = qualify({ companyName: row.companyName, category: row.category, website: row.website, siteText: siteText.slice(0, 20000) });
    const next = { ...row, tier: verdict.tier, intentWhy: verdict.why };
    if (!next.email && found.length) { next.email = found[0]; emails += 1; }
    if (verdict.tier === 'A' && row.tier !== 'A') upgraded += 1;
    return next;
  });

  const outDir = path.dirname(input);
  // Accept either the raw listing or the candidate file as input; both map to
  // the same <lane>-leads / <lane>-candidates pair.
  const stem = path.basename(input, '.jsonl').replace(/-(raw|candidates)$/, '');
  const leadsFile = path.join(outDir, `${stem}-leads.jsonl`);
  const candidatesFile = path.join(outDir, `${stem}-candidates.jsonl`);
  const qualified = outRows.filter(row => row.tier === 'A');
  const stillCandidates = outRows.filter(row => row.tier === 'B');
  // Only A-tier reaches the import workbook. Append because the maps step may
  // already have written qualified rows here; make-workbook dedupes by company.
  if (qualified.length) appendFileSync(leadsFile, `${qualified.map(row => JSON.stringify(row)).join('\n')}\n`);
  // Remaining candidates are rewritten: enriched but still unproven.
  writeFileSync(candidatesFile, stillCandidates.length ? `${stillCandidates.map(row => JSON.stringify(row)).join('\n')}\n` : '');
  const tierA = qualified.length;
  console.log(JSON.stringify({ rows: outRows.length, tierA, stillCandidates: stillCandidates.length, upgraded, emails, leads: leadsFile }));
}

let TOKEN_FILE = '';

async function main() {
  const [, , command, ...args] = process.argv;
  TOKEN_FILE = argValue(args, 'token-file', '');
  try {
    if (command === 'verify') await commandVerify(args);
    else if (command === 'maps') await commandMaps(args);
    else if (command === 'crawl') await commandCrawl(args);
    else {
      console.log('commands: verify | maps | crawl');
      console.log('example: node tools/lead-hunt/apify.mjs maps --lane sea --max-cities 1 --cap 20 --dry-run');
    }
  } catch (error) {
    console.error(`ERROR ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && process.argv[1].endsWith('apify.mjs')) main();
