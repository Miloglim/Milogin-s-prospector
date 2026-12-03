// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WEBSITE_BROWSER_CHANNELS, WEBSITE_BROWSER_EVENT, type WebsiteBrowserState } from '../../src/shared/websites';
import type { CapturedContactList } from '../../src/shared/website-contact-capture';
import { WebsiteBrowserPage } from '../../src/renderer/pages/leads/WebsiteBrowserPage';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

const COMPANY_ONE = [
  '张伟',
  '销售经理',
  'zhang@example.com',
  '+86 138 0000 0000',
  '采购',
  '',
  '李娜',
  '采购经理',
  'li@example.com',
  '+86 139 0000 0000',
  '贸易',
].join('\n');

const COMPANY_TWO = [
  '王强',
  '采购总监',
  'wang@example.com',
  '+86 137 0000 0000',
  '合作',
].join('\n');

const sleep = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

function browserState(overrides: Partial<WebsiteBrowserState> = {}): WebsiteBrowserState {
  return {
    siteId: 'waimao',
    status: 'ready',
    title: '网易外贸通',
    displayUrl: 'https://waimao.office.163.com/company/1',
    canGoBack: false,
    canGoForward: false,
    revision: 1,
    tabs: [{ id: 'tab-waimao', siteId: 'waimao', url: 'https://waimao.office.163.com/', title: '网易外贸通' }],
    activeTabId: 'tab-waimao',
    maxTabs: 5,
    ...overrides,
  };
}

function capture(
  url: string,
  text: string,
  company: string,
  count: number,
): CapturedContactList {
  return { url, text, company, count };
}

