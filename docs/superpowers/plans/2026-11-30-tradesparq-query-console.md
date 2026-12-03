# 查询器：外贸公社接口接入方案

日期：2026-11-30
状态：已实现（服务端代理 + 桌面查询页），未打包、版本号未变更
适用范围：Prospector 桌面端「线索 → 查询器」

## 一、目标与边界

把侧栏「线索 → 查询器」从禁用入口变成可用的线索查询台，数据来自外贸公社开放 API。

第一版只做四件事：

1. 找买家：按产品 / 公司名 / 国家 / 行业搜买家名单。
2. 查企业：按公司名关键词查企业画像，拿到 `dig` 参数。
3. 挖联系人：用 `dig` + 域名挖员工级姓名、职位、邮箱、LinkedIn。
4. 补邮箱：按域名查邮箱和电话。

明确不做：

- 不做海关提单查询、趋势图、HS 分析（第二期）。
- 不做批量导出、后台翻页、定时抓取。
- 不把候选结果直接写客户表；用户点「保存为线索」后走现有导入管道（含冲突检测）。
- 不下发 API 密钥到桌面端；所有外贸公社请求都由中心代理。

## 二、架构

```
渲染端 LeadQueryPage
  → IPC leadSource:tradesparq-search
  → 主进程 lead-source.service（在线检查）
  → OnlineCrmAdapter.requestLive
  → 中心 POST /api/crm/lead-sources/tradesparq/search
  → 中心 lead-source.service（鉴权、限流、缓存、参数校验）
  → TradesparqApiClient（签名、超时、错误映射）
  → https://openapi.tradesparq.com/...
```

密钥只存在于中心进程环境变量，桌面端和日志都不出现。

## 三、契约（server/core/lead-source.ts，新建）

