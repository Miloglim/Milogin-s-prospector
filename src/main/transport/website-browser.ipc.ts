import { ipcMain, shell } from 'electron';
import {
  WEBSITE_BROWSER_CHANNELS,
  isSafeExternalUrl,
  websiteById,
  type WebsiteBrowserBounds,
  type WebsiteBrowserCommand,
  type WebsiteBrowserResult,
} from '../../shared/websites';
import { CAPTURE_SITE_IDS } from '../../shared/website-contact-capture';
import { WebsiteCaptureError, type WebsiteBrowserController } from '../adapters/website-browser.adapter';
import { Log } from '../logger';

type WebsiteBrowserHost = Pick<
  WebsiteBrowserController,
  | 'open'
  | 'activateTab'
  | 'closeTab'
  | 'setBounds'
  | 'setVisible'
  | 'command'
  | 'close'
  | 'readContacts'
  | 'startContactWatch'
  | 'stopContactWatch'
  | 'loginStatus'
  | 'saveLogin'
  | 'clearLogin'
>;

const COMMANDS = new Set<WebsiteBrowserCommand>(['back', 'forward', 'reload', 'home', 'stop']);
const BOUND_KEYS = ['x', 'y', 'width', 'height'] as const;

function ok<T>(data: T): WebsiteBrowserResult<T> {
  return { ok: true, data };
}

function fail(
  code: Extract<WebsiteBrowserResult, { ok: false }>['error']['code'],
  message: string,
): WebsiteBrowserResult<never> {
  return { ok: false, error: { code, message } };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function bounds(value: unknown, required: boolean): Partial<WebsiteBrowserBounds> | null {
  if (value === null || value === undefined) return required ? null : {};
  const input = record(value);
  if (!input) return null;
  for (const key of BOUND_KEYS) {
    if (input[key] !== undefined && typeof input[key] !== 'number') return null;
  }
  return input as Partial<WebsiteBrowserBounds>;
}

function siteId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

async function guarded<T>(action: () => WebsiteBrowserResult<T> | Promise<WebsiteBrowserResult<T>>): Promise<WebsiteBrowserResult<T>> {
  try {
    return await action();
  } catch (error) {
    Log.error('website-browser.ipc', error instanceof Error ? error.message : String(error));
    return fail('INTERNAL', '网站浏览操作失败');
  }
}

export function registerWebsiteBrowserIpc(controller: WebsiteBrowserHost): void {
  for (const channel of Object.values(WEBSITE_BROWSER_CHANNELS)) ipcMain.removeHandler(channel);

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.open, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    if (!payload) return fail('INVALID_INPUT', '打开参数无效');
    const requestedSite = siteId(payload.siteId);
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    const normalizedBounds = bounds(payload.bounds, true);
    if (!normalizedBounds) return fail('INVALID_INPUT', '网页区域参数无效');
    return controller.open(requestedSite, normalizedBounds);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.activateTab, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const tabId = payload && typeof payload.tabId === 'string' && payload.tabId.trim() ? payload.tabId : null;
    if (!tabId) return fail('INVALID_INPUT', '标签标识无效');
    return controller.activateTab(tabId);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.closeTab, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const tabId = payload && typeof payload.tabId === 'string' && payload.tabId.trim() ? payload.tabId : null;
    if (!tabId) return fail('INVALID_INPUT', '标签标识无效');
    return controller.closeTab(tabId);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.setBounds, (_event, input: unknown) => guarded(() => {
    const normalizedBounds = bounds(input, true);
    if (!normalizedBounds) return fail('INVALID_INPUT', '网页区域参数无效');
    return controller.setBounds(normalizedBounds);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.setVisible, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    if (!payload || typeof payload.visible !== 'boolean') return fail('INVALID_INPUT', '显示参数无效');
    return controller.setVisible(payload.visible);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.command, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    if (!payload || typeof payload.command !== 'string' || !COMMANDS.has(payload.command as WebsiteBrowserCommand)) {
      return fail('INVALID_INPUT', '浏览操作无效');
    }
    return controller.command(payload.command as WebsiteBrowserCommand);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.readContacts, (_event, input: unknown) => guarded(async () => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    if (!CAPTURE_SITE_IDS.includes(requestedSite)) return fail('NOT_SUPPORTED', '该网站不支持读取联系人');
    try {
      return ok(await controller.readContacts(requestedSite));
    } catch (error) {
      if (error instanceof WebsiteCaptureError) {
        Log.warn('website-browser.ipc', `读取网页联系人失败: ${error.code} ${error.message}`);
        return fail(error.code, error.message);
      }
      Log.error('website-browser.ipc', `读取网页联系人失败: ${error instanceof Error ? error.message : String(error)}`);
      return fail('CAPTURE_FAILED', '读取网页联系人失败');
    }
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.startContactWatch, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    if (!CAPTURE_SITE_IDS.includes(requestedSite)) return fail('NOT_SUPPORTED', '该网站不支持读取联系人');
    return controller.startContactWatch(requestedSite);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.stopContactWatch, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    controller.stopContactWatch();
    return ok(undefined);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.close, () => guarded(() => controller.close()));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.loginStatus, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    return controller.loginStatus(requestedSite);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.saveLogin, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    return controller.saveLogin(requestedSite);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.clearLogin, (_event, input: unknown) => guarded(() => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    return controller.clearLogin(requestedSite);
  }));

  ipcMain.handle(WEBSITE_BROWSER_CHANNELS.openExternal, (_event, input: unknown) => guarded(async () => {
    const payload = record(input);
    const requestedSite = payload ? siteId(payload.siteId) : null;
    if (!requestedSite) return fail('INVALID_INPUT', '网站标识无效');
    const site = websiteById(requestedSite);
    if (!site) return fail('UNKNOWN_SITE', '网站不在目录中');
    if (!isSafeExternalUrl(site.url)) return fail('UNSAFE_URL', '该网站不能交给系统浏览器');
    try {
      await shell.openExternal(site.url);
      return ok(undefined);
    } catch (error) {
      Log.warn('website-browser.ipc', `系统浏览器打开失败: ${error instanceof Error ? error.message : String(error)}`);
      return fail('OPEN_EXTERNAL_FAILED', '系统浏览器打开失败');
    }
  }));
}
