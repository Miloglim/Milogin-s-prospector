import { createHash } from 'node:crypto';
import { directoryContentHash, type LeadDirectoryRow } from '../core/lead-directory';

const BASE = 'https://www.freightnet.com';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TIMEOUT_MS = 20000;
const CONCURRENCY = 6;
export const FREIGHTNET_PARSER_VERSION = 1;

const COUNTRY_CODES: Record<string, string> = {
  'argentina': 'AR', 'australia': 'AU', 'austria': 'AT', 'bahrain': 'BH', 'bangladesh': 'BD', 'belgium': 'BE',
  'brazil': 'BR', 'bulgaria': 'BG', 'cambodia': 'KH', 'canada': 'CA', 'chile': 'CL', 'china': 'CN', 'colombia': 'CO',
  'croatia': 'HR', 'cyprus': 'CY', 'czech republic': 'CZ', 'czechia': 'CZ', 'denmark': 'DK', 'ecuador': 'EC',
  'egypt': 'EG', 'estonia': 'EE', 'ethiopia': 'ET', 'finland': 'FI', 'france': 'FR', 'georgia': 'GE', 'germany': 'DE',
  'ghana': 'GH', 'greece': 'GR', 'guatemala': 'GT', 'hong kong': 'HK', 'hungary': 'HU', 'india': 'IN', 'indonesia': 'ID',
  'iran': 'IR', 'iraq': 'IQ', 'ireland': 'IE', 'israel': 'IL', 'italy': 'IT', 'ivory coast': 'CI', 'japan': 'JP',
  'jordan': 'JO', 'kazakhstan': 'KZ', 'kenya': 'KE', 'kuwait': 'KW', 'latvia': 'LV', 'lebanon': 'LB', 'lithuania': 'LT',
  'malaysia': 'MY', 'malta': 'MT', 'mauritius': 'MU', 'mexico': 'MX', 'morocco': 'MA', 'mozambique': 'MZ',
  'myanmar': 'MM', 'netherlands': 'NL', 'new zealand': 'NZ', 'nigeria': 'NG', 'norway': 'NO', 'oman': 'OM',
  'pakistan': 'PK', 'panama': 'PA', 'paraguay': 'PY', 'peru': 'PE', 'philippines': 'PH', 'poland': 'PL',
  'portugal': 'PT', 'qatar': 'QA', 'romania': 'RO', 'russia': 'RU', 'saudi arabia': 'SA', 'senegal': 'SN',
  'serbia': 'RS', 'singapore': 'SG', 'slovakia': 'SK', 'slovenia': 'SI', 'south africa': 'ZA', 'south korea': 'KR',
  'korea': 'KR', 'spain': 'ES', 'sri lanka': 'LK', 'sweden': 'SE', 'switzerland': 'CH', 'taiwan': 'TW',
  'tanzania': 'TZ', 'thailand': 'TH', 'tunisia': 'TN', 'turkey': 'TR', 'uganda': 'UG', 'ukraine': 'UA',
  'united arab emirates': 'AE', 'u.a.e.': 'AE', 'uae': 'AE', 'united kingdom': 'GB', 'uk': 'GB', 'england': 'GB',
  'united states': 'US', 'u.s.a.': 'US', 'usa': 'US', 'u.s.': 'US', 'uruguay': 'UY', 'uzbekistan': 'UZ',
  'venezuela': 'VE', 'vietnam': 'VN', 'viet nam': 'VN', 'zambia': 'ZM', 'zimbabwe': 'ZW',
};

export function countryCode(value: string): string {
  const key = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return COUNTRY_CODES[key] ?? '';
}

export interface FreightnetProfile {
  name: string;
  country: string;
  website?: string;
  phones: string[];
  address?: string;
  sourceUrl: string;
}