```ts
import { failure, success, type Result } from './crm';

export const LEAD_SOURCE_ROUTES = {
  tradesparq: '/api/crm/lead-sources/tradesparq/search',
} as const;

export const LEAD_SOURCE_LIMITS = {
  keywordMax: 100,
  countriesMax: 20,
  pageMax: 100,
  pageSizeDefault: 20,
  pageSizeMax: 100,
  digMax: 200,
  perUserPerMinute: 20,
  cacheTtlSeconds: 3600,
  cacheEntries: 200,
} as const;

export type TradesparqQuery =
  | { kind: 'buyers'; product?: string; company?: string; country?: string[]; industry?: string; page: number; pageSize: number }
  | { kind: 'company'; keyword: string }
  | { kind: 'contacts'; dig: string; keyword: string }
  | { kind: 'emails'; domain: string };

export interface TradesparqBuyer {
  id: string;
  company: string;
  country: string;
  countryCode: string;
  website: string;
  email: string;
  phone: string;
  contact: string;
  industry: string;
  employees: string;
  hsCode: string;
  sourceCategory: string;
}

export interface TradesparqCompanyProfile {
  name: string;
  legalName: string;
  address: string;
  industry: string;
  employees: string;
  website: string;
  email: string;
  phone: string;
  linkedin: string;
  founded: string;
  description: string;
}

export interface TradesparqContact {
  name: string;
  title: string;
  email: string;
  linkedin: string;
}

export type TradesparqAnswer =
  | { kind: 'buyers'; total: number; items: TradesparqBuyer[]; page: number; pageSize: number; cached: boolean; fetchedAt: string }
  | { kind: 'company'; dig: string; profiles: TradesparqCompanyProfile[]; cached: boolean; fetchedAt: string }
  | { kind: 'contacts'; items: TradesparqContact[]; cached: boolean; fetchedAt: string }
  | { kind: 'emails'; emails: Array<{ id: number; email: string }>; phones: string[]; searchedAt: string; cached: boolean; fetchedAt: string };

const COUNTRIES = /^[A-Za-z]{2}$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function optionalText(value: unknown, max: number): string | undefined | null {
  if (value === undefined || value === null || value === '') return undefined;
  return text(value, max);
}

function integer(value: unknown, min: number, max: number, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  return Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

/** Parse once on the center and return a normalized query; the client never invents defaults. */
export function parseTradesparqQuery(value: unknown): Result<TradesparqQuery> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('INVALID_INPUT', '查询参数无效');
  const input = value as Record<string, unknown>;
  if (input.kind === 'buyers') {
    const product = optionalText(input.product, LEAD_SOURCE_LIMITS.keywordMax);
    const company = optionalText(input.company, LEAD_SOURCE_LIMITS.keywordMax);
    const industry = optionalText(input.industry, LEAD_SOURCE_LIMITS.keywordMax);
    if (product === null || company === null || industry === null) return failure('INVALID_INPUT', '查询条件过长');
    let country: string[] | undefined;
    if (input.country !== undefined) {
      if (!Array.isArray(input.country) || input.country.length > LEAD_SOURCE_LIMITS.countriesMax) return failure('INVALID_INPUT', '国家数量过多');
      country = input.country.map(item => typeof item === 'string' ? item.trim().toUpperCase() : '');
      if (country.some(code => !COUNTRIES.test(code))) return failure('INVALID_INPUT', '国家代码格式无效');
    }
    if (!product && !company && !industry && !country?.length) return failure('INVALID_INPUT', '请至少填写一个查询条件');
    const page = integer(input.page, 1, LEAD_SOURCE_LIMITS.pageMax, 1);
    const pageSize = integer(input.pageSize, LEAD_SOURCE_LIMITS.pageSizeDefault, LEAD_SOURCE_LIMITS.pageSizeMax, LEAD_SOURCE_LIMITS.pageSizeDefault);
    if (page === null || pageSize === null) return failure('INVALID_INPUT', '分页参数无效');
    return success({ kind: 'buyers', product, company, country, industry, page, pageSize });
  }
  if (input.kind === 'company') {
    const keyword = text(input.keyword, LEAD_SOURCE_LIMITS.keywordMax);
    if (!keyword || keyword.length < 2) return failure('INVALID_INPUT', '请输入至少 2 个字符的公司名');
    return success({ kind: 'company', keyword });
  }
  if (input.kind === 'contacts') {
    const dig = text(input.dig, LEAD_SOURCE_LIMITS.digMax);
    const keyword = text(input.keyword, LEAD_SOURCE_LIMITS.keywordMax);
    if (!dig || !keyword) return failure('INVALID_INPUT', '缺少企业挖掘参数');
    return success({ kind: 'contacts', dig, keyword });
  }
  if (input.kind === 'emails') {
    const domain = text(input.domain, LEAD_SOURCE_LIMITS.keywordMax);
    if (!domain || !DOMAIN.test(domain)) return failure('INVALID_INPUT', '请输入有效域名，例如 example.com');
    return success({ kind: 'emails', domain: domain.toLowerCase() });
  }
  return failure('INVALID_INPUT', '不支持的查询类型');
}
```

## 四、服务端实现

### 4.1 外贸公社客户端 `server/adapters/tradesparq-client.ts`（新建）

