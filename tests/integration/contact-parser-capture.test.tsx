// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContactParserPanel } from '../../src/renderer/pages/leads/ContactParserPanel';
import type { CapturedContactList } from '../../src/shared/website-contact-capture';

const CONTACT_TEXT = [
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

const sleep = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function captured(overrides: Partial<CapturedContactList> = {}): { ok: true; data: CapturedContactList } {
  return {
    ok: true,
    data: {
      text: CONTACT_TEXT,
      company: '宁波外贸',
      url: 'https://waimao.office.163.com/company/1',
      count: 2,
      ...overrides,
    },
  };
}

describe('contact parser page capture', () => {
  let root: Root;
  let host: HTMLDivElement;

  const renderPanel = async (props: {
    open: boolean;
    readPage: () => Promise<unknown>;
    initialCapture?: CapturedContactList;
    captureNonce?: number;
  }) => {
    await act(async () => {
      root.render(
        <ContactParserPanel
          open={props.open}
          readPage={props.readPage as never}
          initialCapture={props.initialCapture}
          captureNonce={props.captureNonce}
          onClose={() => {}}
        />,
      );
      await sleep();
    });
  };

  const clickRead = async () => {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find(candidate => candidate.textContent?.includes('读取本页'));
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
      await sleep();
    });
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('reads the page when opened, parses contacts, fills company, and clears the textarea', async () => {
    const readPage = vi.fn(async () => captured());

    await renderPanel({ open: false, readPage });
    expect(readPage).not.toHaveBeenCalled();

    await renderPanel({ open: true, readPage });
    await act(async () => { await sleep(); });

    expect(readPage).toHaveBeenCalledTimes(1);
    const rows = Array.from(host.querySelectorAll('.contact-parser-table tbody tr'));
    expect(rows).toHaveLength(2);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('zhang@example.com');
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('li@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('宁波外贸');
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
    expect(host.querySelector('.contact-parser-toast')?.textContent).toBe('已识别 2 个联系人');
  });

  it('keeps existing contacts when a manual read reports no contacts', async () => {
    const readPage = vi.fn()
      .mockResolvedValueOnce(captured())
      .mockResolvedValueOnce(captured({ text: '', company: '', count: 0 }));

    await renderPanel({ open: true, readPage });
    await act(async () => { await sleep(); });
    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);

    await clickRead();

    expect(readPage).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);
    expect(host.querySelector('.contact-parser-toast')?.textContent).toBe('当前页面没有识别到联系人');
  });

  it('shows the read error and keeps existing contacts when a manual read fails', async () => {
    const readPage = vi.fn()
      .mockResolvedValueOnce(captured())
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL', message: '页面还没准备好' } });

    await renderPanel({ open: true, readPage });
    await act(async () => { await sleep(); });
    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);

    await clickRead();

    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);
    expect(host.querySelector('.contact-parser-toast')?.textContent).toBe('页面还没准备好');
  });

  it('reads again when the manual button is clicked', async () => {
    const readPage = vi.fn(async () => captured());

    await renderPanel({ open: true, readPage });
    await act(async () => { await sleep(); });
    expect(readPage).toHaveBeenCalledTimes(1);

    await clickRead();
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('applies a background capture without reading the page again or showing a toast', async () => {
    const readPage = vi.fn(async () => captured());

    await renderPanel({ open: true, readPage, initialCapture: captured().data });

    expect(readPage).not.toHaveBeenCalled();
    expect(host.querySelectorAll('.contact-parser-table tbody tr')).toHaveLength(2);
    expect(host.querySelector('.contact-parser-table')?.textContent).toContain('zhang@example.com');
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('宁波外贸');
    expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
    expect(host.querySelector('.contact-parser-toast')?.textContent).toBe('');
  });

  it('does not apply a capture twice when the nonce and content key are unchanged', async () => {
    const readPage = vi.fn(async () => captured());
    const first = captured({ company: '宁波外贸' }).data;
    const sameKey = captured({ company: '宁波外贸' }).data;

    await renderPanel({ open: true, readPage, initialCapture: first, captureNonce: 7 });
    expect(host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')?.value).toBe('宁波外贸');

    const company = host.querySelector<HTMLInputElement>('input[placeholder="公司名"]')!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(company, '手工公司');
      company.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep();
    });

    await renderPanel({ open: true, readPage, initialCapture: sameKey, captureNonce: 7 });

    expect(company.value).toBe('手工公司');
    expect(readPage).not.toHaveBeenCalled();
  });
});
