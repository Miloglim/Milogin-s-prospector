// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContactParserPanel } from '../../src/renderer/pages/leads/ContactParserPanel';
import { ONLINE_CHANNELS } from '../../src/shared/online-crm';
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

function captured(): CapturedContactList {
  return {
    text: CONTACT_TEXT,
    company: '宁波外贸',
    url: 'https://waimao.office.163.com/company/1',
    count: 2,
  };
}

describe('contact parser custom field', () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;
  let writeText: ReturnType<typeof vi.fn>;

  const renderPanel = async () => {
    await act(async () => {
      root.render(
        <ContactParserPanel
          open
          initialCapture={captured()}
          onClose={() => {}}
        />,
      );
      await sleep();
    });
  };

  const clickButton = async (label: string) => {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find(candidate => candidate.textContent?.trim() === label || candidate.getAttribute('aria-label') === label);
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
      await sleep();
    });
  };

  const clickSelector = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
      await sleep();
    });
  };

  const setInput = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input!.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep();
    });
  };

  const addCustomField = async (name: string, value: string) => {
    await clickSelector('.contact-parser-add-field');
    const confirm = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => button.textContent?.trim() === '确定');
    expect(confirm?.disabled).toBe(true);
    await setInput('自定义字段名', name);
    await setInput('自定义字段值', value);
    await clickButton('确定');
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    invoke = vi.fn(async () => ({
      ok: true,
      data: { rows: [{ status: 'created' }, { status: 'created' }] },
    }));
    writeText = vi.fn(async () => {});
    (window as typeof window & { api: { invoke: ReturnType<typeof vi.fn> } }).api = { invoke };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    vi.stubGlobal('crypto', { randomUUID: () => 'custom-field-test-id' });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    delete (window as typeof window & { api?: unknown }).api;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('adds one uniform column, copies it only while visible, and imports it as a remark', async () => {
    await renderPanel();

    await addCustomField('区域', '东南亚');

    expect(host.querySelector('.contact-parser-add-field')).toBeNull();
    expect(host.querySelector('.contact-parser-custom-chip')?.textContent).toContain('区域');
    expect(Array.from(host.querySelectorAll('.contact-parser-table thead th')).map(cell => cell.textContent))
      .toContain('区域');
    expect(Array.from(host.querySelectorAll('.contact-parser-table tbody tr'))
      .map(row => row.querySelector('.contact-parser-custom-column')?.textContent))
      .toEqual(['东南亚', '东南亚']);

    await clickButton('复制表格');
    const copiedWhileVisible = writeText.mock.calls.at(-1)?.[0] as string;
    expect(copiedWhileVisible.split('\n')[0]).toMatch(/\t区域$/);
    expect(copiedWhileVisible.split('\n').slice(1).every(line => line.endsWith('\t东南亚'))).toBe(true);

    await clickSelector('.contact-parser-custom-chip-toggle');
    expect(host.querySelector('.contact-parser-table th.contact-parser-custom-column')).toBeNull();
    expect(host.querySelector('.contact-parser-table td.contact-parser-custom-column')).toBeNull();

    await clickButton('复制表格');
    const copiedWhileHidden = writeText.mock.calls.at(-1)?.[0] as string;
    expect(copiedWhileHidden).not.toContain('区域');
    expect(copiedWhileHidden).not.toContain('东南亚');

    await clickButton('导入线索');

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[0]).toBe(ONLINE_CHANNELS.IMPORT);
    const request = invoke.mock.calls[0]?.[1] as {
      rows: Array<{ remark?: string; sourceLevel1?: string; sourceLevel2?: string; tags?: string[] }>;
    };
    expect(request.rows).toHaveLength(2);
    expect(request.rows.every(row => row.remark === '区域：东南亚')).toBe(true);
    expect(request.rows.every(row => row.sourceLevel1 === '外贸通')).toBe(true);
    expect(request.rows.every(row => row.sourceLevel2 === '联系人线索整理')).toBe(true);
    expect(request.rows.every(row => !row.tags?.includes('东南亚'))).toBe(true);
  });

  it('hides the add button while a field exists and allows rebuilding after deletion', async () => {
    await renderPanel();

    await addCustomField('区域', '东南亚');
    expect(host.querySelector('.contact-parser-add-field')).toBeNull();
    expect(host.querySelector('.contact-parser-custom-chip')).not.toBeNull();

    await clickButton('删除自定义字段 区域');
    expect(host.querySelector('.contact-parser-custom-chip')).toBeNull();
    expect(host.querySelector('.contact-parser-table th.contact-parser-custom-column')).toBeNull();
    expect(host.querySelector('.contact-parser-add-field')).not.toBeNull();

    await addCustomField('渠道', '展会');
    expect(host.querySelector('.contact-parser-custom-chip')?.textContent).toContain('渠道');
    expect(host.querySelector('.contact-parser-table thead th:last-child')?.textContent).toBe('渠道');
  });

  it('does not write a remark when the uniform value is empty', async () => {
    await renderPanel();

    await addCustomField('备注', '');
    await clickButton('导入线索');

    const request = invoke.mock.calls[0]?.[1] as { rows: Array<{ remark?: string }> };
    expect(request.rows.every(row => row.remark === undefined)).toBe(true);
  });
});
