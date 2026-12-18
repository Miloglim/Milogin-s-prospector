import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import {
  displayWebsiteUrl,
  isHttpNavigationUrl,
  normalizeWebsiteBrowserBounds,
  websiteById,
  WEBSITE_MAX_TABS,
  type WebsiteBrowserBounds,
  type WebsiteBrowserCommand,
  type WebsiteBrowserResult,
  type WebsiteBrowserState,
  type WebsiteBrowserContactsPayload,
  type WebsiteTab,
} from '../../shared/websites';
import {
  CAPTURE_SITE_IDS,
  WAIMAO_CONTACT_CAPTURE_SCRIPT,
  WAIMAO_CONTACT_PROBE_SCRIPT,
  isCaptureAllowedHost,
  type CapturedContactList,
  type ContactCaptureSignal,
} from '../../shared/website-contact-capture';
import {
  buildWebsiteLoginFillScript,
  isLoginAllowedHost,
  isLoginAutofillSite,
  parseWebsiteLoginCapture,
  parseWebsiteLoginFillOutcome,
  WEBSITE_LOGIN_CAPTURE_SCRIPT,
  type WebsiteLoginCredentialStatus,
} from '../../shared/website-login-autofill';
import {
  clearWebsiteLoginCredential,
  readWebsiteLoginCredential,
  saveWebsiteLoginCredential,
  websiteLoginCredentialStatus,
} from './website-login-credential.adapter';
import { Log } from '../logger';

const PARTITION_PREFIX = 'persist:prospector-website-browser-';
const ABORTED_ERROR_CODE = -3;
const UNKNOWN_HOST = 'unknown';
const DEFAULT_CHROME_MAJOR = '131';
const CAPTURE_TIMEOUT_MS = 8_000;
const LOGIN_CAPTURE_TIMEOUT_MS = 5_000;
const LOGIN_AUTOFILL_MAX_ATTEMPTS = 3;
const LOGIN_AUTOFILL_RETRY_MS = 1_200;
const WEBSITE_BROWSER_BORDER_RADIUS = 8;
export const CAPTURE_WATCH_INTERVAL_MS = 6_000;
export const WEBSITE_TABS_FILE = 'website-tabs.json';
export const WEBSITE_TABS_VERSION = 1;
export const WEBSITE_TABS_SAVE_DEBOUNCE_MS = 500;

export type WebsiteZoomDirection = 'in' | 'out' | 'reset';

export const WEBSITE_BROWSER_ZOOM_STEP = 0.5;
export const WEBSITE_BROWSER_ZOOM_MIN = -3;
export const WEBSITE_BROWSER_ZOOM_MAX = 5;
export const WEBSITE_BROWSER_ZOOM_DEFAULT = -0.5;

export function isBrowserPermissionAllowed(permission: string, requestingUrl: string): boolean {
  if (permission !== 'notifications') return false;
  try {
    const parsed = new URL(requestingUrl);
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    return hostname === 'web.whatsapp.com' || hostname.endsWith('.whatsapp.com');
  } catch {
    // Untrusted or incomplete permission details must fail closed.
    return false;
  }
}

const CAPTURE_SKELETON_TOP = 3;
const CAPTURE_SKELETON_ANCESTORS = 6;
const CAPTURE_SKELETON_MAX = 4_000;
const CAPTURE_SKELETON_ID_MAX = 40;
const CAPTURE_SKELETON_CLASS_MAX = 120;
const CAPTURE_SKELETON_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ZOOM_IN_KEYS = new Set(['=', '+', 'Add']);
const ZOOM_OUT_KEYS = new Set(['-', 'Subtract']);

type CaptureMode = 'rows' | 'line-window' | 'paragraphs' | 'none';

interface CaptureStats {
  emailTotal: number;
  containerEmails: number;
  rowCandidates: number;
  blocks: number;
  mode: CaptureMode;
  error?: string;
  skeleton?: unknown;
}

export interface CaptureSkeletonNode {
  tagName?: string;
  id?: string | null;
  className?: unknown;
  children?: { readonly length?: number } | null;
  innerText?: string | null;
  textContent?: string | null;
  parentElement?: CaptureSkeletonNode | null;
}

export interface CaptureSkeletonDocument {
  querySelectorAll(selector: string): ArrayLike<CaptureSkeletonNode>;
}

interface WebsiteZoomKeyInput {
  type?: string;
  key?: string;
  control?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export type WebsiteCaptureErrorCode = 'NOT_SUPPORTED' | 'VIEW_NOT_READY' | 'CAPTURE_FAILED';

export class WebsiteCaptureError extends Error {
  readonly code: WebsiteCaptureErrorCode;

  constructor(code: WebsiteCaptureErrorCode, message: string) {
    super(message);
    this.name = 'WebsiteCaptureError';
    this.code = code;
  }
}

export interface WebsiteBrowserControllerOptions {
  getWindow(): BrowserWindow | null;
  getIdentityKey(): string | null;
  /** Base data directory for the signed-in account. Omit to disable tab persistence. */
  getStorageDir?(): string | null;
  onState(state: WebsiteBrowserState): void;
  onContacts?(payload: WebsiteBrowserContactsPayload): void;
}

interface WebsiteTabEntry {
  id: string;
  siteId: string;
  view: WebContentsView;
  title: string;
  url: string;
  homeUrl: string;
  loaded: boolean;
  navigationFailed: boolean;
  zoomLevel: number;
  pendingLoad: boolean;
  lastContactSignature: string;
  loginAutofillAttempts: number;
  loginAutofillTimer: ReturnType<typeof setTimeout> | null;
}

interface PersistedWebsiteTabs {
  version: number;
  tabs: WebsiteTab[];
  activeTabId: string | null;
}

function ok<T>(data: T): WebsiteBrowserResult<T> {
  return { ok: true, data };
}

function fail(code: Extract<WebsiteBrowserResult, { ok: false }>['error']['code'], message: string): WebsiteBrowserResult<never> {
  return { ok: false, error: { code, message } };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function blockedHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname || parsed.protocol.replace(':', '') || UNKNOWN_HOST;
  } catch {
    return UNKNOWN_HOST;
  }
}

