// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WEBSITE_CATALOG } from '../../src/shared/websites';
import { WebsiteDirectoryPage } from '../../src/renderer/pages/leads/WebsiteDirectoryPage';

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
    navigation.navigate.mockClear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<WebsiteDirectoryPage />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('renders the local catalog as accessible cards with parsed hosts', () => {
    expect(host.querySelector('h1')?.textContent).toBe('外贸导航');
    expect(host.querySelector('input[aria-label="搜索网站"]')).not.toBeNull();
    const cards = Array.from(host.querySelectorAll<HTMLButtonElement>('.website-directory-card'));
    expect(cards).toHaveLength(WEBSITE_CATALOG.length);
    expect(cards[0]?.tagName).toBe('BUTTON');
    expect(cards[0]?.querySelector('.website-directory-host')?.textContent).toBe('waimao.office.163.com');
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
});
