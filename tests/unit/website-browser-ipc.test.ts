import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  return {
    handlers,
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
      handlers.set(channel, handler);
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
    openExternal: vi.fn(async () => undefined),
    controller: {
      open: vi.fn((_siteId: string, _bounds: unknown) => ({ ok: true as const, data: { siteId: 'wca' } })),
      activateTab: vi.fn((tabId: string) => ({ ok: true as const, data: { activeTabId: tabId } })),
      closeTab: vi.fn((tabId: string) => ({ ok: true as const, data: { activeTabId: null, closed: tabId } })),
      setBounds: vi.fn((bounds: unknown) => ({ ok: true as const, data: bounds })),
      setVisible: vi.fn((visible: boolean) => ({ ok: true as const, data: { visible } })),
      command: vi.fn((command: string) => ({ ok: true as const, data: { command } })),
      close: vi.fn(() => ({ ok: true as const, data: undefined })),
      startContactWatch: vi.fn((_siteId: string) => ({ ok: true as const, data: undefined })),
      stopContactWatch: vi.fn(() => undefined),
    },
  };
});

vi.mock('electron', () => ({
  ipcMain: { handle: fixture.handle, removeHandler: fixture.removeHandler },
  shell: { openExternal: fixture.openExternal },
}));

import { IPC } from '../../src/main/contract';
import { registerWebsiteBrowserIpc } from '../../src/main/transport/website-browser.ipc';
import { WEBSITE_BROWSER_CHANNELS } from '../../src/shared/websites';

const controller = fixture.controller as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0];
const handler = (channel: string) => fixture.handlers.get(channel)!;

