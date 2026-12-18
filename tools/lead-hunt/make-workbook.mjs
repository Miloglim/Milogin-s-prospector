import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require(path.resolve(import.meta.dirname, '..', '..', 'node_modules', 'xlsx'));

export const HEADERS = ['companyName', 'country', 'customerType', 'website', 'name', 'title', 'phone', 'email', 'sourceLevel1', 'sourceLevel2'];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SUFFIX = /\b(ltd|limited|llc|inc|incorporated|corp|corporation|co|company|gmbh|bv|nv|sa|srl|spa|plc|pty|pte|kk|ooo|llp|lp|ag|as|ab|oy|sarl|sas|ltda|cia|sac|eirl)\b\.?/g;
const nameKey = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
  .replace(SUFFIX, ' ')
  .replace(/\s+/g, ' ').trim();
const text = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export function normalizeRow(input) {
  const companyName = text(input.companyName ?? input.company ?? '', 300);
  const country = text(input.country ?? '', 8).toUpperCase();
  if (!companyName || !/^[A-Z]{2}$/.test(country)) return null;
  let website = text(input.website ?? '', 300);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website.replace(/^\/+/, '')}`;
  if (website && !/^https?:\/\/[^\s]+\.[^\s]+/i.test(website)) website = '';
  const email = text(input.email ?? '', 120).toLowerCase();
  return {
    companyName,
    country,
    customerType: text(input.customerType ?? '代理', 20) || '代理',
    website,
    name: text(input.name ?? '', 120),
    title: text(input.title ?? '', 120),
    phone: text(input.phone ?? '', 60),
    email: EMAIL.test(email) ? email : '',
    sourceLevel1: text(input.sourceLevel1 ?? '', 60) || '搜索',
    sourceLevel2: text(input.sourceLevel2 ?? '', 120),
    evidence: text(input.evidence ?? '', 500),
  };
}

function score(row) {
  return (row.email ? 3 : 0) + (row.website ? 2 : 0) + (row.name ? 1 : 0) + (row.phone ? 1 : 0);
}

export function collect(files, options = {}) {
  const merged = new Map();
  let read = 0, rejected = 0, deduped = 0;
  for (const file of files) {
    if (!existsSync(file)) continue;
    const raw = readFileSync(file, 'utf8').trim();
    if (!raw) continue;
    const lines = raw.startsWith('[') ? JSON.parse(raw) : raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
    for (const entry of lines) {
      read += 1;
      const row = normalizeRow(entry);
      if (!row) { rejected += 1; continue; }
      const key = `${nameKey(row.companyName)}|${row.country}`;
      const existing = merged.get(key);
      if (!existing) { merged.set(key, row); continue; }
      deduped += 1;
      if (score(row) > score(existing)) merged.set(key, row);
    }
  }
  const rows = [...merged.values()]
    .filter(row => row.email || row.phone || row.website || (options.keepEmptyContacts && row.evidence))
    .sort((a, b) => score(b) - score(a));
  return { rows, stats: { read, rejected, deduped, kept: rows.length } };
}

function sheetFrom(rows) {
  const data = rows.map(row => Object.fromEntries(HEADERS.map(header => [header, row[header] ?? ''])));
  return XLSX.utils.json_to_sheet(data, { header: HEADERS });
}

if (process.argv[1] && process.argv[1].endsWith('make-workbook.mjs')) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : path.resolve('.work', 'lead-hunt', `leads-${new Date().toISOString().slice(0, 10)}.xlsx`);
  const files = args.filter((arg, index) => arg !== '--out' && arg !== '--keep-empty' && index !== outIndex + 1);
  const { rows, stats } = collect(files, { keepEmptyContacts: args.includes('--keep-empty') });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheetFrom(rows), '线索');
  const bySource = {};
  for (const row of rows) bySource[row.sourceLevel1] = (bySource[row.sourceLevel1] ?? 0) + 1;
  const summary = [
    ['生成时间', new Date().toISOString()],
    ['输入行', stats.read],
    ['字段不合法丢弃', stats.rejected],
    ['公司+国家重复合并', stats.deduped],
    ['最终条数', stats.kept],
    ['有邮箱', rows.filter(row => row.email).length],
    ['有官网', rows.filter(row => row.website).length],
    [],
    ['来源', '条数'],
    ...Object.entries(bySource),
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summary), '渠道说明');
  mkdirSync(path.dirname(out), { recursive: true });
  XLSX.writeFile(workbook, out);
  console.log(JSON.stringify({ out, ...stats }));
}
