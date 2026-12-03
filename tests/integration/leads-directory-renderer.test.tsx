// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WEBSITE_CATALOG } from '../../src/shared/websites';
import { WebsiteDirectoryPage } from '../../src/renderer/pages/leads/WebsiteDirectoryPage';
import { websiteIconUrl } from '../../src/renderer/pages/leads/website-icons';

const navigation = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigation.navigate }));

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('website directory renderer', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.localStorage.clear();
    navigation.navigate.mockClear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<WebsiteDirectoryPage />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    window.localStorage.clear();
    delete (window as typeof window & { api?: unknown }).api;
  });

  it('renders the local catalog as accessible cards with parsed hosts', () => {
    expect(host.querySelector('h1')?.textContent).toBe('外贸导航');
    expect(host.querySelector('input[aria-label="搜索网站"]')).not.toBeNull();
    const cards = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-card'));
    expect(cards).toHaveLength(WEBSITE_CATALOG.length);
    expect(cards[0]?.tagName).toBe('BUTTON');
    expect(cards[0]?.querySelector('.website-directory-host')?.textContent).toBe('waimao.office.163.com');
    const waimao = cards.find(card => card.textContent?.includes('网易外贸通'));
    const tool = waimao?.querySelector('.website-directory-tool');
    expect(tool?.getAttribute('title')).toBe('客户线索整理');
    expect(host.querySelectorAll('.website-directory-tool')).toHaveLength(1);
    expect(host.textContent).not.toMatch(/抓取|导入|同步/);
  });

  it('searches names and aliases, then shows an empty state', async () => {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索网站"]')!;
    await setInputValue(input, '领英');
    let cards = Array.from(host.querySelectorAll('.website-directory-card'));
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toContain('LinkedIn');

    await setInputValue(input, 'no-such-site-xyz');
    cards = Array.from(host.querySelectorAll('.website-directory-card'));
    expect(cards).toHaveLength(0);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('没有找到匹配的网站');
  });

  it('filters by category and navigates a selected site into the embedded browser', async () => {
    const customs = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-categories button'))
      .find(button => button.textContent === '关务与合规')!;
    await act(async () => customs.click());
    const cards = Array.from(host.querySelectorAll<HTMLElement>('.website-directory-card'));
    expect(cards).toHaveLength(3);
    expect(cards.every(card => card.dataset.category === 'customs-compliance')).toBe(true);

    const all = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-categories button'))
      .find(button => button.textContent === '全部')!;
    await act(async () => all.click());
    const waimao = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-card'))
      .find(card => card.textContent?.includes('网易外贸通'))!;
    await act(async () => waimao.click());
    expect(navigation.navigate).toHaveBeenCalledWith({
      to: '/leads/browser/$siteId',
      params: { siteId: 'waimao' },
    });
  });

  it('shows the tab limit notice instead of navigating when open returns TAB_LIMIT', async () => {
    const invoke = vi.fn(async () => ({
      ok: false,
      error: { code: 'TAB_LIMIT', message: 'tab limit reached' },
    }));
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    const waimao = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-card'))
      .find(card => card.textContent?.includes('网易外贸通'))!;

    await act(async () => {
      waimao.click();
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalledWith('websiteBrowser:open', expect.objectContaining({ siteId: 'waimao' }));
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(host.querySelector('.website-directory-notice')?.textContent).toBe('最多同时打开 5 个标签页');
  });

  it('renders bundled site icons and keeps the glyph for sites without one', () => {
    const glyphOf = (name: string) => Array.from(name.trim())[0];
    const cards = Array.from(host.querySelectorAll<HTMLElement>('.website-directory-card'));
    const iconEntries = WEBSITE_CATALOG.filter(entry => websiteIconUrl(entry.id));
    expect(iconEntries.length).toBeGreaterThan(0);

    WEBSITE_CATALOG.forEach(entry => {
      const card = cards.find(item => item.dataset.siteId === entry.id);
      expect(card, entry.id).toBeTruthy();
      const image = card?.querySelector<HTMLImageElement>('img.website-directory-icon');
      const mark = card?.querySelector('.website-directory-mark');
      if (websiteIconUrl(entry.id)) {
        expect(image?.getAttribute('src'), entry.id).toBeTruthy();
        expect(image?.getAttribute('alt')).toBe('');
        expect(mark?.textContent).toBe('');
      } else {
        expect(image, entry.id).toBeNull();
        expect(mark?.textContent).toBe(glyphOf(entry.name));
      }
    });
  });

  it('falls back to the glyph when a bundled icon fails to load', async () => {
    const index = WEBSITE_CATALOG.findIndex(entry => websiteIconUrl(entry.id));
    expect(index).toBeGreaterThanOrEqual(0);
    const entry = WEBSITE_CATALOG[index];
    const card = Array.from(host.querySelectorAll<HTMLElement>('.website-directory-card'))
      .find(item => item.dataset.siteId === entry.id);
    expect(card).toBeTruthy();
    const image = card?.querySelector<HTMLImageElement>('img.website-directory-icon');
    expect(image).not.toBeNull();

    await act(async () => {
      image!.dispatchEvent(new Event('error', { bubbles: true }));
    });

    expect(card?.querySelector('img.website-directory-icon')).toBeNull();
    expect(card?.querySelector('.website-directory-mark')?.textContent).toBe(Array.from(entry.name.trim())[0]);
    expect(card?.querySelector('.website-directory-mark')?.classList.contains('is-icon')).toBe(false);
  });

  it('records the selected site in account-scoped recent history', async () => {
    const qcc = host.querySelector<HTMLButtonElement>('.website-directory-card[data-site-id="qcc"]');
    expect(qcc).not.toBeNull();

    await act(async () => {
      qcc!.click();
      await Promise.resolve();
    });

    expect(navigation.navigate).toHaveBeenCalledWith({
      to: '/leads/browser/$siteId',
      params: { siteId: 'qcc' },
    });
    expect(host.querySelector('.website-directory-recent-list')?.textContent).toContain('企查查');
    expect(window.localStorage.getItem('prospector.website-directory.recent.v1:local')).toContain('qcc');
  });
});
