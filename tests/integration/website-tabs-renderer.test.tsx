// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WEBSITE_BROWSER_CHANNELS, WEBSITE_BROWSER_EVENT } from '../../src/shared/websites';
import { WebsiteBrowserPage } from '../../src/renderer/pages/leads/WebsiteBrowserPage';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

interface TestTab {
  id: string;
  siteId: string;
  url: string;
  title: string;
}

interface TestBrowserState {
  siteId: string;
  status: 'loading' | 'ready' | 'failed';
  title: string;
  displayUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  revision: number;
  tabs: TestTab[];
  activeTabId: string | null;
  maxTabs: number;
}

const TABS: TestTab[] = [
  { id: 'tab-waimao', siteId: 'waimao', url: 'https://waimao.office.163.com/', title: '网易外贸通' },
  { id: 'tab-linkedin', siteId: 'linkedin', url: 'https://www.linkedin.com/', title: 'LinkedIn 领英客户线索' },
  { id: 'tab-wca', siteId: 'wca', url: 'https://www.wcaworld.com/', title: 'WCA 世界货物运输联盟' },
];

function browserState(overrides: Partial<TestBrowserState> = {}): TestBrowserState {
  return {
    siteId: 'waimao',
    status: 'ready',
    title: '网易外贸通',
    displayUrl: 'https://waimao.office.163.com/',
    canGoBack: false,
    canGoForward: false,
    revision: 1,
    tabs: TABS,
    activeTabId: 'tab-waimao',
    maxTabs: 5,
    ...overrides,
  };
}

const sleep = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

