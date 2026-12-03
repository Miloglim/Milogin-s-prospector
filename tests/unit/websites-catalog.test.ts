import { describe, expect, it } from 'vitest';
import {
  WEBSITE_CATALOG,
  WEBSITE_CATEGORIES,
  WEBSITE_CATEGORY_LABELS,
  searchWebsites,
  websiteById,
  type WebsiteCategory,
  type WebsiteEntry,
} from '../../src/shared/websites';

const ids = (entries: WebsiteEntry[]): string[] => entries.map(entry => entry.id);

describe('website catalog', () => {
  it('has unique kebab-case ids', () => {
    const seen = new Set<string>();
    for (const entry of WEBSITE_CATALOG) {
      expect(entry.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(seen.has(entry.id)).toBe(false);
      seen.add(entry.id);
    }
  });

  it('uses only declared categories with Chinese labels', () => {
    const declared = new Set<string>(WEBSITE_CATEGORIES);
    for (const entry of WEBSITE_CATALOG) {
      expect(declared.has(entry.category)).toBe(true);
      expect(WEBSITE_CATEGORY_LABELS[entry.category as WebsiteCategory]).toBeTruthy();
    }
    expect(WEBSITE_CATEGORY_LABELS).toEqual({
      'customer-leads': '客户线索',
      communication: '沟通',
      'freight-agents': '货代与代理',
      'carriers-ports': '船司与港口',
      'trade-platforms': '外贸平台',
      'search-research': '搜索与背调',
      'customs-compliance': '关务与合规',
    });
    expect(Object.keys(WEBSITE_CATEGORY_LABELS)).toEqual([...WEBSITE_CATEGORIES]);
    for (const category of WEBSITE_CATEGORIES) {
      expect(searchWebsites(WEBSITE_CATALOG, '', category).length, category).toBeGreaterThan(0);
    }
  });

  it('keeps every catalog URL on https', () => {
    for (const entry of WEBSITE_CATALOG) {
      expect(new URL(entry.url).protocol).toBe('https:');
    }
  });

  it('contains the required entries and featured flags', () => {
    for (const id of ['waimao', 'tradesparq', 'wca', 'jctrans', 'freightnet', 'linkedin', 'facebook', 'whatsapp', 'apify']) {
      expect(websiteById(id), id).toBeDefined();
    }
    expect(websiteById('waimao')).toMatchObject({
      name: '网易外贸通',
      url: 'https://waimao.office.163.com/',
      featured: true,
    });
    expect(websiteById('tradesparq')).toMatchObject({
      name: '外贸公社',
      url: 'https://www.tradesparq.com/cn',
      featured: true,
    });
    expect(websiteById('wca')?.url).toBe('https://www.wcaworld.com/');
    expect(websiteById('jctrans')?.url).toBe('https://www.jctrans.com/');
    expect(websiteById('freightnet')?.url).toBe('https://www.freightnet.com/');
    expect(websiteById('whatsapp')).toMatchObject({
      name: 'WhatsApp Web',
      url: 'https://web.whatsapp.com/',
      category: 'communication',
      featured: true,
    });
  });

  it('resolves ids case-insensitively and rejects unknown or blank ids', () => {
    expect(websiteById('  WCA  ')?.id).toBe('wca');
    expect(websiteById('no-such-site')).toBeUndefined();
    expect(websiteById('')).toBeUndefined();
  });

  it('searches Chinese names, aliases, and domains', () => {
    expect(ids(searchWebsites(WEBSITE_CATALOG, '外贸'))).toEqual(expect.arrayContaining(['waimao', 'tradesparq']));
    expect(ids(searchWebsites(WEBSITE_CATALOG, '领英'))).toContain('linkedin');
    expect(ids(searchWebsites(WEBSITE_CATALOG, 'MSK'))).toContain('maersk');
    expect(ids(searchWebsites(WEBSITE_CATALOG, 'wcaworld'))).toEqual(['wca']);
    expect(ids(searchWebsites(WEBSITE_CATALOG, 'jctrans'))).toEqual(['jctrans']);
    expect(ids(searchWebsites(WEBSITE_CATALOG, 'WhatsApp'))).toEqual(['whatsapp']);
    expect(ids(searchWebsites(WEBSITE_CATALOG, '瓦次艾普'))).toEqual(['whatsapp']);
  });

  it('normalizes NFKC before matching query and entry text', () => {
    expect(ids(searchWebsites(WEBSITE_CATALOG, 'ＷＣＡ'))).toContain('wca');
    const fullWidth: WebsiteEntry = {
      id: 'full-width',
      name: 'ＡＢＣ 平台',
      aliases: [],
      url: 'https://example.com/',
      category: 'search-research',
    };
    expect(ids(searchWebsites([fullWidth], 'ABC'))).toEqual(['full-width']);
  });

  it('filters an empty query by category', () => {
    const customs = searchWebsites(WEBSITE_CATALOG, '', 'customs-compliance');
    expect(customs.length).toBeGreaterThan(0);
    expect(customs.every(entry => entry.category === 'customs-compliance')).toBe(true);
  });

  it('returns no matches for unrelated words and trims surrounding whitespace', () => {
    expect(searchWebsites(WEBSITE_CATALOG, 'no-such-site-xyz')).toEqual([]);
    expect(ids(searchWebsites(WEBSITE_CATALOG, '  wca  '))).toContain('wca');
  });
});
