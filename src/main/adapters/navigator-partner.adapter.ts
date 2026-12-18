import { app, safeStorage } from 'electron';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { Log } from '../logger';
import { currentCenterAccessToken } from '../services/center-identity.service';
import { normalizeNavigatorOrigin } from '../config';
import { API_ROUTES } from '../../../server/core/auth';
import { readConfiguredCenterBase } from './center-endpoint.adapter';
import { navigatorBaseUrl } from './navigator-auth.adapter';

const REQUEST_TIMEOUT_MS = 20_000;
const QUOTE_SEARCH_TIMEOUT_MS = 120_000;
const PARTNER_SECRET_PREFIX = 'nav_sec_';
const file = () => path.join(app.getPath('userData'), 'navigator-partner.enc');
let epoch = 0;

async function readStoredKey(): Promise<{ base: string; key: string } | null> {
  try {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') return null;
    const value = JSON.parse(safeStorage.decryptString(await fs.readFile(file()))) as { base?: unknown; key?: unknown };
    return typeof value.base === 'string' && typeof value.key === 'string' && value.key.startsWith(PARTNER_SECRET_PREFIX)
      ? { base: value.base, key: value.key }
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') Log.warn('navigator.partner', '无法读取接口凭证，请重新获取');
    return null;
  }
}

