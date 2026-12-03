import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => {
  class FakeWebContents {
    url = '';
    destroyed = false;
    handlers = new Map<string, (...args: any[]) => void>();
    loadURL = vi.fn(async (url: string) => {
      this.url = url;
    });
    executeJavaScript = vi.fn(async () => ({
      text: 'Alice | Example Co | alice@example.com',
      company: 'Example Co',
      url: 'https://waimao.office.163.com/',
      count: 1,
    }));
    setUserAgent = vi.fn();
    windowOpenHandler: ((details: { url: string }) => any) | null = null;
    setWindowOpenHandler = vi.fn((handler: (details: { url: string }) => any) => {
      this.windowOpenHandler = handler;
    });
    setZoomLevel = vi.fn();
    stop = vi.fn();
    reload = vi.fn();
    close = vi.fn(() => {
      this.destroyed = true;
    });
    navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: vi.fn(),
      goForward: vi.fn(),
    };
    isDestroyed = () => this.destroyed;
    getURL = () => this.url;
    on = vi.fn((event: string, handler: (...args: any[]) => void) => {
      this.handlers.set(event, handler);
      return this;
    });
    emit(event: string, ...args: any[]) {
      this.handlers.get(event)?.(...args);
    }
  }

  const views: Array<{ webContents: FakeWebContents; visible: boolean; setVisible: any; setBounds: any; setBorderRadius: any; getVisible: () => boolean }> = [];
  class FakeWebContentsView {
    webContents = new FakeWebContents();
    visible = false;
    borderRadius = 0;
    bounds: unknown = null;
    setVisible = vi.fn((value: boolean) => {
      this.visible = value;
    });
    setBounds = vi.fn((value: unknown) => {
      this.bounds = value;
    });
    setBorderRadius = vi.fn((value: number) => {
      this.borderRadius = value;
    });
    getVisible = () => this.visible;
    constructor() {
      views.push(this);
    }
  }

  return {
    views,
    WebContentsView: FakeWebContentsView,
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setDevicePermissionHandler: vi.fn(),
        on: vi.fn(),
        clearStorageData: vi.fn(async () => undefined),
      }),
    },
  };
});

vi.mock('electron', () => electron);

import { WebsiteBrowserController } from '../../src/main/adapters/website-browser.adapter';

function fakeWindow() {
  return {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getContentSize: () => [1280, 800] as [number, number],
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    on: vi.fn(),
    off: vi.fn(),
  } as any;
}

function createController(states: any[] = []) {
  return new WebsiteBrowserController({
    getWindow: () => fakeWindow(),
    getIdentityKey: () => 'test-account',
    onState: state => states.push(state),
  });
}

function activeView(controller: WebsiteBrowserController) {
  const internals = controller as unknown as { activeTabId: string | null; tabs: Map<string, any> };
  return internals.tabs.get(internals.activeTabId!)!.view as {
    webContents: {
      emit: (event: string, ...args: any[]) => void;
      executeJavaScript: ReturnType<typeof vi.fn>;
      loadURL: ReturnType<typeof vi.fn>;
    };
    visible: boolean;
  };
}

function completeLoad(controller: WebsiteBrowserController) {
  activeView(controller).webContents.emit('did-stop-loading');
}

