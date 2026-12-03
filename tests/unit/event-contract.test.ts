import { describe, expect, it } from 'vitest';
import { EVENTS } from '../../src/main/events';
import { INBOX_EVENTS } from '../../src/shared/inbox';
import { WEBSITE_BROWSER_EVENT } from '../../src/shared/websites';

describe('renderer event contract', () => {
  it('keeps every inbox event in the preload allowlist source', () => {
    expect(Object.values(EVENTS)).toEqual(expect.arrayContaining(Object.values(INBOX_EVENTS)));
  });

  it('keeps website browser state in the preload allowlist source', () => {
    expect(EVENTS.WEBSITE_BROWSER_STATE).toBe(WEBSITE_BROWSER_EVENT);
    expect(Object.values(EVENTS)).toContain(WEBSITE_BROWSER_EVENT);
  });

  it('keeps the website contacts push in the preload allowlist source', () => {
    expect(EVENTS.WEBSITE_BROWSER_CONTACTS).toBe('websiteBrowser:contacts');
    expect(Object.values(EVENTS)).toContain('websiteBrowser:contacts');
  });
});
