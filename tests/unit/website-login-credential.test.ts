import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electron = vi.hoisted(() => ({ dir: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => electron.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'dpapi',
    encryptString: (value: string) => Buffer.from(Buffer.from(value, 'utf8').toString('base64'), 'utf8'),
    decryptString: (value: Buffer) => Buffer.from(String(value), 'base64').toString('utf8'),
  },
}));

import {
  clearWebsiteLoginCredential,
  readWebsiteLoginCredential,
  saveWebsiteLoginCredential,
  websiteLoginCredentialStatus,
} from '../../src/main/adapters/website-login-credential.adapter';

describe('website login credential store', () => {
  beforeEach(() => {
    electron.dir = mkdtempSync(join(tmpdir(), 'prospector-login-'));
  });

  it('saves, reports and clears one site credential', () => {
    const identity = 'https://center.example|user-1';
    const saved = saveWebsiteLoginCredential(identity, {
      siteId: 'waimao',
      host: 'waimao.office.163.com',
      username: 'sales@example.com',
      password: 'secret-value',
    });
    expect(saved).toMatchObject({ siteId: 'waimao', saved: true, username: 'sales@example.com' });
    expect(readWebsiteLoginCredential(identity, 'waimao')).toMatchObject({
      host: 'waimao.office.163.com',
      username: 'sales@example.com',
      password: 'secret-value',
    });
    clearWebsiteLoginCredential(identity, 'waimao');
    expect(websiteLoginCredentialStatus(identity, 'waimao')).toEqual({ siteId: 'waimao', saved: false });
    expect(readWebsiteLoginCredential(identity, 'waimao')).toBeNull();
  });

  it('isolates credentials by center account', () => {
    saveWebsiteLoginCredential('https://center.example|user-1', {
      siteId: 'waimao', host: 'waimao.office.163.com', username: 'a@example.com', password: 'one',
    });
    expect(websiteLoginCredentialStatus('https://center.example|user-2', 'waimao').saved).toBe(false);
  });

  it('does not write the password in plain text', () => {
    const identity = 'https://center.example|user-1';
    saveWebsiteLoginCredential(identity, {
      siteId: 'waimao', host: 'waimao.office.163.com', username: 'a@example.com', password: 'plain-secret',
    });
    const files = readdirSync(electron.dir);
    const raw = files.map(name => readFileSync(join(electron.dir, name), 'utf8')).join('\n');
    expect(raw).not.toContain('plain-secret');
    rmSync(electron.dir, { recursive: true, force: true });
  });
});
