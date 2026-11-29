import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('../../src/main/adapters/website-browser.adapter.ts', import.meta.url),
  'utf8',
);

describe('website browser runtime boundary', () => {
  it('does not expose page inspection, debugging, or certificate bypass hooks', () => {
    for (const forbidden of [
      'executeJavaScript',
      'capturePage',
      'debugger.attach',
      'remote-debugging-port',
      'webSecurity: false',
      'ignore-certificate-errors',
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it('keeps the embedded view isolated and without an application preload', () => {
    expect(source).toContain('sandbox: true');
    expect(source).toContain('contextIsolation: true');
    expect(source).toContain('nodeIntegration: false');
    expect(source).not.toContain('preload:');
  });
});