/** 标准桌面 Chrome UA，避免第三方站点把 Electron 识别为自动化客户端。 */
export function websiteBrowserUserAgent(chromeVersion: string): string {
  const major = (String(chromeVersion ?? '').split('.')[0] ?? '').trim();
  const resolved = /^\d+$/.test(major) ? major : DEFAULT_CHROME_MAJOR;
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${resolved}.0.0.0 Safari/537.36`;
}

function urlHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 简单可注册域：末两段。够用于同站弹窗判断，不引入第三方库。 */
function registrableDomain(host: string): string {
  const labels = host.split('.').filter(Boolean);
  return labels.length <= 2 ? labels.join('.') : labels.slice(-2).join('.');
}

function isSameSiteHost(host: string, currentHost: string): boolean {
  if (!host || !currentHost) return false;
  if (host === currentHost) return true;
  const baseDomain = registrableDomain(currentHost);
  return !!baseDomain && host.endsWith(`.${baseDomain}`);
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function captureStats(value: unknown): CaptureStats {
  const item = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const raw = item.stats !== null && typeof item.stats === 'object' && !Array.isArray(item.stats) ? item.stats as Record<string, unknown> : {};
  const mode = raw.mode;
  return {
    emailTotal: finiteCount(raw.emailTotal),
    containerEmails: finiteCount(raw.containerEmails),
    rowCandidates: finiteCount(raw.rowCandidates),
    blocks: finiteCount(raw.blocks),
    mode: mode === 'rows' || mode === 'line-window' || mode === 'paragraphs' || mode === 'none' ? mode : 'none',
    error: typeof raw.error === 'string' && raw.error ? raw.error : typeof item.error === 'string' && item.error ? item.error : undefined,
    skeleton: raw.skeleton,
  };
}

function capturedContactList(value: unknown): CapturedContactList | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.text !== 'string'
    || typeof item.company !== 'string'
    || typeof item.url !== 'string'
    || typeof item.count !== 'number'
    || !Number.isFinite(item.count)
  ) return null;
  return { text: item.text, company: item.company, url: item.url, count: item.count, stats: captureStats(value) };
}

function contactCaptureSignal(value: unknown): ContactCaptureSignal {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { signature: '', count: 0, company: '' };
  }
  const item = value as Record<string, unknown>;
  return {
    signature: typeof item.signature === 'string' ? item.signature : '',
    count: finiteCount(item.count),
    company: typeof item.company === 'string' ? item.company : '',
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function skeletonText(element: CaptureSkeletonNode): string {
  if (typeof element.innerText === 'string') return element.innerText;
  return typeof element.textContent === 'string' ? element.textContent : '';
}

function skeletonEmailCount(text: string): number {
  const matches = text.match(CAPTURE_SKELETON_EMAIL);
  return matches ? matches.length : 0;
}

function skeletonClassName(element: CaptureSkeletonNode): string {
  return element.className == null ? '' : clip(String(element.className), CAPTURE_SKELETON_CLASS_MAX);
}

function skeletonLineCount(text: string): number {
  let lines = 0;
  for (const line of text.split('\n')) {
    if (line.trim()) lines += 1;
  }
  return lines;
}

function skeletonNode(element: CaptureSkeletonNode, text: string, emails: number): Record<string, unknown> {
  return {
    tagName: String(element.tagName ?? '').toLowerCase(),
    id: clip(String(element.id ?? ''), CAPTURE_SKELETON_ID_MAX),
    className: skeletonClassName(element),
    children: element.children && typeof element.children.length === 'number' ? element.children.length : 0,
    lines: skeletonLineCount(text),
    emails,
  };
}

function skeletonAncestors(element: CaptureSkeletonNode): Array<Record<string, unknown>> {
  const ancestors: Array<Record<string, unknown>> = [];
  let parent = element.parentElement ?? null;
  while (parent && ancestors.length < CAPTURE_SKELETON_ANCESTORS) {
    ancestors.push({
      tagName: String(parent.tagName ?? '').toLowerCase(),
      className: skeletonClassName(parent),
      emails: skeletonEmailCount(skeletonText(parent)),
    });
    parent = parent.parentElement ?? null;
  }
  return ancestors;
}

/** Structure-only page skeleton for offline diagnosis. Never returns page text. */
export function describeCaptureSkeleton(document: CaptureSkeletonDocument): string {
  let elements: CaptureSkeletonNode[];
  try {
    elements = Array.from(document.querySelectorAll('*'));
  } catch {
    return '{"elements":[]}';
  }
  const ranked = elements
    .map(element => {
      const text = skeletonText(element);
      return { element, text, emails: skeletonEmailCount(text) };
    })
    .filter(entry => entry.emails > 0)
    .sort((left, right) => right.emails - left.emails)
    .slice(0, CAPTURE_SKELETON_TOP);
  return clip(JSON.stringify({
    elements: ranked.map(entry => ({
      element: skeletonNode(entry.element, entry.text, entry.emails),
      ancestors: skeletonAncestors(entry.element),
    })),
  }), CAPTURE_SKELETON_MAX);
}

function captureSkeletonLine(value: unknown, stats: CaptureStats): string {
  const item = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const skeleton = item.skeleton ?? stats.skeleton;
  if (skeleton !== undefined && skeleton !== null) {
    const text = typeof skeleton === 'string' ? skeleton : JSON.stringify(skeleton);
    return clip(`capture-skeleton ${text}`, CAPTURE_SKELETON_MAX);
  }
  return clip(`capture-skeleton ${JSON.stringify({
    source: 'stats-only',
    stats: {
      emailTotal: stats.emailTotal,
      containerEmails: stats.containerEmails,
      rowCandidates: stats.rowCandidates,
      blocks: stats.blocks,
      mode: stats.mode,
      error: stats.error ?? null,
    },
  })}`, CAPTURE_SKELETON_MAX);
}

export function nextZoomLevel(current: number, direction: WebsiteZoomDirection): number {
  if (direction !== 'in' && direction !== 'out' && direction !== 'reset') return current;
  if (direction === 'reset') return WEBSITE_BROWSER_ZOOM_DEFAULT;
  const base = Number.isFinite(current) ? current : WEBSITE_BROWSER_ZOOM_DEFAULT;
  const next = base + (direction === 'in' ? WEBSITE_BROWSER_ZOOM_STEP : -WEBSITE_BROWSER_ZOOM_STEP);
  return Math.min(WEBSITE_BROWSER_ZOOM_MAX, Math.max(WEBSITE_BROWSER_ZOOM_MIN, next));
}

export function zoomDirectionForKey(input: WebsiteZoomKeyInput): WebsiteZoomDirection | null {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return null;
  const key = input.key ?? '';
  if (key === '0') return 'reset';
  if (ZOOM_IN_KEYS.has(key)) return 'in';
  if (ZOOM_OUT_KEYS.has(key)) return 'out';
  return null;
}

export class WebsiteBrowserController {
  private readonly dependencies: WebsiteBrowserControllerOptions;
  private readonly tabs = new Map<string, WebsiteTabEntry>();
  private activeTabId: string | null = null;
  private window: BrowserWindow | null = null;
  private detachWindowListeners: (() => void) | null = null;
  private identityKey: string | null = null;
  private desiredVisible = false;
  private lastBounds: WebsiteBrowserBounds | null = null;
  private readonly configuredPartitions = new Set<string>();
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private watchSiteId = '';
  private watchEnabled = false;
  private watchToken = 0;
  private captureInFlight = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingRestore: PersistedWebsiteTabs | null = null;
  private state: WebsiteBrowserState = {
    siteId: '',
    status: 'loading',
    title: '',
    displayUrl: '',
    canGoBack: false,
    canGoForward: false,
    revision: 0,
    tabs: [],
    activeTabId: null,
    maxTabs: WEBSITE_MAX_TABS,
  };

  constructor(dependencies: WebsiteBrowserControllerOptions) {
    this.dependencies = dependencies;
  }

  open(siteId: string, bounds: Partial<WebsiteBrowserBounds> | null | undefined): WebsiteBrowserResult<WebsiteBrowserState> {
    try {
      if (typeof siteId !== 'string' || !siteId.trim()) {
        return fail('INVALID_INPUT', '网站标识无效');
      }
      const site = websiteById(siteId);
      if (!site) return fail('UNKNOWN_SITE', '网站不在目录中');

      const win = this.currentWindow();
      if (!win || win.isDestroyed()) return fail('NOT_AVAILABLE', '主窗口尚未就绪');

      const identityKey = this.dependencies.getIdentityKey();
      if (!identityKey) return fail('UNAUTHORIZED', '请先登录后再打开网站');
      if (identityKey !== this.identityKey) {
        const changed = this.handleIdentityChanged(identityKey);
        if (!changed.ok) return changed;
      }
      this.ensureRestored(win);
      this.ensureRestoredFromDisk(win);

      const browserSession = this.ensureSession(identityKey);
      const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
      const normalized = normalizeWebsiteBrowserBounds(bounds, maxWidth, maxHeight);
      this.lastBounds = normalized;

      const existing = this.findTabBySiteId(site.id);
      if (existing) {
        this.activateTabInternal(existing.id, { loadIfPending: true, bounds: normalized });
        if (existing.navigationFailed) {
          this.beginLoading(existing, site.url);
          void this.loadSiteUrl(existing, site.url);
        }
        return ok({ ...this.state });
      }

      if (this.tabs.size >= WEBSITE_MAX_TABS) {
        return fail('TAB_LIMIT', `最多同时打开 ${WEBSITE_MAX_TABS} 个标签页`);
      }

      const tab = this.createTab(win, browserSession, site.id, site.name, site.url, normalized);
      this.activateTabInternal(tab.id, { bounds: normalized });
      this.beginLoading(tab, site.url);
      void this.loadSiteUrl(tab, site.url);
      this.syncVisibility();
      this.schedulePersist();
      return ok({ ...this.state });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '打开网站失败'));
      return fail('INTERNAL', '打开网站失败');
    }
  }

  activateTab(tabId: string): WebsiteBrowserResult<WebsiteBrowserState> {
    try {
      if (typeof tabId !== 'string' || !tabId.trim()) return fail('INVALID_INPUT', '标签标识无效');
      if (!this.tabs.has(tabId)) return fail('NOT_OPEN', '标签不存在');
      this.activateTabInternal(tabId, { loadIfPending: true });
      return ok({ ...this.state });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '切换网站标签失败'));
      return fail('INTERNAL', '切换网站标签失败');
    }
  }

  closeTab(tabId: string): WebsiteBrowserResult<WebsiteBrowserState> {
    try {
      if (typeof tabId !== 'string' || !tabId.trim()) return fail('INVALID_INPUT', '标签标识无效');
      const tab = this.tabs.get(tabId);
      if (!tab) return fail('NOT_OPEN', '标签不存在');
      const wasActive = this.activeTabId === tabId;
      const neighbor = wasActive ? this.neighborTabId(tabId) : null;
      this.destroyTab(tab);

      if (wasActive) {
        if (!neighbor || !this.tabs.has(neighbor)) {
          this.activeTabId = null;
          this.resetClosedState();
        } else {
          this.activateTabInternal(neighbor, { loadIfPending: true });
        }
      } else {
        this.publish({});
      }
      if (this.tabs.size === 0) this.flushPersist();
      else this.schedulePersist();
      return ok({ ...this.state });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '关闭网站标签失败'));
      return fail('INTERNAL', '关闭网站标签失败');
    }
  }

  setBounds(bounds: Partial<WebsiteBrowserBounds> | null | undefined): WebsiteBrowserResult<WebsiteBrowserBounds> {
    try {
      const view = this.activeView();
      if (!view || view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      const win = this.currentWindow();
      if (!win || win.isDestroyed()) return fail('NOT_AVAILABLE', '主窗口尚未就绪');
      const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
      const normalized = normalizeWebsiteBrowserBounds(bounds, maxWidth, maxHeight);
      this.lastBounds = normalized;
      view.setBounds(normalized);
      return ok(normalized);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '设置网站区域失败'));
      return fail('INTERNAL', '设置网站区域失败');
    }
  }

  setVisible(visible: boolean): WebsiteBrowserResult<{ visible: boolean }> {
    try {
      if (typeof visible !== 'boolean') return fail('INVALID_INPUT', '显示状态无效');
      const view = this.activeView();
      if (!view || view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      this.desiredVisible = visible;
      this.syncVisibility();
      this.publish({ visible });
      return ok({ visible });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '切换网站显示失败'));
      return fail('INTERNAL', '切换网站显示失败');
    }
  }

  command(command: WebsiteBrowserCommand): WebsiteBrowserResult<WebsiteBrowserState> {
    try {
      const tab = this.activeTab();
      if (!tab || tab.view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      const contents = tab.view.webContents;
      switch (command) {
        case 'back':
          if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
          break;
        case 'forward':
          if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
          break;
        case 'reload':
          contents.reload();
          break;
        case 'home':
          if (tab.homeUrl) {
            this.beginLoading(tab, tab.homeUrl);
            void this.loadSiteUrl(tab, tab.homeUrl);
          }
          break;
        case 'stop':
          contents.stop();
          break;
        default:
          return fail('INVALID_INPUT', '不支持的浏览操作');
      }
      return ok({ ...this.state });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '浏览器操作失败'));
      return fail('INTERNAL', '浏览器操作失败');
    }
  }

  async readContacts(siteId: string): Promise<CapturedContactList> {
    if (!CAPTURE_SITE_IDS.includes(siteId)) {
      throw new WebsiteCaptureError('NOT_SUPPORTED', '该网站不支持读取联系人');
    }
    const tab = this.activeTab();
    const view = tab?.view ?? null;
    if (!tab || !view || view.webContents.isDestroyed() || !tab.loaded || this.state.status !== 'ready' || tab.siteId !== siteId) {
      throw new WebsiteCaptureError('VIEW_NOT_READY', '当前网页尚未加载完成');
    }
    let parsed: URL;
    try {
      parsed = new URL(view.webContents.getURL());
    } catch {
      throw new WebsiteCaptureError('VIEW_NOT_READY', '当前网页地址无效');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new WebsiteCaptureError('VIEW_NOT_READY', '当前网页地址不支持读取');
    }
    if (!isCaptureAllowedHost(parsed.hostname)) {
      throw new WebsiteCaptureError('NOT_SUPPORTED', '当前网页不在允许读取的站点');
    }

    if (this.captureInFlight) {
      throw new WebsiteCaptureError('CAPTURE_FAILED', '正在读取网页联系人');
    }
    this.captureInFlight = true;
    try {
      return await this.captureFromView(view, parsed);
    } catch (error) {
      if (error instanceof WebsiteCaptureError) throw error;
      Log.warn('website-browser', `读取网页联系人失败: ${errorMessage(error, '未知错误')}`);
      throw new WebsiteCaptureError('CAPTURE_FAILED', '读取网页联系人失败');
    } finally {
      this.captureInFlight = false;
    }
  }

  private async captureFromView(view: WebContentsView, parsed: URL | null): Promise<CapturedContactList> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await Promise.race([
        this.runInPage(view, WAIMAO_CONTACT_CAPTURE_SCRIPT),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new WebsiteCaptureError('CAPTURE_FAILED', '读取网页联系人超时')),
            CAPTURE_TIMEOUT_MS,
          );
        }),
      ]);
      if (this.activeView() !== view) throw new WebsiteCaptureError('VIEW_NOT_READY', '当前网页已切换');
      const contacts = capturedContactList(result);
      if (!contacts) throw new WebsiteCaptureError('CAPTURE_FAILED', '网页联系人返回结构无效');
      const stats = captureStats(result);
      Log.info(
        'website-browser',
        `读取联系人 ${contacts.count} 条 (mode=${stats.mode}, emails=${stats.emailTotal}/${stats.containerEmails}, rows=${stats.rowCandidates})`,
      );
      if (contacts.count === 0 && parsed) {
        Log.warn('website-browser', `当前页面没识别到联系人: ${parsed.host}${parsed.pathname}`);
      }
      if (contacts.count === 0 || stats.error) {
        Log.warn('website-browser', captureSkeletonLine(result, stats));
      }
      return contacts;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  loginStatus(siteId: string): WebsiteBrowserResult<WebsiteLoginCredentialStatus> {
    try {
      if (!isLoginAutofillSite(siteId)) return fail('NOT_SUPPORTED', '该网站不支持记住登录');
      const identityKey = this.identityKey ?? this.dependencies.getIdentityKey();
      if (!identityKey) return fail('UNAUTHORIZED', '请先登录后再使用');
      return ok(websiteLoginCredentialStatus(identityKey, siteId));
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '读取登录信息状态失败'));
      return fail('INTERNAL', '读取登录信息状态失败');
    }
  }

  async saveLogin(siteId: string): Promise<WebsiteBrowserResult<WebsiteLoginCredentialStatus>> {
    try {
      if (!isLoginAutofillSite(siteId)) return fail('NOT_SUPPORTED', '该网站不支持记住登录');
      const tab = this.activeTab();
      if (!tab || tab.view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      if (tab.siteId !== siteId) return fail('NOT_OPEN', '请先切换到这个网站标签');
      const host = urlHostname(tab.url);
      if (!isLoginAllowedHost(siteId, host)) return fail('BLOCKED', '请在该网站的登录页保存');
      const identityKey = this.identityKey ?? this.dependencies.getIdentityKey();
      if (!identityKey) return fail('UNAUTHORIZED', '请先登录后再使用');

      let raw: unknown;
      try {
        raw = await this.runInPageWithTimeout(
          tab.view,
          WEBSITE_LOGIN_CAPTURE_SCRIPT,
          LOGIN_CAPTURE_TIMEOUT_MS,
          '读取登录表单超时',
        );
      } catch (error) {
        if (error instanceof WebsiteCaptureError) return fail(error.code, error.message);
        return fail('CAPTURE_FAILED', '无法读取登录表单');
      }
      const captured = parseWebsiteLoginCapture(raw);
      if (!captured) return fail('LOGIN_NOT_FOUND', '请先在登录页填写账号和密码');
      if (!isLoginAllowedHost(siteId, captured.host)) return fail('BLOCKED', '登录页面域名不受支持');
      try {
        const status = saveWebsiteLoginCredential(identityKey, {
          siteId,
          host: captured.host,
          username: captured.username,
          password: captured.password,
        });
        Log.info('website-browser', `已保存登录信息 site=${siteId} host=${captured.host}`);
        return ok(status);
      } catch (error) {
        const message = errorMessage(error, '保存登录信息失败');
        return fail(message.includes('安全存储') ? 'SECURE_STORAGE_UNAVAILABLE' : 'INTERNAL', message);
      }
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '保存登录信息失败'));
      return fail('INTERNAL', '保存登录信息失败');
    }
  }

  clearLogin(siteId: string): WebsiteBrowserResult<WebsiteLoginCredentialStatus> {
    try {
      if (!isLoginAutofillSite(siteId)) return fail('NOT_SUPPORTED', '该网站不支持记住登录');
      const identityKey = this.identityKey ?? this.dependencies.getIdentityKey();
      if (!identityKey) return fail('UNAUTHORIZED', '请先登录后再使用');
      clearWebsiteLoginCredential(identityKey, siteId);
      Log.info('website-browser', `已清除登录信息 site=${siteId}`);
      return ok({ siteId, saved: false });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '清除登录信息失败'));
      return fail('INTERNAL', '清除登录信息失败');
    }
  }

  startContactWatch(siteId: string): WebsiteBrowserResult<void> {
    try {
      if (!CAPTURE_SITE_IDS.includes(siteId)) {
        return fail('NOT_SUPPORTED', '该网站不支持读取联系人');
      }
      const tab = this.activeTab();
      if (!tab || tab.view.webContents.isDestroyed()) {
        return fail('NOT_OPEN', '网站尚未打开');
      }
      if (tab.siteId !== siteId) return fail('NOT_OPEN', '请先切换到这个网站标签');
      if (this.watchTimer && this.watchSiteId === siteId) return ok(undefined);

      this.watchEnabled = true;
      this.startWatchForActive();
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '启动换公司监听失败'));
      return fail('INTERNAL', '启动换公司监听失败');
    }
  }

  stopContactWatch(): void {
    this.watchEnabled = false;
    this.stopWatchTimer();
  }

  private async pollContactWatch(token: number): Promise<void> {
    if (token !== this.watchToken || this.captureInFlight) return;
    const tab = this.activeTab();
    const view = tab?.view ?? null;
    const siteId = this.watchSiteId;
    if (
      !tab
      || !view
      || view.webContents.isDestroyed()
      || !siteId
      || !CAPTURE_SITE_IDS.includes(siteId)
      || tab.siteId !== siteId
      || !tab.loaded
      || this.state.status !== 'ready'
      || !this.watchViewVisible(view)
    ) return;

    this.captureInFlight = true;
    try {
      const signal = contactCaptureSignal(await this.runInPage(view, WAIMAO_CONTACT_PROBE_SCRIPT));
      if (token !== this.watchToken || this.activeView() !== view) return;
      if (signal.count <= 0) {
        tab.lastContactSignature = signal.signature;
        return;
      }
      if (signal.signature === tab.lastContactSignature) return;

      const capture = await this.captureFromView(view, null);
      if (token !== this.watchToken || this.activeView() !== view) return;
      tab.lastContactSignature = signal.signature;
      this.emitContacts(siteId, capture);
    } catch (error) {
      if (token === this.watchToken) {
        Log.warn('website-browser', `换公司监听失败: ${errorMessage(error, '未知错误')}`);
      }
    } finally {
      this.captureInFlight = false;
    }
  }

  private runInPage(view: WebContentsView | null, script: string): Promise<unknown> {
    if (!view || view.webContents.isDestroyed()) {
      return Promise.reject(new WebsiteCaptureError('VIEW_NOT_READY', '当前网页尚未加载完成'));
    }
    return view.webContents.executeJavaScript(script, true) as Promise<unknown>;
  }

  private runInPageWithTimeout(
    view: WebContentsView,
    script: string,
    timeoutMs: number,
    message: string,
  ): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new WebsiteCaptureError('CAPTURE_FAILED', message)), timeoutMs);
    });
    return Promise.race([this.runInPage(view, script), timeout])
      .finally(() => { if (timer) clearTimeout(timer); });
  }

  private resetLoginAutofill(tab: WebsiteTabEntry): void {
    if (tab.loginAutofillTimer !== null) {
      clearTimeout(tab.loginAutofillTimer);
      tab.loginAutofillTimer = null;
    }
    tab.loginAutofillAttempts = 0;
  }

  private scheduleLoginAutofill(tab: WebsiteTabEntry, view: WebContentsView, delayMs = 0): void {
    if (!isLoginAutofillSite(tab.siteId)) return;
    if (tab.loginAutofillTimer !== null) return;
    if (tab.loginAutofillAttempts >= LOGIN_AUTOFILL_MAX_ATTEMPTS) return;
    tab.loginAutofillAttempts += 1;
    tab.loginAutofillTimer = setTimeout(() => {
      tab.loginAutofillTimer = null;
      void this.autofillLogin(tab, view);
    }, delayMs);
  }

  private async autofillLogin(tab: WebsiteTabEntry, view: WebContentsView): Promise<void> {
    try {
      if (!this.tabs.has(tab.id) || view.webContents.isDestroyed() || this.activeView() !== view) return;
      const identityKey = this.identityKey ?? this.dependencies.getIdentityKey();
      if (!identityKey) return;
      const host = urlHostname(view.webContents.getURL() || tab.url);
      if (!isLoginAllowedHost(tab.siteId, host)) return;
      const entry = readWebsiteLoginCredential(identityKey, tab.siteId);
      if (!entry) return;
      const outcome = parseWebsiteLoginFillOutcome(
        await this.runInPage(view, buildWebsiteLoginFillScript(entry)),
      );
      if (outcome.filled) {
        Log.info('website-browser', `登录页已填充 site=${tab.siteId} host=${host}`);
        tab.loginAutofillAttempts = LOGIN_AUTOFILL_MAX_ATTEMPTS;
        return;
      }
      if (outcome.reason === 'already-filled') {
        tab.loginAutofillAttempts = LOGIN_AUTOFILL_MAX_ATTEMPTS;
        return;
      }
      if (outcome.reason === 'no-password-field') {
        this.scheduleLoginAutofill(tab, view, LOGIN_AUTOFILL_RETRY_MS);
      }
    } catch (error) {
      Log.warn('website-browser', `登录页自动填充失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private emitContacts(siteId: string, capture: CapturedContactList): void {
    try {
      this.dependencies.onContacts?.({ siteId, capture });
    } catch (error) {
      Log.warn('website-browser', `推送网页联系人失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private watchViewVisible(view: WebContentsView): boolean {
    try {
      const getVisible = (view as unknown as { getVisible?: () => boolean }).getVisible;
      if (typeof getVisible === 'function') return !!getVisible.call(view);
    } catch {
      // Fall back to the controller's own visibility intent below.
    }
    const win = this.currentWindow();
    return this.desiredVisible && !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  }

  close(): WebsiteBrowserResult<void> {
    try {
      this.desiredVisible = false;
      this.stopContactWatch();
      this.hideAllViews();
      this.syncVisibility();
      this.flushPersist();
      this.publish({ visible: false });
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '关闭网站失败'));
      return fail('INTERNAL', '关闭网站失败');
    }
  }

  dispose(clearStorage: boolean): WebsiteBrowserResult<void> {
    try {
      const oldKey = this.identityKey;
      this.flushPersist();
      this.destroyAllTabs();
      this.desiredVisible = false;
      this.pendingRestore = null;
      this.resetClosedState();
      if (clearStorage) {
        this.identityKey = null;
        if (oldKey) this.clearPartition(oldKey);
      }
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '释放网站视图失败'));
      return fail('INTERNAL', '释放网站视图失败');
    }
  }

  handleIdentityChanged(nextKey: string | null): WebsiteBrowserResult<void> {
    try {
      const normalized = nextKey && nextKey.trim() ? nextKey : null;
      if (normalized === this.identityKey) return ok(undefined);
      const oldKey = this.identityKey;
      this.flushPersist();
      this.destroyAllTabs();
      this.desiredVisible = false;
      this.identityKey = normalized;
      if (oldKey) this.clearPartition(oldKey);
      this.pendingRestore = normalized ? this.readPersistedTabs(normalized) : null;
      this.resetClosedState();
      const win = this.currentWindow();
      if (win && !win.isDestroyed()) this.ensureRestored(win);
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '切换网站会话失败'));
      return fail('INTERNAL', '切换网站会话失败');
    }
  }

  attachWindow(win: BrowserWindow): WebsiteBrowserResult<void> {
    try {
      if (!win || win.isDestroyed()) return fail('NOT_AVAILABLE', '主窗口尚未就绪');
      if (this.window === win && this.detachWindowListeners) return ok(undefined);
      if (this.window && this.window !== win) this.destroyAllTabs();
      this.detachWindow();
      this.window = win;
      this.ensureRestored(win);
      this.ensureRestoredFromDisk(win);

      const hide = () => this.hideAllViews();
      const show = () => this.syncVisibility();
      const minimize = () => this.hideAllViews();
      const restore = () => this.syncVisibility();
      const closed = () => {
        this.window = null;
        this.detachWindowListeners = null;
        this.flushPersist();
        this.destroyAllTabs();
        this.resetClosedState();
      };
      const renderGone = () => this.dispose(false);

      win.on('hide', hide);
      win.on('show', show);
      win.on('minimize', minimize);
      win.on('restore', restore);
      win.on('closed', closed);
      win.webContents.on('render-process-gone', renderGone);

      this.detachWindowListeners = () => {
        win.off('hide', hide);
        win.off('show', show);
        win.off('minimize', minimize);
        win.off('restore', restore);
        win.off('closed', closed);
        if (!win.webContents.isDestroyed()) win.webContents.off('render-process-gone', renderGone);
      };
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '绑定主窗口失败'));
      return fail('INTERNAL', '绑定主窗口失败');
    }
  }

  private currentWindow(): BrowserWindow | null {
    try {
      return this.dependencies.getWindow() ?? this.window;
    } catch {
      return this.window;
    }
  }

  private detachWindow(): void {
    const detach = this.detachWindowListeners;
    this.detachWindowListeners = null;
    this.window = null;
    if (!detach) return;
    try {
      detach();
    } catch (error) {
      Log.warn('website-browser', `解除窗口监听失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private ensureSession(identityKey: string): Session {
    const partition = this.partitionFor(identityKey);
    const browserSession = session.fromPartition(partition);
    if (this.configuredPartitions.has(partition)) return browserSession;

    browserSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
      const requestingUrl = details.requestingUrl;
      const allowed = isBrowserPermissionAllowed(permission, requestingUrl);
      let hostname = UNKNOWN_HOST;
      try {
        hostname = new URL(requestingUrl).hostname || UNKNOWN_HOST;
      } catch {
        // Invalid URLs are rejected above; only the log-safe hostname fallback applies here.
      }
      Log.info('website-browser.permissions', `host=${hostname} permission=${permission} allowed=${allowed}`);
      callback(allowed);
    });
    browserSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => (
      isBrowserPermissionAllowed(permission, details.requestingUrl ?? requestingOrigin)
    ));
    browserSession.setDevicePermissionHandler(() => false);
    browserSession.on('will-download', event => event.preventDefault());
    this.configuredPartitions.add(partition);
    return browserSession;
  }

  private partitionFor(identityKey: string): string {
    const digest = createHash('sha256').update(identityKey).digest('hex');
    return `${PARTITION_PREFIX}${digest}`;
  }

  private clearPartition(identityKey: string): void {
    const partition = this.partitionFor(identityKey);
    try {
      void session.fromPartition(partition).clearStorageData().catch(error => {
        Log.warn('website-browser', `清理网站会话失败: ${errorMessage(error, '未知错误')}`);
      });
    } catch (error) {
      Log.warn('website-browser', `清理网站会话失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private createTab(
    win: BrowserWindow,
    browserSession: Session,
    siteId: string,
    title: string,
    homeUrl: string,
    bounds: WebsiteBrowserBounds,
    deferLoad = false,
    id = `tab-${randomUUID().slice(0, 8)}`,
  ): WebsiteTabEntry {
    const view = new WebContentsView({
      webPreferences: {
        session: browserSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webviewTag: false,
        devTools: false,
        allowRunningInsecureContent: false,
        spellcheck: false,
      },
    });
    view.setBorderRadius(WEBSITE_BROWSER_BORDER_RADIUS);
    view.webContents.setUserAgent(websiteBrowserUserAgent(String((process.versions as { chrome?: string }).chrome ?? '')));
    const tab: WebsiteTabEntry = {
      id,
      siteId,
      view,
      title,
      url: homeUrl,
      homeUrl,
      loaded: false,
      navigationFailed: false,
      zoomLevel: WEBSITE_BROWSER_ZOOM_DEFAULT,
      pendingLoad: deferLoad,
      lastContactSignature: '',
      loginAutofillAttempts: 0,
      loginAutofillTimer: null,
    };
    this.tabs.set(tab.id, tab);
    this.setViewZoomLevel(view, tab.zoomLevel);
    this.bindViewEvents(view, tab);
    win.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(false);
    return tab;
  }

  private bindViewEvents(view: WebContentsView, tab: WebsiteTabEntry): void {
    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      if (!isHttpNavigationUrl(url)) {
        Log.warn('website-browser', '已拒绝非 http(s) 弹窗');
        return { action: 'deny' };
      }
      const host = urlHostname(url);
      const currentHost = urlHostname(contents.getURL());
      if (isSameSiteHost(host, currentHost)) {
        Log.info('website-browser', `同站弹窗新开标签页: ${host || UNKNOWN_HOST}`);
        this.openUrlInNewTab(tab.siteId, url);
        return { action: 'deny' };
      }
      Log.info('website-browser', `站外弹窗以独立窗口打开: ${host || UNKNOWN_HOST}`);
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('will-navigate', event => {
      if (!event.isMainFrame) return;
      if (!isHttpNavigationUrl(event.url)) {
        event.preventDefault();
        this.blockUrl(view, event.url);
      }
    });
    contents.on('will-redirect', event => {
      if (!event.isMainFrame) return;
      if (!isHttpNavigationUrl(event.url)) {
        event.preventDefault();
        this.blockUrl(view, event.url);
      }
    });
    contents.on('did-start-navigation', event => {
      if (!event.isMainFrame || event.isSameDocument) return;
      if (!isHttpNavigationUrl(event.url)) return;
      tab.navigationFailed = false;
      tab.loaded = false;
      tab.url = event.url;
      this.resetLoginAutofill(tab);
      if (this.activeView() === view) {
        this.publish({ status: 'loading', displayUrl: displayWebsiteUrl(event.url), blockedHost: undefined, message: undefined });
      }
    });
    contents.on('did-navigate', (_event, url) => this.updateAddress(view, url));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.updateAddress(view, url);
      this.scheduleLoginAutofill(tab, view, LOGIN_AUTOFILL_RETRY_MS);
    });
    contents.on('page-title-updated', (_event, title) => {
      if (!title || title === tab.title) return;
      tab.title = title;
      if (this.activeView() === view) this.publish({ title });
      else this.publish({});
      this.schedulePersist();
    });
    contents.on('did-stop-loading', () => {
      this.finishLoading(view);
      this.scheduleLoginAutofill(tab, view);
    });
    contents.on('zoom-changed', (_event, direction) => {
      if (direction !== 'in' && direction !== 'out') return;
      this.applyZoom(view, direction);
    });
    contents.on('before-input-event', (event, input) => {
      const direction = zoomDirectionForKey(input);
      if (!direction) return;
      event.preventDefault();
      this.applyZoom(view, direction);
    });
    contents.on('did-fail-load', (_event, errorCode, errorDescription, url, isMainFrame) => {
      if (!isMainFrame || errorCode === ABORTED_ERROR_CODE) return;
      this.failView(view, errorDescription || '网页加载失败', url);
    });
    contents.on('render-process-gone', () => {
      this.failView(view, '网页进程已退出', contents.getURL());
    });
  }

  private activeTab(): WebsiteTabEntry | null {
    return this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null;
  }

  private activeView(): WebContentsView | null {
    return this.activeTab()?.view ?? null;
  }

  private tabForView(view: WebContentsView): WebsiteTabEntry | null {
    for (const tab of this.tabs.values()) if (tab.view === view) return tab;
    return null;
  }

  private findTabBySiteId(siteId: string): WebsiteTabEntry | null {
    for (const tab of this.tabs.values()) if (tab.siteId === siteId) return tab;
    return null;
  }

  private neighborTabId(tabId: string): string | null {
    const ids = Array.from(this.tabs.keys());
    const index = ids.indexOf(tabId);
    if (index < 0) return null;
    return ids[index + 1] ?? ids[index - 1] ?? null;
  }

  private tabList(): WebsiteTab[] {
    return Array.from(this.tabs.values(), tab => ({
      id: tab.id,
      siteId: tab.siteId,
      url: tab.url,
      title: tab.title || websiteById(tab.siteId)?.name || tab.siteId,
    }));
  }

  private activateTabInternal(
    tabId: string,
    options: { loadIfPending?: boolean; bounds?: WebsiteBrowserBounds } = {},
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const previous = this.activeTab();
    if (previous && previous.id !== tab.id) this.setViewVisible(previous.view, false);
    this.activeTabId = tab.id;
    this.stopWatchTimer();

    if (options.bounds) {
      this.lastBounds = options.bounds;
      try {
        tab.view.setBounds(options.bounds);
      } catch (error) {
        Log.warn('website-browser', `设置网站区域失败: ${errorMessage(error, '未知错误')}`);
      }
    }

    if (options.loadIfPending && tab.pendingLoad) {
      tab.pendingLoad = false;
      this.beginLoading(tab, tab.url);
      void this.loadSiteUrl(tab, tab.url);
    } else {
      this.publish({
        siteId: tab.siteId,
        status: tab.navigationFailed ? 'failed' : tab.loaded ? 'ready' : 'loading',
        title: tab.title || websiteById(tab.siteId)?.name || tab.siteId,
        displayUrl: displayWebsiteUrl(tab.url),
        canGoBack: this.navigationFlags(tab.view).canGoBack,
        canGoForward: this.navigationFlags(tab.view).canGoForward,
        blockedHost: undefined,
        message: undefined,
      });
    }

    this.setViewZoomLevel(tab.view, tab.zoomLevel);
    this.syncVisibility();
    if (this.watchEnabled) this.startWatchForActive();
    this.schedulePersist();
  }

  private openUrlInNewTab(siteId: string, url: string): boolean {
    if (this.tabs.size >= WEBSITE_MAX_TABS) {
      Log.warn('website-browser', `标签页已达上限 ${WEBSITE_MAX_TABS}`);
      return false;
    }
    const win = this.currentWindow();
    const identityKey = this.identityKey ?? this.dependencies.getIdentityKey();
    if (!win || win.isDestroyed() || !identityKey) return false;
    const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
    const bounds = this.lastBounds ?? normalizeWebsiteBrowserBounds({ width: maxWidth, height: maxHeight }, maxWidth, maxHeight);
    const site = websiteById(siteId);
    const tab = this.createTab(win, this.ensureSession(identityKey), siteId, site?.name ?? siteId, url, bounds);
    this.activateTabInternal(tab.id, { bounds });
    this.beginLoading(tab, url);
    void this.loadSiteUrl(tab, url);
    this.syncVisibility();
    this.schedulePersist();
    return true;
  }

  private destroyTab(tab: WebsiteTabEntry): void {
    this.resetLoginAutofill(tab);
    if (this.activeTabId === tab.id) this.stopWatchTimer();
    this.tabs.delete(tab.id);
    const win = this.currentWindow();
    try {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
    } catch (error) {
      Log.warn('website-browser', `移除网站视图失败: ${errorMessage(error, '未知错误')}`);
    }
    try {
      tab.view.setVisible(false);
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    } catch (error) {
      Log.warn('website-browser', `关闭网站视图失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private destroyAllTabs(): void {
    this.stopContactWatch();
    const tabs = Array.from(this.tabs.values());
    this.tabs.clear();
    this.activeTabId = null;
    for (const tab of tabs) this.destroyTab(tab);
  }

  private resetClosedState(): void {
    this.watchEnabled = false;
    this.stopWatchTimer();
    this.activeTabId = null;
    this.publish({
      siteId: '',
      status: 'loading',
      title: '',
      displayUrl: '',
      canGoBack: false,
      canGoForward: false,
      blockedHost: undefined,
      message: undefined,
    });
    this.syncVisibility();
  }

  private startWatchForActive(): void {
    this.stopWatchTimer();
    const tab = this.activeTab();
    if (!tab || !CAPTURE_SITE_IDS.includes(tab.siteId)) return;
    this.watchSiteId = tab.siteId;
    tab.lastContactSignature = '';
    const token = this.watchToken;
    const timer = setInterval(() => {
      void this.pollContactWatch(token);
    }, CAPTURE_WATCH_INTERVAL_MS);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    this.watchTimer = timer;
  }

  private stopWatchTimer(): void {
    this.watchToken += 1;
    this.watchSiteId = '';
    const timer = this.watchTimer;
    this.watchTimer = null;
    if (timer) clearInterval(timer);
  }

  private ensureRestored(win: BrowserWindow): void {
    const snapshot = this.pendingRestore;
    if (!snapshot) return;
    this.pendingRestore = null;
    this.restoreTabs(snapshot, win);
  }

  private ensureRestoredFromDisk(win: BrowserWindow): void {
    if (this.tabs.size > 0 || this.pendingRestore) return;
    const identityKey = this.identityKey;
    if (!identityKey) return;
    const snapshot = this.readPersistedTabs(identityKey);
    if (!snapshot) return;
    this.pendingRestore = snapshot;
    this.ensureRestored(win);
  }

  private restoreTabs(snapshot: PersistedWebsiteTabs, win: BrowserWindow): void {
    const identityKey = this.identityKey;
    if (!identityKey || snapshot.tabs.length === 0) return;
    const browserSession = this.ensureSession(identityKey);
    const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
    const bounds = this.lastBounds
      ?? normalizeWebsiteBrowserBounds({ width: maxWidth, height: maxHeight }, maxWidth, maxHeight);
    for (const item of snapshot.tabs.slice(0, WEBSITE_MAX_TABS)) {
      const site = websiteById(item.siteId);
      if (!site) continue;
      const tab = this.createTab(win, browserSession, site.id, item.title || site.name, item.url, bounds, true, item.id);
      tab.url = item.url;
      tab.title = item.title || site.name;
    }
    if (this.tabs.size === 0) {
      this.resetClosedState();
      return;
    }
    const activeId = snapshot.activeTabId && this.tabs.has(snapshot.activeTabId)
      ? snapshot.activeTabId
      : this.tabs.keys().next().value ?? null;
    if (activeId) this.activateTabInternal(activeId, { loadIfPending: true, bounds });
  }

  private applyZoom(view: WebContentsView, direction: WebsiteZoomDirection): void {
    const tab = this.tabForView(view);
    if (!tab) return;
    if (direction === 'reset') {
      tab.zoomLevel = WEBSITE_BROWSER_ZOOM_DEFAULT;
      this.setViewZoomLevel(view, tab.zoomLevel);
      return;
    }
    const level = nextZoomLevel(tab.zoomLevel, direction);
    tab.zoomLevel = level;
    this.setViewZoomLevel(view, level);
  }

  private setViewZoomLevel(view: WebContentsView, level: number): void {
    if (view.webContents.isDestroyed()) return;
    try {
      view.webContents.setZoomLevel(level);
    } catch (error) {
      Log.warn('website-browser', `调整网页缩放失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private beginLoading(tab: WebsiteTabEntry, url: string): void {
    tab.loaded = false;
    tab.navigationFailed = false;
    tab.url = url;
    if (this.activeTabId !== tab.id) return;
    this.publish({
      siteId: tab.siteId,
      status: 'loading',
      title: tab.title || websiteById(tab.siteId)?.name || tab.siteId,
      displayUrl: displayWebsiteUrl(url),
      blockedHost: undefined,
      message: undefined,
      ...this.navigationFlags(tab.view),
    });
  }

  private async loadSiteUrl(tab: WebsiteTabEntry, url: string): Promise<void> {
    if (!this.tabs.has(tab.id) || tab.view.webContents.isDestroyed()) return;
    if (!isHttpNavigationUrl(url)) {
      this.blockUrl(tab.view, url);
      return;
    }
    try {
      await tab.view.webContents.loadURL(url);
    } catch (error) {
      if (this.tabs.has(tab.id)) this.failView(tab.view, errorMessage(error, '网页加载失败'), url);
    }
  }

  private updateAddress(view: WebContentsView, url: string): void {
    const tab = this.tabForView(view);
    if (!tab) return;
    tab.url = url;
    if (this.activeTabId !== tab.id) {
      this.schedulePersist();
      return;
    }
    this.setViewZoomLevel(view, tab.zoomLevel);
    this.publish({ displayUrl: displayWebsiteUrl(url), ...this.navigationFlags(view) });
    this.schedulePersist();
  }

  private finishLoading(view: WebContentsView): void {
    const tab = this.tabForView(view);
    if (!tab || tab.navigationFailed) return;
    tab.loaded = true;
    tab.pendingLoad = false;
    const url = view.webContents.getURL() || tab.url;
    tab.url = url;
    if (this.activeTabId === tab.id) {
      this.publish({
        status: 'ready',
        displayUrl: displayWebsiteUrl(url) || this.state.displayUrl,
        blockedHost: undefined,
        message: undefined,
        ...this.navigationFlags(view),
      });
      this.setViewZoomLevel(view, tab.zoomLevel);
      this.syncVisibility();
    }
    this.schedulePersist();
  }

  private failView(view: WebContentsView, message: string, url: string): void {
    const tab = this.tabForView(view);
    if (!tab) return;
    tab.loaded = false;
    tab.navigationFailed = true;
    tab.url = url || tab.url;
    if (this.activeTabId === tab.id) {
      this.publish({ status: 'failed', message, displayUrl: displayWebsiteUrl(tab.url) || this.state.displayUrl, ...this.navigationFlags(view) });
      this.syncVisibility();
    }
  }

  private blockUrl(view: WebContentsView, url: string): void {
    try {
      view.webContents.stop();
    } catch (error) {
      Log.warn('website-browser', `停止被阻止的导航失败: ${errorMessage(error, '未知错误')}`);
    }
    const tab = this.tabForView(view);
    if (tab) {
      tab.loaded = false;
      tab.navigationFailed = true;
    }
    if (this.activeView() === view) {
      this.publish({ status: 'failed', blockedHost: blockedHost(url), message: '已阻止不支持的网页地址', ...this.navigationFlags(view) });
      this.syncVisibility();
    }
  }

  private navigationFlags(view: WebContentsView | null): Pick<WebsiteBrowserState, 'canGoBack' | 'canGoForward'> {
    try {
      const history = view?.webContents.navigationHistory;
      return {
        canGoBack: history?.canGoBack() ?? false,
        canGoForward: history?.canGoForward() ?? false,
      };
    } catch {
      return { canGoBack: false, canGoForward: false };
    }
  }

  private publish(patch: Partial<WebsiteBrowserState>): void {
    this.state = {
      ...this.state,
      ...patch,
      tabs: this.tabList(),
      activeTabId: this.activeTabId,
      maxTabs: WEBSITE_MAX_TABS,
      revision: this.state.revision + 1,
    };
    const snapshot = { ...this.state, tabs: this.state.tabs.map(tab => ({ ...tab })) };
    try {
      this.dependencies.onState(snapshot);
    } catch (error) {
      Log.warn('website-browser', `推送网站状态失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private setViewVisible(view: WebContentsView, visible: boolean): void {
    if (view.webContents.isDestroyed()) return;
    try {
      view.setVisible(visible);
    } catch (error) {
      Log.warn('website-browser', `同步网站显示状态失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private hideAllViews(): void {
    for (const tab of this.tabs.values()) this.setViewVisible(tab.view, false);
  }

  private syncVisibility(): void {
    const active = this.activeTab();
    const win = this.currentWindow();
    const windowUsable = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    const show = !!active && this.desiredVisible && windowUsable && active.loaded && this.state.status === 'ready';
    for (const tab of this.tabs.values()) this.setViewVisible(tab.view, show && tab.id === active?.id);
  }

  private storageFile(identityKey: string): string | null {
    const root = this.dependencies.getStorageDir?.();
    if (!root) return null;
    const digest = createHash('sha256').update(identityKey).digest('hex');
    return join(root, 'website-browser', digest, WEBSITE_TABS_FILE);
  }

  private readPersistedTabs(identityKey: string): PersistedWebsiteTabs | null {
    const file = this.storageFile(identityKey);
    if (!file) return null;
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') Log.warn('website-browser', `读取标签记录失败: ${errorMessage(error, '未知错误')}`);
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedWebsiteTabs> | null;
      if (!parsed || parsed.version !== WEBSITE_TABS_VERSION || !Array.isArray(parsed.tabs)) {
        Log.warn('website-browser', '标签记录版本不符，已忽略');
        return null;
      }
      const seen = new Set<string>();
      const tabs: WebsiteTab[] = [];
      for (const item of parsed.tabs) {
        if (tabs.length >= WEBSITE_MAX_TABS) break;
        if (!item || typeof item.id !== 'string' || typeof item.siteId !== 'string'
          || typeof item.url !== 'string' || typeof item.title !== 'string') continue;
        if (!item.id || seen.has(item.id) || !isHttpNavigationUrl(item.url) || !websiteById(item.siteId)) continue;
        seen.add(item.id);
        tabs.push({ id: item.id, siteId: item.siteId, url: item.url, title: item.title });
      }
      if (tabs.length === 0) return null;
      const activeTabId = typeof parsed.activeTabId === 'string' && tabs.some(tab => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs[0]!.id;
      return { version: WEBSITE_TABS_VERSION, tabs, activeTabId };
    } catch (error) {
      Log.warn('website-browser', `标签记录损坏，已忽略: ${errorMessage(error, '未知错误')}`);
      return null;
    }
  }

  private schedulePersist(): void {
    if (!this.identityKey || !this.dependencies.getStorageDir?.()) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, WEBSITE_TABS_SAVE_DEBOUNCE_MS);
    if (typeof (this.persistTimer as { unref?: () => void }).unref === 'function') {
      (this.persistTimer as { unref: () => void }).unref();
    }
  }

  private flushPersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.persistNow();
  }

  private persistNow(): void {
    const identityKey = this.identityKey;
    if (!identityKey) return;
    const file = this.storageFile(identityKey);
    if (!file) return;
    const payload: PersistedWebsiteTabs = {
      version: WEBSITE_TABS_VERSION,
      tabs: this.tabList(),
      activeTabId: this.activeTabId,
    };
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    } catch (error) {
      Log.warn('website-browser', `保存标签记录失败: ${errorMessage(error, '未知错误')}`);
    }
  }
}