```ts
import { createHash } from 'node:crypto';
import { failure, success, type Result } from '../core/crm';
import type {
  TradesparqBuyer, TradesparqCompanyProfile, TradesparqContact,
} from '../core/lead-source';

const BASE = 'https://openapi.tradesparq.com';
const TIMEOUT_MS = 15000;
const MAX_BODY_CHARS = 4 * 1024 * 1024;

export interface TradesparqClient {
  configured: boolean;
  buyers(input: { product?: string; company?: string; country?: string[]; industry?: string; page: number; pageSize: number }): Promise<Result<{ total: number; items: TradesparqBuyer[] }>>;
  company(keyword: string): Promise<Result<{ dig: string; profiles: TradesparqCompanyProfile[] }>>;
  contacts(dig: string, keyword: string): Promise<Result<TradesparqContact[]>>;
  emails(domain: string): Promise<Result<{ emails: Array<{ id: number; email: string }>; phones: string[]; searchedAt: string }>>;
}

export function tradesparqSignature(uid: string, secret: string, timestamp: number, payload: string): string {
  return createHash('md5').update(`${uid}${timestamp}${secret}${payload}`, 'utf8').digest('hex');
}

const str = (value: unknown): string => typeof value === 'string' ? value : '';
const num = (value: unknown): string => typeof value === 'number' ? String(value) : str(value);

export function createTradesparqClient(
  env: { uid?: string; secret?: string } = { uid: process.env.TRADESPARQ_API_UID, secret: process.env.TRADESPARQ_API_SECRET },
  fetchImpl: typeof fetch = fetch,
): TradesparqClient {
  const uid = env.uid?.trim() ?? '';
  const secret = env.secret?.trim() ?? '';
  const configured = uid.length > 0 && secret.length > 0;

  async function post(path: string, body: unknown): Promise<Result<Record<string, unknown>>> {
    if (!configured) return failure('UNAVAILABLE', '外贸公社查询服务未配置');
    const payload = JSON.stringify(body);
    const timestamp = Date.now();
    const headers = {
      'Content-Type': 'application/json',
      'X-API-UID': uid,
      'X-API-REQUEST-TIMESTAMP': String(timestamp),
      'X-API-REQUEST-SIGN': tradesparqSignature(uid, secret, timestamp, payload),
    };
    let response: Response;
    try {
      response = await fetchImpl(`${BASE}${path}`, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      // Network faults and timeouts are expected for a third-party API.
      return failure('UNAVAILABLE', error instanceof Error && error.name === 'TimeoutError' ? '外贸公社响应超时' : '无法连接外贸公社');
    }
    const raw = await response.text();
    if (raw.length > MAX_BODY_CHARS) return failure('UNAVAILABLE', '外贸公社返回内容过大');
    if (!response.ok) return failure('UNAVAILABLE', `外贸公社返回 ${response.status}`);
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return failure('UNAVAILABLE', '外贸公社返回格式异常');
      return success(parsed as Record<string, unknown>);
    } catch {
      // Upstream may return HTML error pages; never echo the body.
      return failure('UNAVAILABLE', '外贸公社返回非 JSON 内容');
    }
  }

  const upstreamError = (data: Record<string, unknown>): string | null => {
    const code = data.error_code ?? data.code;
    if (code === undefined || code === null || Number(code) === 0 || Number(code) === 200) return null;
    return str(data.error_message) || str(data.msg) || `外贸公社错误码 ${String(code)}`;
  };

  return {
    configured,
    async buyers(input) {
      const body: Record<string, unknown> = { pageIndex: input.page, pageSize: input.pageSize };
      if (input.product) body.product = input.product;
      if (input.company) body.company = input.company;
      if (input.industry) body.industry = input.industry;
      if (input.country?.length) body.country = input.country;
      const result = await post('/gbd/buyer/search', body);
      if (!result.ok) return result;
      const message = upstreamError(result.data);
      if (message) return failure('UNAVAILABLE', message);
      const data = (result.data.data ?? {}) as Record<string, unknown>;
      const rows = Array.isArray(data.data) ? data.data : [];
      const items = rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object').map(row => ({
        id: num(row.id),
        company: str(row.name),
        country: str(row.country),
        countryCode: str(row.countryCode),
        website: str(row.website),
        email: str(row.email),
        phone: str(row.tel),
        contact: str(row.contact),
        industry: str(row.industry) || str(row.industryEn),
        employees: str(row.empNum),
        hsCode: str(row.hsCode),
        sourceCategory: str(row.sourceCate),
      } satisfies TradesparqBuyer));
      return success({ total: Number(data.total) || items.length, items });
    },
    async company(keyword) {
      const result = await post('/tes/search/company', { keyword, refresh: false });
      if (!result.ok) return result;
      const message = upstreamError(result.data);
      if (message) return failure('UNAVAILABLE', message);
      const payload = (result.data.result ?? {}) as Record<string, unknown>;
      const rawProfiles = Array.isArray(payload.profiles) ? payload.profiles : payload.profiles ? [payload.profiles] : [];
      const profiles = rawProfiles.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object').map(row => ({
        name: str(row.name),
        legalName: str(row.legalName),
        address: str(row.address),
        industry: str(row.industry) || str(row['sub-industry']),
        employees: str(row.employees),
        website: str(row.website),
        email: str(row.email),
        phone: str(row.phone),
        linkedin: str(row.linkedin),
        founded: str(row.founded),
        description: str(row.description),
      } satisfies TradesparqCompanyProfile));
      return success({ dig: str(payload.dig), profiles });
    },
    async contacts(dig, keyword) {
      const result = await post('/tes/search/companyDig', { dig, keyword, refresh: false });
      if (!result.ok) return result;
      const message = upstreamError(result.data);
      if (message) return failure('UNAVAILABLE', message);
      const payload = (result.data.result ?? {}) as Record<string, unknown>;
      const rows = Array.isArray(payload.email) ? payload.email : [];
      const items: TradesparqContact[] = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const entry = row as Record<string, unknown>;
        const social = (entry.social ?? {}) as Record<string, unknown>;
        items.push({
          name: str(social.name),
          title: str(social.position),
          email: str(entry.email),
          linkedin: str(social.linkUrl),
        });
      }
      return success(items);
    },
    async emails(domain) {
      const result = await post('/tes/search/emails', { keyword: domain, refresh: false });
      if (!result.ok) return result;
      const message = upstreamError(result.data);
      if (message) return failure('UNAVAILABLE', message);
      const payload = (result.data.result ?? {}) as Record<string, unknown>;
      const rows = Array.isArray(payload.email) ? payload.email : [];
      const emails = rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
        .map(row => ({ id: Number(row.id) || 0, email: str(row.email) }))
        .filter(row => row.email);
      const contact = (payload.contact ?? {}) as Record<string, unknown>;
      const phones = Array.isArray(contact.phone) ? contact.phone.filter((value): value is string => typeof value === 'string') : [];
      return success({ emails, phones, searchedAt: str(payload.time) });
    },
  };
}
```