describe('website browser tabs', () => {
  let root: Root;
  let host: HTMLDivElement;
  let listeners: Map<string, Set<(payload: unknown) => void>>;
  let state: TestBrowserState;
  let invoke: ReturnType<typeof vi.fn>;

  const emit = (payload: TestBrowserState) => {
    for (const callback of listeners.get(WEBSITE_BROWSER_EVENT) ?? []) callback(payload);
  };

  const mount = async (siteId = 'waimao') => {
    await act(async () => {
      root.render(<WebsiteBrowserPage siteId={siteId} />);
      await sleep();
    });
  };

  const callsFor = (channel: string) => invoke.mock.calls.filter(([called]) => called === channel);

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    listeners = new Map();
    state = browserState();
    navigate.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });

    invoke = vi.fn(async (channel: string) => {
      if (channel === WEBSITE_BROWSER_CHANNELS.open) return { ok: true, data: state };
      return { ok: true, data: null };
    });
    const on = vi.fn((channel: string, callback: (payload: unknown) => void) => {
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
    await act(async () => root.unmount());
    host.remove();
    delete (window as typeof window & { api?: unknown }).api;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders tabs, marks the active tab, and switches through activateTab', async () => {
    await mount();

    const tabs = Array.from(host.querySelectorAll<HTMLElement>('.website-browser-tab'));
    expect(tabs).toHaveLength(3);
    expect(tabs.map(tab => tab.dataset.tabId)).toEqual(['tab-waimao', 'tab-linkedin', 'tab-wca']);
    expect(tabs[0]?.classList.contains('is-active')).toBe(true);
    expect(tabs[0]?.querySelector('[role="tab"]')?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.querySelector('.website-browser-tab-title')?.textContent).toBe('LinkedIn 领英客户线索');

    await act(async () => {
      tabs[1]?.querySelector<HTMLButtonElement>('[role="tab"]')?.click();
      await sleep();
    });

    expect(invoke).toHaveBeenCalledWith('websiteBrowser:activateTab', { tabId: 'tab-linkedin' });
    expect(host.querySelector('[data-tab-id="tab-linkedin"]')?.classList.contains('is-active')).toBe(true);
  });

  it('navigates to the replacement site when the active tab is closed', async () => {
    const tabs = [
      TABS[0],
      { id: 'tab-wto', siteId: 'wto', url: 'https://www.wto.org/', title: 'WTO' },
    ];
    state = browserState({ siteId: 'wto', tabs, activeTabId: 'tab-wto' });
    await mount('wto');
    navigate.mockClear();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-tab-id="tab-wto"] .website-browser-tab-close')!.click();
      await sleep();
    });

    expect(navigate).toHaveBeenCalledWith({
      to: '/leads/browser/$siteId',
      params: { siteId: 'waimao' },
      replace: true,
    });
  });

  it('navigates when another tab becomes active', async () => {
    const tabs = [
      TABS[0],
      { id: 'tab-wto', siteId: 'wto', url: 'https://www.wto.org/', title: 'WTO' },
    ];
    state = browserState({ tabs, activeTabId: 'tab-waimao' });
    await mount();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-tab-id="tab-wto"] [role="tab"]')!.click();
      await sleep();
    });

    expect(navigate).toHaveBeenCalledWith({
      to: '/leads/browser/$siteId',
      params: { siteId: 'wto' },
      replace: true,
    });
  });

  it('resends visibility and bounds when the active tab changes, but not for the same tab', async () => {
    await mount();
    await vi.waitFor(() => {
      expect(callsFor(WEBSITE_BROWSER_CHANNELS.setVisible).at(-1)?.[1]).toEqual({ visible: true });
    });
    const visibleCount = callsFor(WEBSITE_BROWSER_CHANNELS.setVisible).length;
    const boundsCount = callsFor(WEBSITE_BROWSER_CHANNELS.setBounds).length;

    state = browserState({
      siteId: 'linkedin',
      title: 'LinkedIn 领英客户线索',
      displayUrl: 'https://www.linkedin.com/',
      revision: 2,
      activeTabId: 'tab-linkedin',
    });
    await act(async () => {
      emit(state);
      await sleep();
    });
    await act(async () => {
      await sleep(50);
    });

    expect(callsFor(WEBSITE_BROWSER_CHANNELS.setVisible)).toHaveLength(visibleCount + 1);
    expect(callsFor(WEBSITE_BROWSER_CHANNELS.setVisible).at(-1)?.[1]).toEqual({ visible: true });
    expect(callsFor(WEBSITE_BROWSER_CHANNELS.setBounds)).toHaveLength(boundsCount + 1);

    const repeatedVisibleCount = callsFor(WEBSITE_BROWSER_CHANNELS.setVisible).length;
    const repeatedBoundsCount = callsFor(WEBSITE_BROWSER_CHANNELS.setBounds).length;
    state = browserState({ ...state, revision: 3 });
    await act(async () => {
      emit(state);
      await sleep(50);
    });

    expect(callsFor(WEBSITE_BROWSER_CHANNELS.setVisible)).toHaveLength(repeatedVisibleCount);
    expect(callsFor(WEBSITE_BROWSER_CHANNELS.setBounds)).toHaveLength(repeatedBoundsCount);
  });

  it('returns to navigation when the last tab is closed', async () => {
    state = browserState({
      tabs: [TABS[0]],
      activeTabId: 'tab-waimao',
    });
    await mount();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-tab-id="tab-waimao"] .website-browser-tab-close')!.click();
      await sleep();
    });

    expect(navigate).toHaveBeenCalledWith({ to: '/leads/navigation', replace: true });
  });

  it('does not navigate while the route and active tab site agree', async () => {
    await mount();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('closes a tab through closeTab and supports middle-click close', async () => {
    await mount();

    const linkedinClose = host.querySelector<HTMLButtonElement>('[data-tab-id="tab-linkedin"] .website-browser-tab-close');
    expect(linkedinClose).not.toBeNull();
    await act(async () => {
      linkedinClose!.click();
      await sleep();
    });
    expect(invoke).toHaveBeenCalledWith('websiteBrowser:closeTab', { tabId: 'tab-linkedin' });

    const wca = host.querySelector<HTMLElement>('[data-tab-id="tab-wca"]')!;
    await act(async () => {
      wca.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
      await sleep();
    });
    expect(invoke).toHaveBeenCalledWith('websiteBrowser:closeTab', { tabId: 'tab-wca' });
  });

  it('keeps a stable empty state when activeTabId is null', async () => {
    state = browserState({ tabs: [], activeTabId: null });
    await mount();

    expect(host.querySelector('.website-browser-tab-empty')?.textContent).toBe('暂无打开的标签');
    expect(host.querySelector('.website-browser-tabbar')).not.toBeNull();
    expect(host.querySelector('.website-browser-toolbar')).not.toBeNull();
  });

  it('hides the new-tab entry once tabs reach maxTabs', async () => {
    const tabs: TestTab[] = Array.from({ length: 5 }, (_, index) => ({
      id: `tab-${index}`,
      siteId: index === 0 ? 'waimao' : 'linkedin',
      url: 'https://www.linkedin.com/',
      title: `标签 ${index + 1}`,
    }));
    state = browserState({ tabs, activeTabId: 'tab-0', maxTabs: 5 });
    await mount();

    expect(host.querySelectorAll('.website-browser-tab')).toHaveLength(5);
    expect(host.querySelector('.website-browser-tab-add')).toBeNull();

    state = browserState({ tabs: TABS, activeTabId: 'tab-waimao', maxTabs: 5, revision: 2 });
    await act(async () => {
      emit(state);
      await sleep();
    });
    expect(host.querySelector('.website-browser-tab-add')).not.toBeNull();
  });
});