export function parseFreightnetProfile(html: string, url: string): FreightnetProfile | null {
  const title = html.match(/<title>([\s\S]{0,200}?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
  const titleParts = title.match(/^(.+?)\s*\/\s*Freight Forwarders in\s+(.+?),\s*([^,|]+?)\s*(?:\|\s*Freightnet)?$/i);
  const heading = html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() ?? '';
  const name = (titleParts?.[1] ?? heading.replace(/\s+in\s+.+$/, '')).trim();
  const countryName = titleParts?.[3] ?? '';
  const country = countryCode(countryName);
  if (!name || !country) return null;

  const segments = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map(line => line.trim()).filter(Boolean);
  const headerIndex = segments.findIndex(segment => /^Freight Forwarders in\s/.test(segment));
  const lastActive = segments.findIndex(segment => segment.startsWith('Last active'));
  let start = headerIndex + 1;
  while (start < segments.length && (segments[start] === name || segments[start] === ',')) start += 1;
  const addressParts = headerIndex >= 0 && lastActive > start
    ? segments.slice(start, lastActive).filter(segment => segment !== ',' && !/^(Tel|Fax):$/.test(segment))
    : [];
  const address = addressParts.join(' ').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').slice(0, 300).trim();

  const phones: string[] = [];
  segments.forEach((segment, index) => {
    if (segment !== 'Tel:') return;
    const prefix = segments[index + 1] ?? '';
    const number = segments[index + 2] ?? '';
    if (/^\(\+\d+\)$/.test(prefix) && /^[\d\s\-.]{5,}$/.test(number)) phones.push(`${prefix} ${number.trim()}`);
  });
  const website = html.match(/href="(https?:\/\/(?!www\.freightnet\.com|cdn\.freightnet)[^"]+)"[^>]*>\s*(?:<[^>]+>\s*)*Website/i)?.[1];

  return { name: name.slice(0, 200), country, website: website?.replace(/\/$/, ''), phones, address: address || undefined, sourceUrl: url };
}

function toRow(profile: FreightnetProfile): LeadDirectoryRow {
  return {
    source: 'freightnet', sourceKey: profile.sourceUrl, name: profile.name, country: profile.country,
    website: profile.website, emails: [], phones: profile.phones, address: profile.address,
    persons: [], sourceUrl: profile.sourceUrl,
  };
}

async function get(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export async function listFreightnetProfiles(): Promise<string[]> {
  const xml = await get(`${BASE}/sitemap_profile.xml`);
  return [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]!))].sort();
}

export async function fetchFreightnetProfiles(
  urls: string[],
  options: { previous?: Map<string, { hash: string }> } = {},
): Promise<{ rows: LeadDirectoryRow[]; failed: Array<{ url: string; error: string }>; pages: Array<{ country: string; status: string; rows: number; hash?: string }>; unchanged: number }> {
  const rows: LeadDirectoryRow[] = [];
  const failed: Array<{ url: string; error: string }> = [];
  const pages: Array<{ country: string; status: string; rows: number; hash?: string }> = [];
  const previous = options.previous ?? new Map<string, { hash: string }>();
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < urls.length) {
      const url = urls[cursor++]!;
      const key = url.split('/').pop() ?? url;
      try {
        const profile = parseFreightnetProfile(await get(url), url);
        if (!profile) { pages.push({ country: key, status: 'skipped', rows: 0 }); continue; }
        const row = toRow(profile);
        const hash = createHash('sha256').update(`v${FREIGHTNET_PARSER_VERSION}:${directoryContentHash(row)}`, 'utf8').digest('hex');
        if (previous.get(key)?.hash === hash) { pages.push({ country: key, status: 'unchanged', rows: 1, hash }); continue; }
        rows.push(row);
        pages.push({ country: key, status: 'changed', rows: 1, hash });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed.push({ url, error: message });
        pages.push({ country: key, status: 'failed', rows: 0 });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));
  return { rows, failed, pages, unchanged: pages.filter(page => page.status === 'unchanged').length };
}
