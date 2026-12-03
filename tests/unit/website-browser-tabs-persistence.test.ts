import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => {
  class FakeWebContents {
    url = '';
    destroyed = false;
    handlers = new Map<string, (...args: any[]) => void>();
    loadURL = vi.fn(async (url: string) => {
      this.url = url;
    });
    executeJavaScript = vi.fn(async () => ({}));
    setUserAgent = vi.fn();
    setWindowOpenHandler = vi.fn();
    setZoomLevel = vi.fn();
    stop = vi.fn();
    reload = vi.fn();
    close = vi.fn(() => {
      this.destroyed = true;
    });
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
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

  const views: Array<{ webContents: FakeWebContents; visible: boolean }> = [];
  class FakeWebContentsView {
    webContents = new FakeWebContents();
    visible = false;
    setVisible = vi.fn((value: boolean) => {
      this.visible = value;
    });
    setBounds = vi.fn();
    setBorderRadius = vi.fn();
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

import { WebsiteBrowserController, WEBSITE_TABS_FILE, WEBSITE_TABS_VERSION } from '../../src/main/adapters/website-browser.adapter';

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

function createController(storageDir: string, states: any[] = []) {
  return new WebsiteBrowserController({
    getWindow: () => fakeWindow(),
    getIdentityKey: () => 'account-one',
    getStorageDir: () => storageDir,
    onState: state => states.push(state),
  });
}

function activeView(controller: WebsiteBrowserController) {
  const internals = controller as unknown as { activeTabId: string | null; tabs: Map<string, any> };
  return internals.tabs.get(internals.activeTabId!)!.view as { webContents: any };
}

function tabsFile(storageDir: string, identity: string) {
  const digest = createHash('sha256').update(identity).digest('hex');
  return join(storageDir, 'website-browser', digest, WEBSITE_TABS_FILE);
}

describe('website browser tab persistence', () => {
  let storageDir: string;

  beforeEach(() => {
    storageDir = mkdtempSync(join(tmpdir(), 'prospector-tabs-'));
    electron.views.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    rmSync(storageDir, { recursive: true, force: true });
  });

  function seedTwoTabs(controller: WebsiteBrowserController) {
    const first = controller.open('waimao', { width: 800, height: 600 });
    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!first.ok || !second.ok) throw new Error('open failed');
    activeView(controller).webContents.emit('did-stop-loading');
    activeView(controller).webContents.emit('page-title-updated', {}, 'LinkedIn');
    (controller as unknown as { flushPersist: () => void }).flushPersist();
    return { first, second };
  }

  it('round-trips tabs, titles, and the active tab', () => {
    const controller = createController(storageDir);
    const { second } = seedTwoTabs(controller);
    const file = tabsFile(storageDir, 'account-one');
    expect(existsSync(file)).toBe(true);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.version).toBe(WEBSITE_TABS_VERSION);
    expect(saved.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(saved.tabs[1].title).toBe('LinkedIn');
    expect(saved.activeTabId).toBe(second.data.activeTabId);

    electron.views.length = 0;
    const restored = createController(storageDir);
    expect(restored.handleIdentityChanged('account-one')).toMatchObject({ ok: true });
    const state = (restored as unknown as { state: any }).state;
    expect(state.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(state.tabs[1].title).toBe('LinkedIn');
    expect(state.activeTabId).toBe(second.data.activeTabId);
  });

  it('restores lazily: only the active tab calls loadURL', () => {
    const controller = createController(storageDir);
    seedTwoTabs(controller);

    electron.views.length = 0;
    const restored = createController(storageDir);
    restored.handleIdentityChanged('account-one');

    const loads = electron.views.map(view => view.webContents.loadURL.mock.calls.length);
    expect(loads).toEqual([0, 1]);
    expect(electron.views[1]!.webContents.loadURL).toHaveBeenCalledWith('https://www.linkedin.com/');
  });

  it('ignores a corrupted tab file without throwing', () => {
    const file = tabsFile(storageDir, 'account-one');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{not-json', 'utf8');

    const restored = createController(storageDir);
    expect(restored.handleIdentityChanged('account-one')).toMatchObject({ ok: true });
    const state = (restored as unknown as { state: any }).state;
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
  });

  it('does not carry tabs into another account', () => {
    const controller = createController(storageDir);
    seedTwoTabs(controller);

    const switched = controller.handleIdentityChanged('account-two');
    expect(switched).toMatchObject({ ok: true });
    const state = (controller as unknown as { state: any }).state;
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(existsSync(tabsFile(storageDir, 'account-one'))).toBe(true);
  });

  it('sleeps on close: keeps the disk file non-empty and restores both tabs after restart', () => {
    const controller = createController(storageDir);
    const first = controller.open('waimao', { width: 800, height: 600 });
    const second = controller.open('linkedin', { width: 800, height: 600 });
    if (!first.ok || !second.ok) throw new Error('open failed');
    activeView(controller).webContents.emit('did-stop-loading');
    controller.setVisible(true);

    expect(controller.close()).toMatchObject({ ok: true });
    const file = tabsFile(storageDir, 'account-one');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(saved.activeTabId).toBe(second.data.activeTabId);

    electron.views.length = 0;
    const restarted = createController(storageDir);
    restarted.handleIdentityChanged('account-one');
    const state = (restarted as unknown as { state: any }).state;
    expect(state.tabs.map((tab: any) => tab.siteId)).toEqual(['waimao', 'linkedin']);
    expect(state.activeTabId).toBe(second.data.activeTabId);
    expect(electron.views.map(view => view.webContents.loadURL.mock.calls.length)).toEqual([0, 1]);
  });

  it('writes an empty tab list only when the user closes the last tab', () => {
    const controller = createController(storageDir);
    const opened = controller.open('waimao', { width: 800, height: 600 });
    if (!opened.ok) throw new Error('open failed');
    expect(controller.closeTab(opened.data.activeTabId!)).toMatchObject({ ok: true });

    const saved = JSON.parse(readFileSync(tabsFile(storageDir, 'account-one'), 'utf8'));
    expect(saved.tabs).toEqual([]);
    expect(saved.activeTabId).toBeNull();
  });
});