async function validKey(base: string, key: string): Promise<boolean> {
  try {
    const response = await fetch(`${base}/api/partner/v1/rates?limit=1`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    // 校验失败按未配置处理；查询主链会返回真实网络错误，不能在这里打印或回显密钥。
    return false;
  }
}

async function loadKey(base: string): Promise<string | null> {
  const stored = await readStoredKey();
  if (!stored) return null;
  if (stored.base === base) return stored.key;
  // 旧域名只允许在规范化到同一 Navigator 后迁移；迁移前先用当前 API 验证，避免把凭证发送到无关地址。
  if (normalizeNavigatorOrigin(stored.base) !== base || !(await validKey(base, stored.key))) return null;
  await saveKey(base, stored.key);
  Log.info('navigator.partner', 'Partner API 凭证已迁移到当前 Navigator 地址');
  return stored.key;
}

async function saveKey(base: string, key: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new Error('系统安全存储不可用，无法保存 Navigator 接口凭证');
  }
  const target = file();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp`;
  await fs.writeFile(temporary, safeStorage.encryptString(JSON.stringify({ base, key })), { mode: 0o600 });
  await fs.rename(temporary, target);
  epoch++;
}

async function externalKey(base: string): Promise<string | null> {
  const direct = String(process.env.NAVIGATOR_API_TOKEN || '').trim();
  let key = direct.startsWith(PARTNER_SECRET_PREFIX) ? direct : '';
  if (!key && process.env.NAVIGATOR_TOKEN_FILE) {
    try { key = (await fs.readFile(process.env.NAVIGATOR_TOKEN_FILE, 'utf8')).trim(); }
    catch { /* Missing optional credential files fall through to center provisioning. */ }
  }
  if (!key.startsWith(PARTNER_SECRET_PREFIX) || !(await validKey(base, key))) return null;
  await saveKey(base, key);
  Log.info('navigator.partner', '已从受保护的本地配置导入 Partner API 凭证');
  return key;
}

export async function clearNavigatorPartnerKey(): Promise<void> {
  try { await fs.rm(file(), { force: true }); } finally { epoch++; }
}

export function navigatorPartnerEpoch(): number { return epoch; }

export async function navigatorPartnerStatus(): Promise<{ configured: boolean; baseUrl: string | null }> {
  try {
    const base = navigatorBaseUrl();
    return { configured: !!(await loadKey(base)), baseUrl: base };
  } catch {
    return { configured: false, baseUrl: null };
  }
}

export async function saveNavigatorPartnerKey(key: string): Promise<string> {
  const trimmed = key.trim();
  if (!trimmed.startsWith(PARTNER_SECRET_PREFIX)) throw new Error('请填写 Navigator 接口凭证（nav_sec_ 开头）');
  const base = navigatorBaseUrl();
  if (!(await validKey(base, trimmed))) throw new Error('Navigator 接口凭证无效、已撤销或接口不可达');
  await saveKey(base, trimmed);
  return base;
}

export async function ensureNavigatorPartnerKey(): Promise<string> {
  const base = navigatorBaseUrl();
  const existing = await loadKey(base);
  if (existing) return existing;
  const external = await externalKey(base);
  if (external) return external;
  const centerToken = currentCenterAccessToken();
  if (!centerToken) throw new Error('请先登录中心账号，再获取 Navigator 接口凭证');
  const centerBase = readConfiguredCenterBase().replace(/\/$/,'');
  const exchange = async (endpoint: string) => {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${centerToken}` },
      redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null) as { ok?: boolean; data?: { secret?: unknown }; error?: string | { message?: unknown } } | null;
    const error = typeof payload?.error === 'string' ? payload.error : typeof payload?.error?.message === 'string' ? payload.error.message : '';
    return { response, payload, error };
  };
  let result: Awaited<ReturnType<typeof exchange>> | null = null;
  try {
    result = await exchange(`${centerBase}${API_ROUTES.navigatorPartnerKey}`);
  } catch (error) {
    Log.warn('navigator.partner', `中心代理申请凭证失败，尝试直连 Navigator: ${error instanceof Error ? error.message : String(error)}`);
  }
  // The desktop already reaches this Navigator origin for rate/image queries. If the
  // center's configured upstream is stale, exchange the same center token directly.
  if (!result || result.response.status >= 500) {
    try {
      result = await exchange(`${base}/api/prospector/partner-key`);
    } catch (error) {
      Log.warn('navigator.partner', `直连 Navigator 申请凭证失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!result) throw new Error('Navigator 服务暂不可用');
  const { response, payload, error } = result;
  if (!response.ok || !payload?.ok) throw new Error(error || 'Navigator 接口凭证获取失败，请在账号页手动创建');
  const secret = typeof payload.data?.secret === 'string' ? payload.data.secret : '';
  if (!secret.startsWith(PARTNER_SECRET_PREFIX)) throw new Error('Navigator 返回的接口凭证无效');
  await saveKey(base, secret);
  Log.info('navigator.partner', '已自动获取 Prospector 专用接口凭证');
  return secret;
}

function partnerQuery(filters: Record<string, unknown>) {
  const params = new URLSearchParams();
  const value = (key: string) => filters[key] == null ? '' : String(filters[key]);
  if (value('pol')) params.set('origin', value('pol'));
  if (value('pod')) params.set('destination', value('pod'));
  if (value('container')) params.set('container_type', value('container'));
  params.set('limit', value('limit') || '20');
  if (value('offset')) params.set('cursor', value('offset'));
  params.set('sort', 'price');
  params.set('direction', 'asc');
  return params;
}

export async function queryNavigatorPartnerRows(filters: Record<string, unknown>, queryId: string): Promise<{ ok: boolean; data?: { rows: Record<string, unknown>[]; total: number }; error?: string }> {
  const base = navigatorBaseUrl();
  let key = await ensureNavigatorPartnerKey();
  const request = async () => fetch(`${base}/api/partner/v1/rates?${partnerQuery(filters)}`, {
    headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let response = await request();
  if (response.status === 401 || response.status === 403) {
    await clearNavigatorPartnerKey();
    key = await ensureNavigatorPartnerKey();
    response = await request();
  }
  const payload = await response.json().catch(() => null) as { ok?: boolean; data?: { items?: unknown[]; total?: unknown }; error?: string } | null;
  if (!response.ok || !payload?.ok || !Array.isArray(payload.data?.items)) return { ok: false, error: payload?.error || 'Navigator 接口查询失败' };
  const rows = payload.data.items.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)).map(item => {
    const source = item.source && typeof item.source === 'object' && !Array.isArray(item.source)
      ? item.source as Record<string, unknown> : {};
    return {
      content_key: item.rate_id, pol: item.origin, pod: item.destination, pod_raw: item.destination,
      carrier: item.carrier, container_type: item.container_type, price_usd: item.price,
      currency: item.currency, valid_from: item.valid_from, valid_to: item.valid_to, etd: item.etd,
      route: item.trade_lane, free_days: item.free_days, remark: source.remark ?? item.remark,
      source_group: source.group ?? item.source_group, sender: item.sender,
      message_time: source.message_time ?? item.message_time, message_text: source.message_text,
      image_url: source.image_url ?? item.image_url, validity_raw: source.validity_raw ?? item.validity_raw,
      dead_freight: item.dead_freight, dead_freight_currency: item.dead_freight_currency,
      status: item.lifecycle_status === 'active' ? '当前生效' : item.lifecycle_status,
    };
  });
  Log.debug('navigator.partner', `接口查价 query=${queryId} rows=${rows.length}`);
  return { ok: true, data: { rows, total: Number(payload.data.total) || rows.length } };
}

export async function fetchNavigatorPartnerSourceImage(reference: string): Promise<{ ok: boolean; data?: string; error?: string }> {
  const raw = String(reference || '').trim();
  if (!raw) return { ok: false, error: '来源图片引用为空' };
  const base = navigatorBaseUrl();
  let relative = raw;
  if (/^https?:\/\//i.test(raw)) {
    try { relative = new URL(raw).pathname; }
    catch { return { ok: false, error: '来源图片地址无效' }; }
  }
  const path = relative.startsWith('/api/partner/v1/source-images/')
    ? relative
    : `/api/partner/v1/source-images/${encodeURIComponent(relative)}`;
  let key = await ensureNavigatorPartnerKey();
  const request = async () => fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let response = await request();
  if (response.status === 401 || response.status === 403) {
    await clearNavigatorPartnerKey();
    key = await ensureNavigatorPartnerKey();
    response = await request();
  }
  const payload = await response.json().catch(() => null) as { ok?: boolean; data?: { data_url?: unknown }; error?: string } | null;
  const data = typeof payload?.data?.data_url === 'string' ? payload.data.data_url : '';
  if (!response.ok || !payload?.ok || !/^data:image\//.test(data)) {
    return { ok: false, error: payload?.error || '来源图片读取失败' };
  }
  return { ok: true, data };
}

export async function searchNavigatorPartnerQuotes(input: Record<string, unknown>, queryId: string): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  const base = navigatorBaseUrl();
  let key = await ensureNavigatorPartnerKey();
  const request = async () => fetch(`${base}/api/partner/v1/quote-search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, query_id: queryId }),
    redirect: 'error',
    signal: AbortSignal.timeout(QUOTE_SEARCH_TIMEOUT_MS),
  });
  let response = await request();
  if (response.status === 401 || response.status === 403) {
    await clearNavigatorPartnerKey();
    key = await ensureNavigatorPartnerKey();
    response = await request();
  }
  const payload = await response.json().catch(() => null) as { ok?: boolean; data?: unknown; error?: string } | null;
  if (!response.ok || !payload?.ok || !payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
    return { ok: false, error: payload?.error || 'Navigator 查价失败' };
  }
  Log.debug('navigator.partner', `完整查价 query=${queryId}`);
  return { ok: true, data: payload.data as Record<string, unknown> };
}