describe('contact parser automatic capture', () => {
  let root: Root;
  let host: HTMLDivElement;
  let listeners: Map<string, Set<(payload: unknown) => void>>;
  let readResults: CapturedContactList[];
  let readCalls: number;

  const emit = (payload: WebsiteBrowserState) => {
    for (const listener of listeners.get(WEBSITE_BROWSER_EVENT) ?? []) listener(payload);
  };

  const emitContacts = (payload: { siteId: string; capture: CapturedContactList }) => {
    for (const listener of listeners.get('websiteBrowser:contacts') ?? []) listener(payload);
  };

  const flush = async (ms = 80) => {
    await act(async () => { await sleep(ms); });
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    listeners = new Map();
    navigate.mockClear();
    readResults = [];
    readCalls = 0;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });

    const invoke = vi.fn(async (channel: string) => {
      if (channel === WEBSITE_BROWSER_CHANNELS.open) return { ok: true, data: browserState() };
      if (channel === WEBSITE_BROWSER_CHANNELS.readContacts) {
        const data = readResults[readCalls];
        readCalls += 1;
        return data ? { ok: true, data } : { ok: false, error: { code: 'NOT_AVAILABLE', message: '没有可读取的页面' } };
      }
      return { ok: true, data: null };
    });
    const on = vi.fn((_channel: string, callback: (payload: unknown) => void) => {
      const callbacks = listeners.get(_channel) ?? new Set();
      callbacks.add(callback);
      listeners.set(_channel, callbacks);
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

  const mount = async () => {
    await act(async () => {
      root.render(<WebsiteBrowserPage siteId="waimao" />);
      await sleep(60);
    });
  };

  const setInputValue = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep();
    });
  };

  it('opens the panel with parsed rows when the page probe finds contacts, using one read', async () => {
    readResults = [capture('https://waimao.office.163.com/company/1', COMPANY_ONE, '宁波外贸', 2)];

    await mount();
    await flush();

    const panel = host.querySelector<HTMLElement>('.contact-parser-panel');
    expect(panel).not.toBeNull();
    expect(panel?.hidden).toBe(false);
    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('zhang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('宁波外贸');
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
    expect(host.querySelector('.contact-parser-toast')?.textContent).toBe('');
    expect(readCalls).toBe(1);
  });

  it('keeps the panel closed and silent when the page probe finds no contacts', async () => {
    readResults = [capture('https://waimao.office.163.com/', '', '', 0)];

    await mount();
    await flush(150);

    expect(host.querySelector('.contact-parser-panel')).toBeNull();
    expect(host.querySelector('.contact-parser-toast')).toBeNull();
    expect(readCalls).toBe(1);
  });

  it('does not reopen on a dismissed URL but opens again after the URL changes', async () => {
    readResults = [
      capture('https://waimao.office.163.com/company/1', COMPANY_ONE, '宁波外贸', 2),
      capture('https://waimao.office.163.com/company/2', COMPANY_TWO, '上海外贸', 1),
    ];

    await mount();
    await flush();
    const panel = host.querySelector<HTMLElement>('.contact-parser-panel')!;
    expect(panel.hidden).toBe(false);

    await act(async () => {
      panel.querySelector<HTMLButtonElement>('[aria-label="收起客户线索整理"]')!.click();
      await sleep();
    });
    expect(panel.hidden).toBe(true);

    await act(async () => {
      emit(browserState({ revision: 2 }));
      await sleep();
    });
    expect(panel.hidden).toBe(true);
    expect(readCalls).toBe(1);

    await act(async () => {
      emit(browserState({
        revision: 3,
        displayUrl: 'https://waimao.office.163.com/company/2',
      }));
      await sleep(1000);
    });

    expect(readCalls).toBe(2);
    expect(panel.hidden).toBe(false);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('wang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('上海外贸');
  });

  it('replaces an open panel when a capture event reports a second company', async () => {
    const url = 'https://waimao.office.163.com/company/1';
    readResults = [capture(url, COMPANY_ONE, '宁波外贸', 2)];

    await mount();
    await flush();
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('zhang@example.com');

    await act(async () => {
      emitContacts({ siteId: 'waimao', capture: capture(url, COMPANY_TWO, '上海外贸', 1) });
      await sleep();
    });

    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('wang@example.com');
    expect(host.querySelector('.contact-parser-table')?.textContent).not.toContain('zhang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('上海外贸');
    expect(readCalls).toBe(1);
  });

  it('opens a closed panel when a capture event finds contacts', async () => {
    const url = 'https://waimao.office.163.com/company/1';
    readResults = [capture(url, '', '', 0)];

    await mount();
    await flush();
    expect(host.querySelector('.contact-parser-panel')).toBeNull();

    await act(async () => {
      emitContacts({ siteId: 'waimao', capture: capture(url, COMPANY_TWO, '上海外贸', 1) });
      await sleep();
    });

    expect(host.querySelector<HTMLElement>('.contact-parser-panel')?.hidden).toBe(false);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('wang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('上海外贸');
  });

  it('keeps a dismissed company closed but opens when another company arrives', async () => {
    const url = 'https://waimao.office.163.com/company/1';
    readResults = [capture(url, COMPANY_ONE, '宁波外贸', 2)];

    await mount();
    await flush();
    const panel = host.querySelector<HTMLElement>('.contact-parser-panel')!;
    await act(async () => {
      panel.querySelector<HTMLButtonElement>('[aria-label="收起客户线索整理"]')!.click();
      await sleep();
    });
    expect(panel.hidden).toBe(true);

    await act(async () => {
      emitContacts({ siteId: 'waimao', capture: capture(url, COMPANY_ONE, '宁波外贸', 2) });
      await sleep();
    });
    expect(panel.hidden).toBe(true);

    await act(async () => {
      emitContacts({ siteId: 'waimao', capture: capture(url, COMPANY_TWO, '上海外贸', 1) });
      await sleep();
    });
    expect(panel.hidden).toBe(false);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('wang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('上海外贸');
  });

  it('does not reapply the same capture nonce on later renders', async () => {
    const url = 'https://waimao.office.163.com/company/1';
    readResults = [capture(url, COMPANY_ONE, '宁波外贸', 2)];

    await mount();
    await flush();
    expect(host.querySelector<HTMLElement>('.contact-parser-panel')?.hidden).toBe(false);

    const company = host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')!;
    await setInputValue(company, '手工公司');

    await act(async () => {
      emit(browserState({ revision: 2 }));
      await sleep();
    });

    expect(company.value).toBe('手工公司');
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('zhang@example.com');
  });
});