### 4.2 中心服务 `server/services/lead-source.ts`（新建）

```ts
import type { Identity } from '../core/auth';
import { failure, success, type Result } from '../core/crm';
import {
  LEAD_SOURCE_LIMITS, parseTradesparqQuery, type TradesparqAnswer,
} from '../core/lead-source';
import type { TradesparqClient } from '../adapters/tradesparq-client';

interface AuthPort { me(token: string): Promise<Result<Identity>> }
interface ClockPort { now(): number }
interface LogPort { write(level: 'INFO' | 'WARN' | 'ERROR', context: string, message: string): void }

export interface LeadSourceService {
  search(token: string, input: unknown): Promise<Result<TradesparqAnswer>>;
}

export function createLeadSourceService(deps: {
  auth: AuthPort; tradesparq: TradesparqClient; clock: ClockPort; log: LogPort;
  perUserPerMinute?: number; cacheTtlSeconds?: number;
}): LeadSourceService {
  const perUser = deps.perUserPerMinute ?? LEAD_SOURCE_LIMITS.perUserPerMinute;
  const ttlMs = (deps.cacheTtlSeconds ?? LEAD_SOURCE_LIMITS.cacheTtlSeconds) * 1000;
  const usage = new Map<string, number[]>();
  const cache = new Map<string, { at: number; value: TradesparqAnswer }>();

  const allowed = (userId: string): boolean => {
    const now = deps.clock.now();
    const recent = (usage.get(userId) ?? []).filter(at => now - at < 60_000);
    if (recent.length >= perUser) { usage.set(userId, recent); return false; }
    recent.push(now); usage.set(userId, recent); return true;
  };

  return {
    async search(token, input) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return failure('UNAUTHORIZED', '会话无效');
      const identity = await deps.auth.me(token);
      if (!identity.ok) return identity;
      if (!deps.tradesparq.configured) return failure('UNAVAILABLE', '外贸公社查询服务未配置');
      const parsed = parseTradesparqQuery(input);
      if (!parsed.ok) return parsed;
      const query = parsed.data;
      if (!allowed(identity.data.userId)) return failure('RATE_LIMITED', '查询过于频繁，请稍后再试');

      const key = JSON.stringify(query);
      const now = deps.clock.now();
      const hit = cache.get(key);
      if (hit && now - hit.at < ttlMs) return success({ ...hit.value, cached: true } as TradesparqAnswer);

      const started = now;
      let answer: Result<TradesparqAnswer>;
      if (query.kind === 'buyers') {
        const result = await deps.tradesparq.buyers(query);
        answer = result.ok
          ? success({ kind: 'buyers', total: result.data.total, items: result.data.items, page: query.page, pageSize: query.pageSize, cached: false, fetchedAt: new Date(now).toISOString() })
          : result;
      } else if (query.kind === 'company') {
        const result = await deps.tradesparq.company(query.keyword);
        answer = result.ok
          ? success({ kind: 'company', dig: result.data.dig, profiles: result.data.profiles, cached: false, fetchedAt: new Date(now).toISOString() })
          : result;
      } else if (query.kind === 'contacts') {
        const result = await deps.tradesparq.contacts(query.dig, query.keyword);
        answer = result.ok
          ? success({ kind: 'contacts', items: result.data, cached: false, fetchedAt: new Date(now).toISOString() })
          : result;
      } else {
        const result = await deps.tradesparq.emails(query.domain);
        answer = result.ok
          ? success({ kind: 'emails', emails: result.data.emails, phones: result.data.phones, searchedAt: result.data.searchedAt, cached: false, fetchedAt: new Date(now).toISOString() })
          : result;
      }

      const span = deps.clock.now() - started;
      if (answer.ok) {
        cache.set(key, { at: now, value: answer.data });
        while (cache.size > LEAD_SOURCE_LIMITS.cacheEntries) cache.delete(cache.keys().next().value as string);
        const size = answer.data.kind === 'buyers' ? answer.data.items.length
          : answer.data.kind === 'emails' ? answer.data.emails.length
          : answer.data.kind === 'contacts' ? answer.data.items.length : answer.data.profiles.length;
        deps.log.write('INFO', 'lead-source.tradesparq', `查询 kind=${query.kind} user=${identity.data.userId} ms=${span} size=${size}`);
      } else {
        deps.log.write('WARN', 'lead-source.tradesparq', `查询失败 kind=${query.kind} user=${identity.data.userId} ms=${span} code=${answer.error.code}`);
      }
      return answer;
    },
  };
}
```

