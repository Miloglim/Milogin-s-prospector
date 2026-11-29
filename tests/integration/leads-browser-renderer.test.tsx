// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WEBSITE_BROWSER_CHANNELS, WEBSITE_BROWSER_EVENT, type WebsiteBrowserState } from '../../src/shared/websites';
import { WebsiteBrowserPage } from '../../src/renderer/pages/leads/WebsiteBrowserPage';

interface ApiCall {
  kind: 'invoke' | 'subscribe';
  channel: string;
  payload?: unknown;
}

function browserState(overrides: Partial<WebsiteBrowserState> = {}): WebsiteBrowserState {
  return {
    siteId: 'waimao',
    status: 'ready',
    title: '网易外贸通',
    displayUrl: 'https://waimao.office.163.com/',
    canGoBack: false,
    canGoForward: false,
    revision: 1,
    ...overrides,
  };
}

const sleep = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

describe('website browser renderer', () => {
  let root: Root;
  let host: HTMLDivElement;
  let mounted: boolean;
  let resizeCallback: ResizeObserverCallback | undefined;
  let listeners: Map<string, Set<(payload: unknown) => void>>;
  let events: ApiCall[];
  let openResults: unknown[];
  let openCount: number;
  let invoke: ReturnType<typeof vi.fn>;

  const emit = (payload: unknown) => {
    for (const callback of listeners.get(WEBSITE_BROWSER_EVENT) ?? []) callback(payload);
  };

  const flush = async () => {
    await act(async () => { await sleep(); });
  };

  const mount = async () => {
    mounted = true;
    await act(async () => {
      root.render(<WebsiteBrowserPage siteId="waimao" />);
      await sleep();
    });
  };

  const setVisibleCalls = () => invoke.mock.calls
    .filter(([channel]) => channel === WEBSITE_BROWSER_CHANNELS.setVisible)
    .map(([, payload]) => payload);

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mounted = false;
    resizeCallback = undefined;
    listeners = new Map();
    events = [];
    openResults = [];
    openCount = 0;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    });

    invoke = vi.fn(async (channel: string, payload?: unknown) => {
      events.push({ kind: 'invoke', channel, payload });
      if (channel === WEBSITE_BROWSER_CHANNELS.open) {
        const result = openResults[Math.min(openCount, openResults.length - 1)] ?? { ok: true, data: browserState() };
        openCount += 1;
        return result;
      }
      return { ok: true, data: null };
    });

    const on = vi.fn((channel: string, callback: (payload: unknown) => void) => {
      events.push({ kind: 'subscribe', channel });
      const callbacks = listeners.get(channel) ?? new Set();
      callbacks.add(callback);
      listeners.set(channel, callbacks);
      return () => { callbacks.delete(callback); };
    });

    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    if (mounted) await act(async () => root.unmount());
    host.remove();
    document.querySelectorAll('.ant-dropdown,.ant-popover,.ant-modal-root,.ant-drawer,.ob-root,[data-native-view-occlude="true"]').forEach(element => element.remove());
    delete (window as typeof window & { api?: unknown }).api;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('subscribes before open, renders the toolbar without an address bar, and re-sends bounds', async () => {
    await mount();

    expect(events[0]).toMatchObject({ kind: 'subscribe', channel: WEBSITE_BROWSER_EVENT });
    expect(events[1]).toMatchObject({ kind: 'invoke', channel: WEBSITE_BROWSER_CHANNELS.open });
    expect(events[1]?.payload).toMatchObject({ siteId: 'waimao', bounds: { x: 0, y: 0, width: 0, height: 0 } });
    expect(host.querySelector('input')).toBeNull();
    for (const label of ['后退', '前进', '刷新', '主页', '用系统浏览器打开']) {
      expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
    }

    const hostElement = host.querySelector<HTMLElement>('[data-testid="website-browser-host"]')!;
    hostElement.getBoundingClientRect = () => ({ left: 12, top: 40, width: 720, height: 480 } as DOMRect);
    await act(async () => {
      resizeCallback?.([] as ResizeObserverEntry[], {} as ResizeObserver);
      await sleep();
    });
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(WEBSITE_BROWSER_CHANNELS.setBounds, {
        x: 12, y: 40, width: 720, height: 480,
      });
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="用系统浏览器打开"]')!.click();
      await sleep();
    });
    expect(invoke).toHaveBeenCalledWith(WEBSITE_BROWSER_CHANNELS.openExternal, { siteId: 'waimao' });
  });

  it('accepts only newer state revisions for the displayed safe origin', async () => {
    await mount();
    await act(async () => {
      emit(browserState({ revision: 5, displayUrl: 'https://www.linkedin.com/feed' }));
      await sleep();
    });
    expect(host.querySelector('.website-browser-origin')?.textContent).toBe('https://www.linkedin.com');

    await act(async () => {
      emit(browserState({ revision: 4, displayUrl: 'https://example.com/stale' }));
      await sleep();
    });
    expect(host.querySelector('.website-browser-origin')?.textContent).toBe('https://www.linkedin.com');
  });

  it('ignores an open response whose loading revision is behind an accepted ready event', async () => {
    let resolveOpen!: (value: unknown) => void;
    openResults = [new Promise<unknown>(resolve => { resolveOpen = resolve; })];
    await mount();

    await act(async () => {
      emit(browserState({ revision: 2, displayUrl: 'https://www.linkedin.com/feed' }));
      await sleep();
    });
    await vi.waitFor(() => expect(setVisibleCalls().at(-1)).toEqual({ visible: true }));
    const visibleCallCount = setVisibleCalls().length;

    await act(async () => {
      resolveOpen({
        ok: true,
        data: browserState({ status: 'loading', revision: 1, displayUrl: 'https://example.com/stale' }),
      });
      await sleep(40);
    });

    expect(setVisibleCalls()).toHaveLength(visibleCallCount);
    expect(setVisibleCalls().at(-1)).toEqual({ visible: true });
    expect(host.querySelector('.website-browser-origin')?.textContent).toBe('https://www.linkedin.com');
  });

  it('hides the native view for document changes and visible overlays, then restores it', async () => {
    await mount();
    await act(async () => {
      emit(browserState({ revision: 2 }));
      await sleep();
    });
    await vi.waitFor(() => expect(setVisibleCalls()).toContainEqual({ visible: true }));

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await sleep();
    });
    expect(setVisibleCalls().at(-1)).toEqual({ visible: false });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await sleep();
    });
    await vi.waitFor(() => expect(setVisibleCalls().at(-1)).toEqual({ visible: true }));

    const dropdown = document.createElement('div');
    dropdown.className = 'ant-dropdown';
    await act(async () => {
      document.body.append(dropdown);
      await sleep(30);
    });
    expect(setVisibleCalls().at(-1)).toEqual({ visible: false });

    await act(async () => {
      dropdown.remove();
      await sleep(30);
    });
    expect(setVisibleCalls().at(-1)).toEqual({ visible: true });
  });

  it('shows a failed panel, retries after closing the old view, and closes on unmount', async () => {
    openResults = [
      { ok: false, error: { code: 'NAVIGATION_FAILED', message: '网页打不开' } },
      { ok: true, data: browserState() },
    ];
    await mount();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('网页打不开'));

    const retry = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '重试')!;
    await act(async () => {
      retry.click();
      await sleep();
    });
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeNull());
    expect(openCount).toBe(2);

    const closeIndex = events.findIndex(event => event.channel === WEBSITE_BROWSER_CHANNELS.close);
    const secondOpenIndex = events.map(event => event.channel).lastIndexOf(WEBSITE_BROWSER_CHANNELS.open);
    expect(closeIndex).toBeGreaterThanOrEqual(0);
    expect(closeIndex).toBeLessThan(secondOpenIndex);

    await act(async () => { root.unmount(); await sleep(); });
    mounted = false;
    expect(invoke).toHaveBeenCalledWith(WEBSITE_BROWSER_CHANNELS.close);
  });
});
