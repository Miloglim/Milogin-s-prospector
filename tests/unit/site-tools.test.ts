import { describe, expect, it } from 'vitest';
import { SITE_TOOLS, siteToolFor } from '../../src/shared/site-tools';
import { websiteById } from '../../src/shared/websites';

describe('site tools', () => {
  it('registers the waimao contact parser against a real catalog site', () => {
    expect(siteToolFor('waimao')).toMatchObject({
      id: 'contact-parser',
      siteId: 'waimao',
      label: '客户线索整理',
    });
    expect(websiteById('waimao')).toBeDefined();
  });

  it('keeps one tool per site and ignores sites without custom tools', () => {
    expect(new Set(SITE_TOOLS.map(tool => tool.siteId)).size).toBe(SITE_TOOLS.length);
    expect(siteToolFor('linkedin')).toBeUndefined();
    expect(siteToolFor('')).toBeUndefined();
  });
});