### 4.3 中心路由 `server/transport/lead-source-http.ts`（新建）

```ts
import { failure } from '../core/crm';
import { LEAD_SOURCE_ROUTES } from '../core/lead-source';
import type { LeadSourceService } from '../services/lead-source';
import { body, send, type BrowserHandler } from './http';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/;

export function createLeadSourceHandler(service: LeadSourceService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== LEAD_SOURCE_ROUTES.tradesparq) { send(response, failure('NOT_FOUND', '查询接口不存在')); return; }
    if (request.method !== 'POST') { send(response, failure('INVALID_INPUT', '请使用 POST')); return; }
    const token = TOKEN.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    const input = await body(request, 16 * 1024);
    if (!input.ok) { send(response, input); return; }
    send(response, await service.search(token, input.data));
  };
}
```

### 4.4 接线 `server/online.ts`

在 import 区加：

```ts
import { createTradesparqClient } from './adapters/tradesparq-client';
import { createLeadSourceService } from './services/lead-source';
import { createLeadSourceHandler } from './transport/lead-source-http';
import { LEAD_SOURCE_ROUTES } from './core/lead-source';
```

在 `collaboration` 定义之前构造：

```ts
const leadSource = createLeadSourceHandler(createLeadSourceService({
  auth,
  tradesparq: createTradesparqClient(),
  clock: { now: () => Date.now() },
  log: serverLog,
}));
```

在 `collaboration` 内、`notifications/leads` 兜底之前：

```ts
if (route === LEAD_SOURCE_ROUTES.tradesparq) { await leadSource(request, response); return; }
```

## 五、桌面端实现

### 5.1 通道与契约

新建 `src/shared/lead-source.ts`：