describe('website browser IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.handlers.clear();
    registerWebsiteBrowserIpc(controller);
  });

  it('registers every shared channel after removing stale handlers', () => {
    const channels = Object.values(WEBSITE_BROWSER_CHANNELS);
    expect(IPC.WEBSITE_BROWSER).toBe(WEBSITE_BROWSER_CHANNELS);
    // 注册顺序不是契约；这里只要求每个共享通道都被摘除并重新注册。
    expect(fixture.removeHandler.mock.calls.map(([channel]) => channel).sort()).toEqual([...channels].sort());
    expect(fixture.handle.mock.calls.map(([channel]) => channel).sort()).toEqual([...channels].sort());

    const lastRemove = Math.max(...fixture.removeHandler.mock.invocationCallOrder);
    const firstHandle = Math.min(...fixture.handle.mock.invocationCallOrder);
    expect(lastRemove).toBeLessThan(firstHandle);
  });

  it('validates and forwards open and window layout payloads', async () => {
    const bounds = { x: 1, y: 2, width: 800, height: 600 };
    expect(await handler(WEBSITE_BROWSER_CHANNELS.open)(null, { siteId: 'WCA', bounds })).toMatchObject({ ok: true });
    expect(fixture.controller.open).toHaveBeenCalledWith('WCA', bounds);

    expect(await handler(WEBSITE_BROWSER_CHANNELS.open)(null, { siteId: '', bounds })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    expect(await handler(WEBSITE_BROWSER_CHANNELS.open)(null, { siteId: 'wca' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    expect(await handler(WEBSITE_BROWSER_CHANNELS.open)(null, { siteId: 'wca', bounds: { width: '800' } })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    expect(await handler(WEBSITE_BROWSER_CHANNELS.setBounds)(null, bounds)).toMatchObject({ ok: true, data: bounds });
    expect(fixture.controller.setBounds).toHaveBeenCalledWith(bounds);
    expect(await handler(WEBSITE_BROWSER_CHANNELS.setBounds)(null, null)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
  });

  it('validates visibility commands and close without leaking exceptions', async () => {
    expect(await handler(WEBSITE_BROWSER_CHANNELS.setVisible)(null, { visible: true })).toMatchObject({ ok: true });
    expect(fixture.controller.setVisible).toHaveBeenCalledWith(true);
    expect(await handler(WEBSITE_BROWSER_CHANNELS.setVisible)(null, { visible: 'yes' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    expect(await handler(WEBSITE_BROWSER_CHANNELS.command)(null, { command: 'home' })).toMatchObject({ ok: true });
    expect(fixture.controller.command).toHaveBeenCalledWith('home');
    expect(await handler(WEBSITE_BROWSER_CHANNELS.command)(null, { command: 'execute' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    fixture.controller.open.mockImplementationOnce(() => {
      throw new Error('view failed');
    });
    expect(await handler(WEBSITE_BROWSER_CHANNELS.open)(null, { siteId: 'wca', bounds: {} })).toMatchObject({
      ok: false,
      error: { code: 'INTERNAL', message: '网站浏览操作失败' },
    });

    expect(await handler(WEBSITE_BROWSER_CHANNELS.close)(null)).toMatchObject({ ok: true });
  });

  it('validates and forwards tab activate and close requests', async () => {
    expect(await handler(WEBSITE_BROWSER_CHANNELS.activateTab)(null, { tabId: 'tab-1' })).toMatchObject({ ok: true });
    expect(fixture.controller.activateTab).toHaveBeenCalledWith('tab-1');
    expect(await handler(WEBSITE_BROWSER_CHANNELS.activateTab)(null, { tabId: '' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });

    expect(await handler(WEBSITE_BROWSER_CHANNELS.closeTab)(null, { tabId: 'tab-1' })).toMatchObject({ ok: true });
    expect(fixture.controller.closeTab).toHaveBeenCalledWith('tab-1');
    expect(await handler(WEBSITE_BROWSER_CHANNELS.closeTab)(null, {})).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
  });

  it('validates and forwards contact watch start and stop', async () => {
    expect(await handler(WEBSITE_BROWSER_CHANNELS.startContactWatch)(null, { siteId: 'waimao' })).toMatchObject({ ok: true });
    expect(fixture.controller.startContactWatch).toHaveBeenCalledWith('waimao');

    expect(await handler(WEBSITE_BROWSER_CHANNELS.startContactWatch)(null, { siteId: 'wca' })).toEqual({
      ok: false,
      error: { code: 'NOT_SUPPORTED', message: '该网站不支持读取联系人' },
    });
    expect(await handler(WEBSITE_BROWSER_CHANNELS.startContactWatch)(null, {})).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: '网站标识无效' },
    });

    expect(await handler(WEBSITE_BROWSER_CHANNELS.stopContactWatch)(null, { siteId: 'waimao' })).toEqual({ ok: true, data: undefined });
    expect(fixture.controller.stopContactWatch).toHaveBeenCalledTimes(1);
    expect(await handler(WEBSITE_BROWSER_CHANNELS.stopContactWatch)(null, {})).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: '网站标识无效' },
    });
  });

  it('opens only catalog sites in the system browser', async () => {
    expect(await handler(WEBSITE_BROWSER_CHANNELS.openExternal)(null, { siteId: 'wca' })).toMatchObject({ ok: true });
    expect(fixture.openExternal).toHaveBeenCalledWith('https://www.wcaworld.com/');

    fixture.openExternal.mockClear();
    expect(await handler(WEBSITE_BROWSER_CHANNELS.openExternal)(null, { url: 'https://evil.example/' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    expect(await handler(WEBSITE_BROWSER_CHANNELS.openExternal)(null, { siteId: 'not-in-catalog' })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_SITE' },
    });
    expect(fixture.openExternal).not.toHaveBeenCalled();

    fixture.openExternal.mockRejectedValueOnce(new Error('no browser'));
    expect(await handler(WEBSITE_BROWSER_CHANNELS.openExternal)(null, { siteId: 'wca' })).toMatchObject({
      ok: false,
      error: { code: 'OPEN_EXTERNAL_FAILED' },
    });
  });
});