describe('website browser tabs', () => {
  beforeEach(() => {
    electron.views.length = 0;
    vi.clearAllMocks();
  });

  it('reuses the existing tab when opening the same site id', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) return;
    expect(electron.views[0]?.setBorderRadius).toHaveBeenCalledWith(8);
    const tabId = first.data.activeTabId;

    const second = controller.open('waimao', { width: 800, height: 600 });
    expect(second).toMatchObject({ ok: true });
    if (!second.ok) return;
    expect(second.data.tabs).toHaveLength(1);
    expect(second.data.activeTabId).toBe(tabId);
  });

  it('opens a new tab and activates it for a new site id', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    const firstId = first.data.activeTabId;

    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    expect(second.data.tabs.map(tab => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(second.data.activeTabId).not.toBe(firstId);
    expect(second.data.tabs[1]!.id).toBe(second.data.activeTabId);
  });

  it('returns TAB_LIMIT after five tabs', () => {
    const controller = createController();
    for (const siteId of ['waimao', 'linkedin', 'facebook', 'wca', 'jctrans']) {
      expect(controller.open(siteId, { width: 800, height: 600 })).toMatchObject({ ok: true });
    }
    expect(controller.open('tradesparq', { width: 800, height: 600 })).toEqual({
      ok: false,
      error: { code: 'TAB_LIMIT', message: '最多同时打开 5 个标签页' },
    });
  });

  it('activates a tab and only makes the active view visible', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    completeLoad(controller);
    expect(controller.setVisible(true)).toMatchObject({ ok: true });
    const firstId = first.data.activeTabId!;
    const firstView = activeView(controller);
    expect(firstView.visible).toBe(true);

    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    completeLoad(controller);
    expect(controller.setVisible(true)).toMatchObject({ ok: true });
    const secondView = activeView(controller);
    expect(firstView.visible).toBe(false);
    expect(secondView.visible).toBe(true);

    expect(controller.activateTab(firstId)).toMatchObject({ ok: true, data: { activeTabId: firstId } });
    expect(firstView.visible).toBe(true);
    expect(secondView.visible).toBe(false);
  });

  it('closes the active tab by continuing with the right neighbor, then the left', () => {
    const controller = createController();
    const a = controller.open('waimao', { width: 800, height: 600 });
    const b = controller.open('linkedin', { width: 800, height: 600 });
    const c = controller.open('facebook', { width: 800, height: 600 });
    if (!a.ok || !b.ok || !c.ok) throw new Error('open failed');

    expect(controller.activateTab(b.data.activeTabId!)).toMatchObject({ ok: true });
    const closeMiddle = controller.closeTab(b.data.activeTabId!);
    if (!closeMiddle.ok) throw new Error('close failed');
    expect(closeMiddle.data.activeTabId).toBe(c.data.activeTabId);

    const closeRight = controller.closeTab(c.data.activeTabId!);
    if (!closeRight.ok) throw new Error('close failed');
    expect(closeRight.data.activeTabId).toBe(a.data.activeTabId);
  });

  it('closes the last tab back to the closed state', () => {
    const controller = createController();
    const opened = controller.open('waimao', { width: 800, height: 600 });
    if (!opened.ok) throw new Error('open failed');

    const closed = controller.closeTab(opened.data.activeTabId!);
    if (!closed.ok) throw new Error('close failed');
    expect(closed.data.tabs).toEqual([]);
    expect(closed.data.activeTabId).toBeNull();
    expect(closed.data.siteId).toBe('');
    expect(electron.views[0]!.webContents.destroyed).toBe(true);
  });

  it('reads contacts only from the active tab', async () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    const waimaoView = activeView(controller);
    completeLoad(controller);

    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    const linkedinView = activeView(controller);
    completeLoad(controller);

    expect(controller.activateTab(first.data.activeTabId!)).toMatchObject({ ok: true });
    const result = await controller.readContacts('waimao');

    expect(result.count).toBe(1);
    expect(waimaoView.webContents.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(linkedinView.webContents.executeJavaScript).not.toHaveBeenCalled();
  });

  it('opens same-site popups as a new tab and keeps external popups separate', () => {
    const controller = createController();
    const opened = controller.open('waimao', { width: 800, height: 600 });
    if (!opened.ok) throw new Error('open failed');
    completeLoad(controller);
    const contents = activeView(controller).webContents as any;

    expect(contents.windowOpenHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(contents.windowOpenHandler!({ url: 'https://waimao.office.163.com/company/42' })).toEqual({ action: 'deny' });
    const state = (controller as unknown as { state: any }).state;
    expect(state.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'waimao']);
    expect(electron.views.at(-1)!.webContents.loadURL).toHaveBeenCalledWith('https://waimao.office.163.com/company/42');

    expect(contents.windowOpenHandler!({ url: 'https://accounts.google.com/login' })).toMatchObject({ action: 'allow' });
  });

  it('sleeps on close: keeps tabs in memory and opens another tab on the next open', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    completeLoad(controller);
    controller.setVisible(true);
    const firstView = activeView(controller);
    expect(firstView.visible).toBe(true);

    expect(controller.close()).toMatchObject({ ok: true });
    expect(firstView.visible).toBe(false);
    let state = (controller as unknown as { state: any }).state;
    expect(state.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao']);
    expect(state.activeTabId).toBe(first.data.activeTabId);

    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    completeLoad(controller);
    controller.setVisible(true);
    state = (controller as unknown as { state: any }).state;
    expect(state.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(state.activeTabId).toBe(second.data.activeTabId);
    expect(firstView.visible).toBe(false);
    expect(activeView(controller).visible).toBe(true);
  });

  it('keeps visibility intent when opening another site after sleep', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    completeLoad(controller);
    controller.setVisible(true);
    const waimaoView = activeView(controller);
    expect(waimaoView.visible).toBe(true);

    expect(controller.close()).toMatchObject({ ok: true });
    expect(waimaoView.visible).toBe(false);
    expect(controller.setVisible(true)).toMatchObject({ ok: true });

    const second = controller.open('wto', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    completeLoad(controller);
    const wtoView = activeView(controller);

    expect(second.data.tabs.map(tab => tab.siteId)).toEqual(['waimao', 'wto']);
    expect(second.data.activeTabId).toBe(second.data.tabs[1]!.id);
    expect(waimaoView.visible).toBe(false);
    expect(wtoView.visible).toBe(true);
  });

  it('keeps a newly opened site hidden when the renderer requested hidden', () => {
    const controller = createController();
    const first = controller.open('waimao', { width: 800, height: 600 });
    if (!first.ok) throw new Error('open failed');
    completeLoad(controller);
    expect(controller.setVisible(false)).toMatchObject({ ok: true });

    const second = controller.open('wto', { width: 800, height: 600 });
    if (!second.ok) throw new Error('open failed');
    completeLoad(controller);
    const wtoView = activeView(controller);
    expect(wtoView.visible).toBe(false);

    expect(controller.setVisible(true)).toMatchObject({ ok: true });
    expect(wtoView.visible).toBe(true);
  });
});