```ts
export const LEAD_SOURCE_CHANNELS = {
  TRADESPARQ_SEARCH: 'leadSource:tradesparq-search',
} as const;

export type { TradesparqQuery, TradesparqAnswer, TradesparqBuyer, TradesparqCompanyProfile, TradesparqContact } from '../../server/core/lead-source';
export { LEAD_SOURCE_ROUTES, LEAD_SOURCE_LIMITS, parseTradesparqQuery } from '../../server/core/lead-source';
```

`src/main/contract.ts`：`PREFIX` 增加 `LEAD_SOURCE: "leadSource"`，`IPC` 增加：

```ts
LEAD_SOURCE: {
  TRADESPARQ_SEARCH: chan(PREFIX.LEAD_SOURCE, "tradesparq-search"),
},
```

preload 自动按 `IPC` 生成白名单，不需要改 preload。

### 5.2 主进程

`src/main/adapters/online-crm.adapter.ts` 类中新增（放在 `requestLive` 附近；需要 import `LEAD_SOURCE_ROUTES`）：

```ts
leadSourceSearch(input: import('../../shared/lead-source').TradesparqQuery) {
  if (!this.currentIdentity()) return Promise.resolve(failure('UNAUTHORIZED', '请登录中心账号'));
  if (!this.isOnline()) return Promise.resolve(failure('UNAVAILABLE', '查询器需要连接中心'));
  return this.requestLive<import('../../shared/lead-source').TradesparqAnswer>('POST', LEAD_SOURCE_ROUTES.tradesparq, input);
}
```

新建 `src/main/services/lead-source.service.ts`：

```ts
import type { Result } from '../../../server/core/crm';
import { parseTradesparqQuery, type TradesparqAnswer } from '../../shared/lead-source';

export function createLeadSourceService(client: { leadSourceSearch(input: unknown): Promise<Result<TradesparqAnswer>> }) {
  return {
    async search(input: unknown): Promise<Result<TradesparqAnswer>> {
      const parsed = parseTradesparqQuery(input);
      if (!parsed.ok) return parsed;
      return client.leadSourceSearch(parsed.data);
    },
  };
}
```

新建 `src/main/transport/lead-source.ipc.ts`：

```ts
import { ipcMain } from 'electron';
import { IPC } from '../contract';
import { Log } from '../logger';
import type { TradesparqAnswer } from '../../shared/lead-source';
import type { Result } from '../../../server/core/crm';

export function registerLeadSourceIpc(service: { search(input: unknown): Promise<Result<TradesparqAnswer>> }): void {
  ipcMain.removeHandler(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH);
  ipcMain.handle(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH, async (_event, input: unknown) => {
    try {
      return await service.search(input);
    } catch (error) {
      Log.error('lead-source.ipc', error instanceof Error ? error.message : String(error));
      return { ok: false, error: { code: 'UNAVAILABLE', message: '查询失败，请稍后重试' } };
    }
  });
}
```

`src/main/index.ts`：在 `registerOnlineCrmIPC()` 之后注册：

```ts
registerLeadSourceIpc(createLeadSourceService(getOnlineCrmAdapter()));
```

在 `online-crm.ipc.ts` 增加 `export function getOnlineCrmAdapter(){ return adapter; }`。

### 5.3 渲染端页面

路由：`src/renderer/router.tsx` 增加 `/leads/query`，组件 `LeadQueryPage`，并加入 `routeTree.addChildren([...])`。

侧栏：`Sidebar.tsx` 的 `leadsMenuItems` 把「查询器」改为 `disabled: false`，点击跳 `/leads/query`。

页面 `src/renderer/pages/leads/LeadQueryPage.tsx` 的结构：

