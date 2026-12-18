import { app, safeStorage } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { WebsiteLoginCredentialStatus } from '../../shared/website-login-autofill';
import { Log } from '../logger';

const STORE_VERSION = 1;
const FILE_PREFIX = 'website-login-';
const FILE_SUFFIX = '.enc';
const FILE_HASH_LENGTH = 32;
const USERNAME_MAX_LENGTH = 200;
const PASSWORD_MAX_LENGTH = 512;

export interface StoredLoginEntry {
  host: string;
  username: string;
  password: string;
  updatedAt: string;
}

interface StoredLoginFile {
  version: number;
  entries: Record<string, StoredLoginEntry>;
}

export interface WebsiteLoginCredentialInput {
  siteId: string;
  host: string;
  username: string;
  password: string;
}

function secureStorageAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  } catch {
    // Older Electron builds or unusual Linux backends fail closed.
    return false;
  }
}

function fileFor(identityKey: string): string {
  const digest = createHash('sha256').update(identityKey).digest('hex').slice(0, FILE_HASH_LENGTH);
  return join(app.getPath('userData'), `${FILE_PREFIX}${digest}${FILE_SUFFIX}`);
}

function emptyStore(): StoredLoginFile {
  return { version: STORE_VERSION, entries: {} };
}

function readStore(identityKey: string): StoredLoginFile {
  const file = fileFor(identityKey);
  if (!existsSync(file)) return emptyStore();
  if (!secureStorageAvailable()) {
    Log.warn('website-login', '系统安全存储不可用，已保存的登录信息无法读取');
    return emptyStore();
  }
  try {
    const parsed = JSON.parse(safeStorage.decryptString(readFileSync(file))) as Partial<StoredLoginFile>;
    if (parsed.version !== STORE_VERSION || !parsed.entries || typeof parsed.entries !== 'object') {
      return emptyStore();
    }
    return { version: STORE_VERSION, entries: parsed.entries as Record<string, StoredLoginEntry> };
  } catch {
    // Never log decrypted values; a corrupt file simply behaves as "not saved".
    Log.warn('website-login', '登录信息文件无法解密，已按未保存处理');
    return emptyStore();
  }
}

function writeStore(identityKey: string, store: StoredLoginFile): void {
  if (!secureStorageAvailable()) throw new Error('系统安全存储不可用，无法保存登录信息');
  const target = fileFor(identityKey);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(store)), { mode: 0o600 });
  renameSync(temporary, target);
}

export function readWebsiteLoginCredential(
  identityKey: string,
  siteId: string,
): StoredLoginEntry | null {
  try {
    const entry = readStore(identityKey).entries[siteId];
    if (!entry
      || typeof entry.username !== 'string'
      || typeof entry.password !== 'string'
      || !entry.password
      || entry.username.length > USERNAME_MAX_LENGTH
      || entry.password.length > PASSWORD_MAX_LENGTH) {
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export function websiteLoginCredentialStatus(
  identityKey: string,
  siteId: string,
): WebsiteLoginCredentialStatus {
  try {
    const entry = readStore(identityKey).entries[siteId];
    if (!entry) return { siteId, saved: false };
    return {
      siteId,
      saved: true,
      host: entry.host,
      username: entry.username,
      updatedAt: entry.updatedAt,
    };
  } catch {
    return { siteId, saved: false };
  }
}

export function saveWebsiteLoginCredential(
  identityKey: string,
  input: WebsiteLoginCredentialInput,
): WebsiteLoginCredentialStatus {
  const username = input.username.trim();
  const password = input.password;
  if (!input.siteId || !input.host) throw new Error('登录信息缺少站点');
  if (!username || username.length > USERNAME_MAX_LENGTH) throw new Error('账号长度无效');
  if (!password || password.length > PASSWORD_MAX_LENGTH) throw new Error('密码长度无效');
  const store = readStore(identityKey);
  store.entries[input.siteId] = {
    host: input.host,
    username,
    password,
    updatedAt: new Date().toISOString(),
  };
  writeStore(identityKey, store);
  return websiteLoginCredentialStatus(identityKey, input.siteId);
}

export function clearWebsiteLoginCredential(identityKey: string, siteId: string): void {
  const store = readStore(identityKey);
  if (!store.entries[siteId]) return;
  delete store.entries[siteId];
  if (Object.keys(store.entries).length === 0) {
    rmSync(fileFor(identityKey), { force: true });
    return;
  }
  writeStore(identityKey, store);
}
