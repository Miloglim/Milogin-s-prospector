import { directoryContentHash, type LeadDirectoryPerson, type LeadDirectoryRow } from '../core/lead-directory';
import { createHash } from 'node:crypto';

const BASE = 'https://fiata.org';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PAGE_TIMEOUT_MS = 30000;
const CONCURRENCY = 4;
export const FIATA_PARSER_VERSION = 1;

export interface FiataPageState { hash: string }

export interface FiataPageResult {
  country: string;
  status: 'changed' | 'unchanged' | 'failed';
  rows: number;
  hash?: string;
  error?: string;
}
const HTML_ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&#160;': ' ', '&nbsp;': ' ' };

const text = (value: string): string => value
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(amp|quot|#39|#160|nbsp);/g, match => HTML_ENTITIES[match] ?? match)
  .replace(/\s+/g, ' ')
  .trim();

/** Cloudflare renders member emails as data-cfemail; decoding is the same value the page shows in a browser. */
export function decodeFiataEmail(hex: string): string {
  if (!/^[0-9a-fA-F]{4,}$/.test(hex)) return '';
  const key = Number.parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let index = 2; index < hex.length; index += 2) out += String.fromCharCode(Number.parseInt(hex.slice(index, index + 2), 16) ^ key);
  return out;
}

function field(block: string, label: string): string {
  const match = block.match(new RegExp(`<dt[^>]*>\\s*${label}\\s*:?\\s*</dt>\\s*<dd[^>]*>([\\s\\S]*?)</dd>`));
  return match ? text(match[1]!) : '';
}

function persons(block: string): LeadDirectoryPerson[] {
  const list: LeadDirectoryPerson[] = [];
  for (const match of block.matchAll(/<span class="select-all">([^<]+)<\/span>\s*,\s*<span[^>]*>([^<]*)<\/span>/g)) {
    const name = text(match[1]!);
    if (name) list.push({ name, title: text(match[2]!) });
  }
  return list;
}

export function parseFiataDirectoryPage(country: string, html: string): LeadDirectoryRow[] {
  const rows: LeadDirectoryRow[] = [];
  const parts = html.split(/<h2[^>]*>\s*([^<]+?)\s*<\/h2>/);
  for (let index = 0; index < parts.length; index += 2) {
    const section = index === 0 ? '' : text(parts[index - 1] ?? '');
    const body = parts[index] ?? '';
    for (const match of body.matchAll(/<h3[^>]*data-id="([^"]*)"[^>]*>\s*([\s\S]*?)\s*<\/h3>([\s\S]*?)(?=<\/li>|$)/g)) {
      const name = text(match[2]!);
      if (!name) continue;
      const block = match[3] ?? '';
      const cf = block.match(/data-cfemail="([0-9a-fA-F]+)"/);
      const mailto = block.match(/mailto:([^"?\s>]+)/);
      const email = cf ? decodeFiataEmail(cf[1]!) : (mailto ? mailto[1]! : '');
      let website = field(block, 'website');
      if (!website) website = block.match(/<dd class="text-sm">\s*(https?:\/\/[^<\s]+)\s*<\/dd>/)?.[1] ?? '';
      rows.push({
        source: 'fiata',
        sourceKey: `${country.toUpperCase()}:${match[1] || name}`,
        name,
        country: country.toUpperCase(),
        website: website.replace(/\/$/, '') || undefined,
        emails: email ? [email.toLowerCase()] : [],
        phones: field(block, 'tel\\.?') ? [field(block, 'tel\\.?')] : [],
        address: field(block, 'Postal Address') || undefined,
        persons: persons(block),
        section: section || undefined,
        sourceUrl: `${BASE}/directory/${country.toLowerCase()}/`,
      });
    }
  }
  return rows;
}

async function get(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
    redirect: 'follow',
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export async function listFiataCountries(): Promise<string[]> {
  const html = await get(`${BASE}/directory/`);
  return [...new Set([...html.matchAll(/href="\/directory\/([a-z]{2})\/"/g)].map(match => match[1]!))].sort();
}

export async function fetchFiataDirectory(
  countries: string[],
  options: { previous?: Map<string, FiataPageState> } = {},
): Promise<{ rows: LeadDirectoryRow[]; failed: Array<{ country: string; error: string }>; pages: FiataPageResult[]; unchanged: number }> {
  const rows: LeadDirectoryRow[] = [];
  const failed: Array<{ country: string; error: string }> = [];
  const pages: FiataPageResult[] = [];
  const previous = options.previous ?? new Map<string, FiataPageState>();
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < countries.length) {
      const country = countries[cursor++]!;
      try {
        const html = await get(`${BASE}/directory/${country.toLowerCase()}/`);
        const parsed = parseFiataDirectoryPage(country, html);
        // Cloudflare rotates the email obfuscation key on every response, so hash the parsed
        // content instead of raw HTML; otherwise every page would look "changed".
        const hash = createHash('sha256')
          .update(`v${FIATA_PARSER_VERSION}:${parsed.map(directoryContentHash).join('|')}`, 'utf8')
          .digest('hex');
        if (previous.get(country)?.hash === hash) {
          pages.push({ country, status: 'unchanged', rows: parsed.length, hash });
          continue;
        }
        rows.push(...parsed);
        pages.push({ country, status: 'changed', rows: parsed.length, hash });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.push({ country, error: message });
        pages.push({ country, status: 'failed', rows: 0, error: message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, countries.length) }, worker));
  return { rows, failed, pages, unchanged: pages.filter(page => page.status === 'unchanged').length };
}