- 左侧 300px 固定栏：`Segmented` 三档「找买家 / 查企业 / 补邮箱」；下方对应表单；底部主按钮「搜索」。
- 找买家表单：产品词、公司名、国家（`Select mode="multiple"`，输入两位代码回车；常用国家 US/DE/GB/FR/IT/ES/NL/AU/CA/JP/KR/BR/MX/AE/SA/IN/VN/TH/ID/PL）、行业。
- 查企业表单：公司名关键词。
- 补邮箱表单：域名。
- 右侧：结果区；查询中 `Skeleton`；错误单条 `Alert`。
- 找买家结果：`Table` 列 `公司 / 国家 / 行业 / 邮箱 / 电话 / 联系人 / 员工数 / 网站`，服务端分页（total 来自接口），点击行打开 `Drawer` 显示全部字段与「保存为线索」。
- 查企业结果：企业卡片（名称、法定名、地址、行业、员工数、网站、邮箱、电话、LinkedIn），页头按钮「挖掘联系人」；点击后以 `kind:'contacts'` 再查，`Table` 显示 `姓名 / 职位 / 邮箱 / LinkedIn`，行尾「保存为线索」。
- 补邮箱结果：邮箱列表（可复制）+ 电话列表。
- 空状态只有一行「没有找到匹配结果」，不写功能说明。

保存为线索：

```ts
const row: ImportRow = {
  customerKey: `tq_${company.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '').slice(0, 60)}_${countryCode || 'NA'}`,
  companyName: company,
  email,
  name: contactName,
  title,
  phone,
  website,
  country: countryCode,
  sourceLevel1: '外贸公社',
  sourceLevel2: '买家查询',
  remark: `外贸公社买家查询 ${new Date().toISOString().slice(0, 10)}`,
  rawRow: { tradesparqId: id },
};
const receipt = await window.api.invoke(ONLINE_CHANNELS.IMPORT, {
  source: 'tradesparq', sourceDetail: '买家查询', companyMatching: true,
  idempotencyKey: crypto.randomUUID(), rows: [row],
});
```

结果映射：`created` → 「已加入我的线索」；`duplicate` → 「客户已存在」；`restricted_conflict` → 「已在其他范围存在，请到客户页处理」；其余显示 `message`。

并发：同一时刻只允许一个在途查询；切换模式清空上一次结果；按钮 `loading`。

### 5.4 样式 `src/renderer/pages/leads/leads-query.css`（新建）

- 两栏：`display:grid; grid-template-columns:300px minmax(0,1fr); gap:16px; min-height:100%;`
- 颜色只用 `--workspace-*` 变量，强调色 `#0f766e`。
- 左栏表单纵向排列，字段间距 12px；表格 13px；卡片圆角 8px。
- 窄窗口（<1100px）左栏收窄到 260px，不隐藏。

## 六、配置与部署

中心进程环境变量：

```
TRADESPARQ_API_UID=...
TRADESPARQ_API_SECRET=...
```

- 密钥只写入中心运行环境，不写仓库、不下发桌面端、不进日志。
- 外贸公社后台需把中心服务器出口 IP 加入白名单（或 `0.0.0.0`）。
- 未配置时搜索返回「外贸公社查询服务未配置」，界面只显示这一句。

## 七、测试

- `tests/unit/lead-source-contract.test.ts`：`parseTradesparqQuery` 合法/非法各 6 例；国家码规范化；域名校验。
- `tests/unit/tradesparq-client.test.ts`：签名固定值；买家/企业/邮箱样例响应映射；上游错误码映射。
- `tests/unit/lead-source-service.test.ts`：鉴权失败、未配置、限流第 21 次、缓存命中。
- `tests/integration/lead-query-renderer.test.tsx`：三档切换、搜索参数、结果渲染、保存调用。
- 回归：`npm run typecheck`、`npm run check`。

## 八、验收

1. 中心配好密钥并启动，桌面端登录。
2. 线索 → 查询器可进入，三档可切换。
3. 产品 + 国家能出买家列表，翻页正常。
4. 公司名能出企业画像并挖出联系人邮箱。
5. 域名能查出邮箱和电话。
6. 任一结果能保存为线索，客户页可见；重复保存提示已存在。
7. 中心日志出现 `lead-source.tradesparq` 记录，无密钥、无完整客户资料。

## 九、实现分工

