import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { listPool } from './runner.mjs';
import { EXPORT_HEADERS, LANE_LABELS, LANE_COUNTRIES, laneMatches, mergeImportRows, toImportRow } from './export-map.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const XLSX = require(path.join(ROOT, 'node_modules', 'xlsx'));
const PAGE_SIZE = 200;
const MAX_ROWS = 5000;
const MAX_SCAN = 50000;

function workbookRows(rows) {
  return rows.map(row => Object.fromEntries(EXPORT_HEADERS.map(header => [header, row[header] ?? ''])));
}

export async function exportPool({
  lane = '',
  source = '',
  country = '',
  search = '',
  hasEmail = false,
  out = '',
  maxRows = MAX_ROWS,
} = {}) {
  const items = [];
  let offset = 0;
  let poolTotal = 0;
  do {
    const page = await listPool({ search, source, country, hasEmail, limit: PAGE_SIZE, offset });
    poolTotal = Number(page.total) || 0;
    items.push(...(page.items ?? []));
    offset += (page.items ?? []).length;
    if (!(page.items ?? []).length) break;
  } while (offset < poolTotal && items.length < MAX_SCAN);

  const filtered = items.filter(item => laneMatches(lane, item.country));
  const rows = mergeImportRows(filtered.map(item => toImportRow(item, lane)).slice(0, maxRows));
  const date = new Date().toISOString().slice(0, 10);
  const lanePart = lane ? `-${lane}` : '';
  const file = path.resolve(ROOT, out || `.work/source-hub/${date}/leads${lanePart}-${date}.xlsx`);
  mkdirSync(path.dirname(file), { recursive: true });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(workbookRows(rows), { header: EXPORT_HEADERS }), '线索');
  const summary = [
    ['生成时间', new Date().toISOString()],
    ['线索池总数', poolTotal],
    ['本次扫描', items.length],
    ['航线', lane ? `${LANE_LABELS[lane] ?? lane} (${(LANE_COUNTRIES[lane] ?? []).join(',')})` : '全部'],
    ['来源', source || '全部'],
    ['最终条数', rows.length],
    ['有邮箱', rows.filter(row => row.email).length],
    ['有官网', rows.filter(row => row.website).length],
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(summary), '渠道说明');
  XLSX.writeFile(workbook, file);

  return {
    ok: true,
    out: file,
    poolTotal,
    scanned: items.length,
    kept: rows.length,
    withEmail: rows.filter(row => row.email).length,
    withWebsite: rows.filter(row => row.website).length,
  };
}
