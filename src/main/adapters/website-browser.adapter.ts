import { createHash } from 'node:crypto';
import { session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import {
  displayWebsiteUrl,
  isHttpNavigationUrl,
  normalizeWebsiteBrowserBounds,
  websiteById,
  type WebsiteBrowserBounds,
  type WebsiteBrowserCommand,
  type WebsiteBrowserResult,
  type WebsiteBrowserState,
} from '../../shared/websites';
import { Log } from '../logger';

const PARTITION_PREFIX = 'persist:prospector-website-browser-';
const ABORTED_ERROR_CODE = -3;
const UNKNOWN_HOST = 'unknown';

export interface WebsiteBrowserControllerOptions {
  getWindow(): BrowserWindow | null;
  getIdentityKey(): string | null;
  onState(state: WebsiteBrowserState): void;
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

export class WebsiteBrowserController {
  private readonly dependencies: WebsiteBrowserControllerOptions;
  private view: WebContentsView | null = null;
  private window: BrowserWindow | null = null;
  private detachWindowListeners: (() => void) | null = null;
  private identityKey: string | null = null;
  private desiredVisible = false;
  private loaded = false;
  private navigationFailed = false;
  private currentSiteId = '';
  private currentHomeUrl = '';
  private readonly configuredPartitions = new Set<string>();
  private state: WebsiteBrowserState = {
    siteId: '',
    status: 'loading',
    title: '',
    displayUrl: '',
    canGoBack: false,
    canGoForward: false,
    revision: 0,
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

      const browserSession = this.ensureSession(identityKey);
      const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
      const normalized = normalizeWebsiteBrowserBounds(bounds, maxWidth, maxHeight);
      this.desiredVisible = false;

      if (this.view && !this.view.webContents.isDestroyed()) {
        this.currentSiteId = site.id;
        this.currentHomeUrl = site.url;
        this.view.setBounds(normalized);
        this.view.setVisible(false);
        if (this.state.siteId === site.id && this.state.status !== 'failed') {
          return ok({ ...this.state });
        }
        this.beginLoading(site.id, site.name, site.url);
        void this.loadSiteUrl(this.view, site.url);
        return ok({ ...this.state });
      }

      this.destroyView();
      this.createView(win, browserSession, site.id, site.name, site.url, normalized);
      return ok({ ...this.state });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '打开网站失败'));
      return fail('INTERNAL', '打开网站失败');
    }
  }

  setBounds(bounds: Partial<WebsiteBrowserBounds> | null | undefined): WebsiteBrowserResult<WebsiteBrowserBounds> {
    try {
      if (!this.view || this.view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      const win = this.currentWindow();
      if (!win || win.isDestroyed()) return fail('NOT_AVAILABLE', '主窗口尚未就绪');
      const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
      const normalized = normalizeWebsiteBrowserBounds(bounds, maxWidth, maxHeight);
      this.view.setBounds(normalized);
      return ok(normalized);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '设置网站区域失败'));
      return fail('INTERNAL', '设置网站区域失败');
    }
  }

  setVisible(visible: boolean): WebsiteBrowserResult<{ visible: boolean }> {
    try {
      if (typeof visible !== 'boolean') return fail('INVALID_INPUT', '显示状态无效');
      if (!this.view || this.view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      this.desiredVisible = visible;
      this.syncVisibility();
      return ok({ visible });
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '切换网站显示失败'));
      return fail('INTERNAL', '切换网站显示失败');
    }
  }

  command(command: WebsiteBrowserCommand): WebsiteBrowserResult<WebsiteBrowserState> {
    try {
      if (!this.view || this.view.webContents.isDestroyed()) return fail('NOT_OPEN', '网站尚未打开');
      const contents = this.view.webContents;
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
          if (this.currentHomeUrl) {
            this.beginLoading(this.currentSiteId, this.state.title, this.currentHomeUrl);
            void this.loadSiteUrl(this.view, this.currentHomeUrl);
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

  close(): WebsiteBrowserResult<void> {
    try {
      this.desiredVisible = false;
      this.destroyView();
      return ok(undefined);
    } catch (error) {
      Log.error('website-browser', errorMessage(error, '关闭网站失败'));
      return fail('INTERNAL', '关闭网站失败');
    }
  }

  dispose(clearStorage: boolean): WebsiteBrowserResult<void> {
    try {
      const oldKey = this.identityKey;
      this.destroyView();
      this.desiredVisible = false;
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
      this.destroyView();
      this.desiredVisible = false;
      this.identityKey = normalized;
      if (oldKey) this.clearPartition(oldKey);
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
      if (this.window && this.window !== win) this.destroyView();
      this.detachWindow();
      this.window = win;

      const hide = () => this.hideView();
      const show = () => this.syncVisibility();
      const minimize = () => this.hideView();
      const restore = () => this.syncVisibility();
      const closed = () => {
        this.window = null;
        this.detachWindowListeners = null;
        this.destroyView();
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

    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browserSession.setPermissionCheckHandler(() => false);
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

  private createView(
    win: BrowserWindow,
    browserSession: Session,
    siteId: string,
    title: string,
    homeUrl: string,
    bounds: WebsiteBrowserBounds,
  ): void {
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
    this.view = view;
    this.currentSiteId = siteId;
    this.currentHomeUrl = homeUrl;
    this.loaded = false;
    this.navigationFailed = false;
    this.bindViewEvents(view);
    win.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(false);
    this.beginLoading(siteId, title, homeUrl);
    void this.loadSiteUrl(view, homeUrl);
  }

  private bindViewEvents(view: WebContentsView): void {
    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      if (isHttpNavigationUrl(url)) {
        void this.loadSiteUrl(view, url);
      } else {
        Log.warn('website-browser', '已拒绝非 http(s) 弹窗');
      }
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('will-navigate', event => {
      if (!event.isMainFrame) return;
      if (!isHttpNavigationUrl(event.url)) {
        event.preventDefault();
        this.blockUrl(event.url);
      }
    });
    contents.on('will-redirect', event => {
      if (!event.isMainFrame) return;
      if (!isHttpNavigationUrl(event.url)) {
        event.preventDefault();
        this.blockUrl(event.url);
      }
    });
    contents.on('did-start-navigation', event => {
      if (this.view !== view || !event.isMainFrame || event.isSameDocument) return;
      if (!isHttpNavigationUrl(event.url)) return;
      this.navigationFailed = false;
      this.loaded = false;
      this.publish({ status: 'loading', displayUrl: displayWebsiteUrl(event.url), blockedHost: undefined, message: undefined });
    });
    contents.on('did-navigate', (_event, url) => this.updateAddress(view, url));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) this.updateAddress(view, url);
    });
    contents.on('page-title-updated', (_event, title) => {
      if (this.view !== view || !title || title === this.state.title) return;
      this.publish({ title });
    });
    contents.on('did-stop-loading', () => this.finishLoading(view));
    contents.on('did-fail-load', (_event, errorCode, errorDescription, url, isMainFrame) => {
      if (this.view !== view || !isMainFrame || errorCode === ABORTED_ERROR_CODE) return;
      this.failView(view, errorDescription || '网页加载失败', url);
    });
    contents.on('render-process-gone', () => {
      if (this.view !== view) return;
      this.failView(view, '网页进程已退出', contents.getURL());
    });
  }

  private beginLoading(siteId: string, title: string, url: string): void {
    this.loaded = false;
    this.navigationFailed = false;
    this.publish({
      siteId,
      status: 'loading',
      title,
      displayUrl: displayWebsiteUrl(url),
      blockedHost: undefined,
      message: undefined,
      ...this.navigationFlags(),
    });
  }

  private async loadSiteUrl(view: WebContentsView, url: string): Promise<void> {
    if (this.view !== view || view.webContents.isDestroyed()) return;
    if (!isHttpNavigationUrl(url)) {
      this.blockUrl(url);
      return;
    }
    try {
      await view.webContents.loadURL(url);
    } catch (error) {
      if (this.view === view) this.failView(view, errorMessage(error, '网页加载失败'), url);
    }
  }

  private updateAddress(view: WebContentsView, url: string): void {
    if (this.view !== view) return;
    this.publish({ displayUrl: displayWebsiteUrl(url), ...this.navigationFlags() });
  }

  private finishLoading(view: WebContentsView): void {
    if (this.view !== view || this.navigationFailed) return;
    this.loaded = true;
    const url = view.webContents.getURL();
    this.publish({
      status: 'ready',
      displayUrl: displayWebsiteUrl(url) || this.state.displayUrl,
      blockedHost: undefined,
      message: undefined,
      ...this.navigationFlags(),
    });
    this.syncVisibility();
  }

  private failView(view: WebContentsView, message: string, url: string): void {
    if (this.view !== view) return;
    this.loaded = false;
    this.navigationFailed = true;
    this.publish({ status: 'failed', message, displayUrl: displayWebsiteUrl(url) || this.state.displayUrl, ...this.navigationFlags() });
    this.hideView();
  }

  private blockUrl(url: string): void {
    try {
      this.view?.webContents.stop();
    } catch (error) {
      Log.warn('website-browser', `停止被阻止的导航失败: ${errorMessage(error, '未知错误')}`);
    }
    this.loaded = false;
    this.navigationFailed = true;
    this.publish({ status: 'failed', blockedHost: blockedHost(url), message: '已阻止不支持的网页地址', ...this.navigationFlags() });
    this.hideView();
  }

  private navigationFlags(): Pick<WebsiteBrowserState, 'canGoBack' | 'canGoForward'> {
    try {
      const history = this.view?.webContents.navigationHistory;
      return {
        canGoBack: history?.canGoBack() ?? false,
        canGoForward: history?.canGoForward() ?? false,
      };
    } catch {
      return { canGoBack: false, canGoForward: false };
    }
  }

  private publish(patch: Partial<WebsiteBrowserState>): void {
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    const snapshot = { ...this.state };
    try {
      this.dependencies.onState(snapshot);
    } catch (error) {
      Log.warn('website-browser', `推送网站状态失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private syncVisibility(): void {
    if (!this.view || this.view.webContents.isDestroyed()) return;
    const win = this.currentWindow();
    const windowUsable = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    const show = this.desiredVisible && this.loaded && this.state.status === 'ready' && windowUsable;
    try {
      this.view.setVisible(show);
    } catch (error) {
      Log.warn('website-browser', `同步网站显示状态失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private hideView(): void {
    if (!this.view || this.view.webContents.isDestroyed()) return;
    try {
      this.view.setVisible(false);
    } catch (error) {
      Log.warn('website-browser', `隐藏网站失败: ${errorMessage(error, '未知错误')}`);
    }
  }

  private destroyView(): void {
    const view = this.view;
    this.view = null;
    this.loaded = false;
    this.navigationFailed = false;
    if (!view) return;
    const win = this.currentWindow();
    try {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    } catch (error) {
      Log.warn('website-browser', `移除网站视图失败: ${errorMessage(error, '未知错误')}`);
    }
    try {
      view.setVisible(false);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch (error) {
      Log.warn('website-browser', `关闭网站视图失败: ${errorMessage(error, '未知错误')}`);
    }
  }
}
