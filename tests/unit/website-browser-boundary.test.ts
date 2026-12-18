import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('../../src/main/adapters/website-browser.adapter.ts', import.meta.url),
  'utf8',
);

describe('website browser runtime boundary', () => {
  it('does not expose page inspection, debugging, or certificate bypass hooks', () => {
    for (const forbidden of [
      'capturePage',
      'debugger.attach',
      'remote-debugging-port',
      'webSecurity: false',
      'ignore-certificate-errors',
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it('runs only the fixed contact capture script in the embedded view', () => {
    expect(source.split('executeJavaScript').length - 1).toBe(1);
    expect(source).toContain('executeJavaScript(script, true)');
    expect(source).toContain('WAIMAO_CONTACT_CAPTURE_SCRIPT');
    expect(source).toContain('WAIMAO_CONTACT_PROBE_SCRIPT');
  });

  it('keeps the embedded view isolated and without an application preload', () => {
    expect(source).toContain('sandbox: true');
    expect(source).toContain('contextIsolation: true');
    expect(source).toContain('nodeIntegration: false');
    expect(source).not.toContain('preload:');
  });

  it('keeps cookies in a persistent partition scoped to the signed-in account', () => {
    expect(source).toContain("const PARTITION_PREFIX = 'persist:prospector-website-browser-'");
    expect(source).toContain("createHash('sha256').update(identityKey)");
  });

  it('applies ctrl+wheel zoom inside the embedded page', () => {
    expect(source).toContain("contents.on('zoom-changed'");
    expect(source).toContain("contents.on('before-input-event'");
    expect(source).toContain('nextZoomLevel');
  });

  it('keeps zoom user-controlled instead of reactively fitting page layout', () => {
    expect(source).not.toContain('enablePreferredSizeMode');
    expect(source).not.toContain("contents.on('preferred-size-changed'");
    expect(source).not.toContain('applyPreferredFit');
    expect(source).not.toContain('setZoomFactor');
  });
});
