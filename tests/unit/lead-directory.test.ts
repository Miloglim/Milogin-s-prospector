import { describe, expect, it } from 'vitest';
import {
  directoryComId, directoryNameKey, normalizeEmails, normalizePersons, normalizePhones,
  normalizeWebsite, sanitizeDirectoryRow,
} from '../../server/core/lead-directory';

describe('lead directory contract', () => {
  it('builds a stable 32-hex id from source, country and normalized name', () => {
    const first = directoryComId('fiata', 'nl', 'FENEX - NETHERLANDS ASSOCIATION');
    expect(first).toMatch(/^[a-f0-9]{32}$/);
    expect(directoryComId('fiata', 'NL', '  fenex - netherlands association ')).toBe(first);
    expect(directoryComId('fiata', 'de', 'FENEX - NETHERLANDS ASSOCIATION')).not.toBe(first);
  });

  it('normalizes names the same way the pool dedupe key does', () => {
    expect(directoryNameKey('A.I.G. SHIPPING  L.L.C')).toBe('a i g shipping l l c');
  });

  it('keeps only usable emails and dedupes case-insensitively', () => {
    expect(normalizeEmails(['Sales@Example.com', 'sales@example.com', 'bad', '', 'ops@example.com'])).toEqual(['sales@example.com', 'ops@example.com']);
  });

  it('drops junk phones and keeps country formats', () => {
    expect(normalizePhones(['+84 28 3943 3045', '123', '  ', '+84   28 3943 3045'])).toEqual(['+84 28 3943 3045']);
  });

  it('accepts bare domains and rejects non-http schemes', () => {
    expect(normalizeWebsite('www.fenex.nl/')).toBe('https://www.fenex.nl');
    expect(normalizeWebsite('ftp://example.com')).toBeUndefined();
    expect(normalizeWebsite('not a domain')).toBeUndefined();
  });

  it('dedupes persons by name and title', () => {
    expect(normalizePersons([{ name: 'Jochem Sprenger', title: 'Manager' }, { name: 'Jochem Sprenger', title: 'Manager' }, { name: 'Vat Cuno', title: 'President' }, { name: '' }]))
      .toEqual([{ name: 'Jochem Sprenger', title: 'Manager' }, { name: 'Vat Cuno', title: 'President' }]);
  });

  it('rejects rows without company name or with an invalid country', () => {
    expect(sanitizeDirectoryRow({ name: '', country: 'NL' }).ok).toBe(false);
    expect(sanitizeDirectoryRow({ name: 'ACME', country: 'Netherlands' }).ok).toBe(false);
    expect(sanitizeDirectoryRow({ name: 'ACME', country: 'nl' }).ok).toBe(true);
  });

  it('sanitizes a full member row', () => {
    const result = sanitizeDirectoryRow({
      source: 'fiata', name: 'FENEX', country: 'nl',
      emails: ['secretariaat@fenex.nl'], phones: ['+31 88 456 7400'],
      website: 'http://www.fenex.nl', address: 'Postbus 3008', persons: [{ name: 'Jochem Sprenger', title: 'Manager' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({ source: 'fiata', country: 'NL', website: 'http://www.fenex.nl', emails: ['secretariaat@fenex.nl'] });
    expect(result.data.persons).toHaveLength(1);
    expect(result.data.sourceKey).toMatch(/^[a-f0-9]{32}$/);
  });
});
