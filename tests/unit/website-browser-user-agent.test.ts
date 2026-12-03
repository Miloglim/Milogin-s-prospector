import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  session: {},
  WebContentsView: class {},
}));

import { websiteBrowserUserAgent } from '../../src/main/adapters/website-browser.adapter';

describe('website browser user agent', () => {
  it('builds a standard desktop Chrome UA from the major version', () => {
    const ua = websiteBrowserUserAgent('131.0.6778.85');

    expect(ua).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    );
    expect(ua).not.toContain('Electron');
    expect(ua.toLowerCase()).not.toContain('prospector');
    expect(ua.toLowerCase()).not.toContain('milogin');
  });

  it('keeps the standard Chrome UA shape for any numeric major', () => {
    expect(websiteBrowserUserAgent('126.0.6478.0')).toMatch(
      /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/126\.0\.0\.0 Safari\/537\.36$/,
    );
  });

  it('falls back to 131 when the chrome version is missing or malformed', () => {
    expect(websiteBrowserUserAgent('')).toContain('Chrome/131.0.0.0 Safari/537.36');
    expect(websiteBrowserUserAgent('not-a-version')).toContain('Chrome/131.0.0.0 Safari/537.36');
  });
});
