import { describe, expect, it } from 'vitest';
import {
  WEBSITE_BROWSER_CHANNELS,
  WEBSITE_BROWSER_EVENT,
  displayWebsiteUrl,
  isHttpNavigationUrl,
  isSafeExternalUrl,
  normalizeWebsiteBrowserBounds,
} from '../../src/shared/websites';

describe('website browser url policy', () => {
  it('allows only http and https for top-level navigation', () => {
    expect(isHttpNavigationUrl('https://example.com/path?x=1')).toBe(true);
    expect(isHttpNavigationUrl('http://example.com')).toBe(true);
    expect(isHttpNavigationUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpNavigationUrl('file:///C:/secret.txt')).toBe(false);
    expect(isHttpNavigationUrl('data:text/html,hi')).toBe(false);
    expect(isHttpNavigationUrl('ftp://example.com/file')).toBe(false);
    expect(isHttpNavigationUrl('not a url')).toBe(false);
    expect(isHttpNavigationUrl('')).toBe(false);
  });

  it('treats only credential-free https as safe for external handoff', () => {
    expect(isSafeExternalUrl('https://example.com/x?y=1')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(false);
    expect(isSafeExternalUrl('https://user@example.com')).toBe(false);
    expect(isSafeExternalUrl('https://user:pass@example.com')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
  });

  it('strips query and hash from the displayed address', () => {
    expect(displayWebsiteUrl('https://example.com/a/b?token=secret#frag')).toBe('https://example.com/a/b');
    expect(displayWebsiteUrl('https://example.com')).toBe('https://example.com/');
    expect(displayWebsiteUrl('nonsense')).toBe('');
  });
});

describe('website browser bounds', () => {
  it('rounds to integers and clamps inside the viewport', () => {
    expect(normalizeWebsiteBrowserBounds({ x: -8, y: 10.6, width: 2000, height: 90.4 }, 1280, 800))
      .toEqual({ x: 0, y: 11, width: 1280, height: 90 });
    expect(normalizeWebsiteBrowserBounds(undefined, 1024, 720))
      .toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(normalizeWebsiteBrowserBounds({ x: 1000.4, y: 700.6, width: 500, height: 50 }, 1024, 720))
      .toEqual({ x: 524, y: 670, width: 500, height: 50 });
  });

  it('never returns fractional or out-of-range numbers', () => {
    const bounds = normalizeWebsiteBrowserBounds(
      { x: Number.NaN, y: -12.2, width: Number.POSITIVE_INFINITY, height: 42.7 },
      960,
      540,
    );
    expect(bounds).toEqual({ x: 0, y: 0, width: 0, height: 43 });
    for (const value of Object.values(bounds)) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('website browser channels', () => {
  it('use the websiteBrowser prefix and the state event name', () => {
    expect(WEBSITE_BROWSER_CHANNELS).toEqual({
      open: 'websiteBrowser:open',
      activateTab: 'websiteBrowser:activateTab',
      closeTab: 'websiteBrowser:closeTab',
      setBounds: 'websiteBrowser:setBounds',
      setVisible: 'websiteBrowser:setVisible',
      command: 'websiteBrowser:command',
      readContacts: 'websiteBrowser:readContacts',
      startContactWatch: 'websiteBrowser:startContactWatch',
      stopContactWatch: 'websiteBrowser:stopContactWatch',
      close: 'websiteBrowser:close',
      openExternal: 'websiteBrowser:openExternal',
      loginStatus: 'websiteBrowser:loginStatus',
      saveLogin: 'websiteBrowser:saveLogin',
      clearLogin: 'websiteBrowser:clearLogin',
    });
    for (const channel of Object.values(WEBSITE_BROWSER_CHANNELS)) {
      expect(channel.startsWith('websiteBrowser:')).toBe(true);
    }
    expect(WEBSITE_BROWSER_EVENT).toBe('websiteBrowser:state');
  });
});