- 代理 A（服务端）：`server/core/lead-source.ts`、`server/adapters/tradesparq-client.ts`、`server/services/lead-source.ts`、`server/transport/lead-source-http.ts`、`server/online.ts` 接线、`tests/unit/lead-source-*.test.ts`。
- 代理 B（桌面与页面）：`src/shared/lead-source.ts`、`src/main/contract.ts`、`src/main/services/lead-source.service.ts`、`src/main/transport/lead-source.ipc.ts`、`src/main/transport/online-crm.ipc.ts`（仅导出 adapter）、`src/main/index.ts`、`src/main/adapters/online-crm.adapter.ts`、`src/renderer/router.tsx`、`src/renderer/components/layout/Sidebar.tsx`、`src/renderer/pages/leads/LeadQueryPage.tsx`、`src/renderer/pages/leads/leads-query.css`、`tests/integration/lead-query-renderer.test.tsx`。

两边写集不重叠；B 以第三节契约为唯一类型来源，不得改字段名。

## 十、界面定稿（2026-11-30 复盘）

首版按 5.3 实现为“左侧表单 + 右侧表格”，被验收指出缺少数据预览、排版不像完整产品。最终界面改为 Apollo 式三栏工作台，5.3 中关于 Segmented、Drawer 和单一结果区的描述以本节为准：

- 顶栏：`查询器` 标题 + `找买家 / 查企业 / 补邮箱` 页签 + 右侧搜索框；买家页签的搜索框是产品词，企业/邮箱页签分别是公司名和域名。
- 左栏（仅买家）：总量 / 本页 / 已选统计，公司名、国家、行业筛选和清空入口。
- 中栏：结果总数与筛选标签，多选后出现批量保存；买家表为公司头像+名称+域名、联系人、邮箱、国家、行业、预览；企业表为公司、地址、行业、员工数、邮箱、预览；分页由服务端返回。
- 右栏：固定预览面板，头部公司标识与国家/规模标签，`数据预览` 页签内是可编辑表单（公司名、国家代码、员工数、联系人、职位、邮箱、电话、网站、备注），底部固定取消/保存；企业预览另有 `联系人` 页签，挖掘后逐条“填入”表单；买家预览提供“查企业”跳转。
- 视觉：强调色 `#0f766e`，表格 13px，行 hover 与选中态，操作列固定在右侧；窄窗口收窄筛选和预览，不隐藏功能。
- 第二次复盘（2026-11-30）：首版三栏仍被指出信息量不足。补入 Apollo 的视图栏（全部买家、筛选计数、搜索、本页排序、列设置）、可折叠筛选卡（产品与行业/地点/公司，条件计数）、行内三键操作（预览/查企业/保存）、默认显示的员工数与列设置，以及预览头部的国家/规模/行业/HS 标签。外贸公社买家接口新增 `other` 关键词参数，用于邮箱、电话、地址、联系人搜索。

## 十一、能力补齐（2026-11-30）

- 国家聚合：新增 `kind: buyerCountries`，中心转调 `/gbd/buyer/country/aggs`，把 `{name,docCount,key}` 映射成 `{code,name,count}`；查询器加载时请求一次，国家筛选优先显示真实国家名和数量，失败回退内置国家表。
- 字段补全：买家增加 `address/fax/established/product/productEn/countryEn`，列设置可开“地址/产品”；企业画像增加 `revenue/category/headquarters/tags/keyPeople`，预览底部按只读事实展示。
- 邮箱写回：补邮箱结果每行增加「补到联系人」，弹窗按姓名/公司/邮箱搜索中心联系人（`online:contact-list`），选中后读取 `contactVersion` 并调用 `online:contact-update` 覆盖邮箱；权限和版本冲突由中心判定。
- 验证：typecheck、37 项定向测试（契约 19、上游客户端 10、查询页 8）、架构检查、Electron 构建通过。

## 十二、密钥边界收口（2026-11-30）

- 确认外贸公社密钥只在中心，桌面端只发中心代理请求；新增 `client-third-party-key` 架构检查，禁止 `src/` 出现外贸公社密钥名和上游地址。
- 按用户决定删除 Exa/Tavily 联网检索整条链路：搜索函数、密钥项、市场调研 Agent 工具、公司背调 Agent 工具、批量背调、联系人详情背调卡、相关测试与文档入口全部移除；`start_batch_task` 只保留开发信草稿和邮件总结两种。
