import { createHash } from 'node:crypto';
import { failure, success, type Result } from './crm';

export const LEAD_DIRECTORY_LIMITS = {
  name: 300,
  email: 120,
  emails: 100,
  phone: 60,
  phones: 50,
  person: 120,
  title: 120,
  persons: 50,
  address: 1000,
  website: 300,
  batch: 5000,
} as const;

export interface LeadDirectoryPerson {
  name: string;
  title: string;
}

/** One directory member as stored in the public lead pool. */
export interface LeadDirectoryRow {
  source: string;
  sourceKey: string;
  name: string;
  country: string;
  website?: string;
  emails: string[];
  phones: string[];
  address?: string;
  persons: LeadDirectoryPerson[];
  section?: string;
  sourceUrl?: string;
  lane?: string;
}

const trim = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export function directoryNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim().replace(/\s+/g, ' ');
}

/**
 * Directory companies keep the same 32-hex id shape as tradesparq hits so the
 * existing candidate/contact paths accept them without schema changes.
 */
export function directoryComId(source: string, country: string, name: string, branch = 0): string {
  const base = `${source}|${country.toUpperCase()}|${directoryNameKey(name)}`;
  return createHash('md5').update(branch > 0 ? `${base}|branch:${branch}` : base, 'utf8').digest('hex');
}

/** Stable hash of the fields a directory row contributes; used to skip unchanged writes. */
export function directoryContentHash(row: LeadDirectoryRow): string {
  return createHash('md5').update(JSON.stringify([
    row.name, row.country, row.website ?? '', [...row.emails].sort(), [...row.phones].sort(),
    row.address ?? '', row.persons.map(person => `${person.name}|${person.title}`), row.section ?? '', row.sourceUrl ?? '', row.lane ?? '',
  ]), 'utf8').digest('hex');
}

/** Split countries into deterministic daily shards so one run only touches 1/N of the directory. */
export function shardCountries(countries: string[], shardDays: number, cursor: number): { picked: string[]; nextCursor: number } {
  if (shardDays <= 1 || countries.length === 0) return { picked: countries, nextCursor: 0 };
  const size = Math.ceil(countries.length / shardDays);
  const start = (cursor * size) % countries.length;
  const picked = [...countries.slice(start, start + size), ...countries.slice(0, Math.max(0, start + size - countries.length))];
  return { picked, nextCursor: (cursor + 1) % shardDays };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmails(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  for (const value of values) {
    const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (email && email.length <= LEAD_DIRECTORY_LIMITS.email && EMAIL.test(email)) seen.add(email);
    if (seen.size >= LEAD_DIRECTORY_LIMITS.emails) break;
  }
  return [...seen];
}

export function normalizePhones(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  for (const value of values) {
    const phone = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, LEAD_DIRECTORY_LIMITS.phone) : '';
    if (phone && phone.replace(/\D/g, '').length >= 5) seen.add(phone);
    if (seen.size >= LEAD_DIRECTORY_LIMITS.phones) break;
  }
  return [...seen];
}

/** Only http(s) urls survive; a bare domain gets https:// prefixed. */
export function normalizeWebsite(value: unknown): string | undefined {
  const raw = trim(value, LEAD_DIRECTORY_LIMITS.website);
  if (!raw) return undefined;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (!url.hostname.includes('.')) return undefined;
    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

export function normalizePersons(values: unknown): LeadDirectoryPerson[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const list: LeadDirectoryPerson[] = [];
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const person = value as Record<string, unknown>;
    const name = trim(person.name, LEAD_DIRECTORY_LIMITS.person);
    if (!name) continue;
    const title = trim(person.title, LEAD_DIRECTORY_LIMITS.title);
    const key = `${name}|${title}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ name, title });
    if (list.length >= LEAD_DIRECTORY_LIMITS.persons) break;
  }
  return list;
}

export function sanitizeDirectoryRow(value: unknown): Result<LeadDirectoryRow> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('INVALID_INPUT', '名录记录格式无效');
  const input = value as Record<string, unknown>;
  const source = trim(input.source, 40) || 'directory';
  const name = trim(input.name, LEAD_DIRECTORY_LIMITS.name);
  const country = trim(input.country, 8).toUpperCase();
  if (!name) return failure('INVALID_INPUT', '名录记录缺少公司名');
  if (!/^[A-Z]{2}$/.test(country)) return failure('INVALID_INPUT', '名录记录国家无效');
  const emails = normalizeEmails(input.emails);
  const phones = normalizePhones(input.phones);
  const sourceKey = trim(input.sourceKey, 120) || directoryComId(source, country, name);
  return success({
    source,
    sourceKey,
    name,
    country,
    website: normalizeWebsite(input.website),
    emails,
    phones,
    address: trim(input.address, LEAD_DIRECTORY_LIMITS.address) || undefined,
    persons: normalizePersons(input.persons),
    section: trim(input.section, 60) || undefined,
    sourceUrl: trim(input.sourceUrl, 300) || undefined,
  });
}
