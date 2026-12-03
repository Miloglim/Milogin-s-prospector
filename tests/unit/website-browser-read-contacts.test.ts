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
    readContacts: vi.fn(),
  };
});

vi.mock('electron', () => ({
  ipcMain: { handle: fixture.handle, removeHandler: fixture.removeHandler },
  shell: { openExternal: fixture.openExternal },
  session: {},
  WebContentsView: class {},
}));

import {
  WebsiteBrowserController,
  WebsiteCaptureError,
  describeCaptureSkeleton,
} from '../../src/main/adapters/website-browser.adapter';
import { Log } from '../../src/main/logger';
import { registerWebsiteBrowserIpc } from '../../src/main/transport/website-browser.ipc';
import { WEBSITE_BROWSER_CHANNELS } from '../../src/shared/websites';

const controller = { readContacts: fixture.readContacts } as unknown as Parameters<typeof registerWebsiteBrowserIpc>[0];
const readContacts = () => fixture.handlers.get(WEBSITE_BROWSER_CHANNELS.readContacts)!;
const captured = {
  text: 'Alice | Example Co | alice@example.com',
  company: 'Example Co',
  url: 'https://waimao.office.163.com/',
  count: 1,
};

describe('website browser read contacts IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.handlers.clear();
    registerWebsiteBrowserIpc(controller);
  });

  it('returns the fixed capture result for a supported site', async () => {
    fixture.readContacts.mockResolvedValueOnce(captured);

    const result = await readContacts()(null, { siteId: 'waimao' });

    expect(result).toEqual({ ok: true, data: captured });
    expect(fixture.readContacts).toHaveBeenCalledWith('waimao');
  });

  it('rejects unsupported sites before touching the adapter', async () => {
    const result = await readContacts()(null, { siteId: 'other-site' });

    expect(result).toEqual({ ok: false, error: { code: 'NOT_SUPPORTED', message: '该网站不支持读取联系人' } });
    expect(fixture.readContacts).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_SUPPORTED', '当前网页不在允许读取的站点'],
    ['VIEW_NOT_READY', '当前网页尚未加载完成'],
    ['CAPTURE_FAILED', '网页联系人返回结构无效'],
  ] as const)('maps adapter %s failures to the shared result shape', async (code, message) => {
    fixture.readContacts.mockRejectedValueOnce(new WebsiteCaptureError(code, message));

    const result = await readContacts()(null, { siteId: 'waimao' });

    expect(result).toEqual({ ok: false, error: { code, message } });
  });

  it('only forwards siteId so renderer input cannot inject a script', async () => {
    fixture.readContacts.mockResolvedValueOnce(captured);

    const result = await readContacts()(null, {
      siteId: 'waimao',
      script: 'document.cookie',
      code: 'return document.body.innerText',
    });

    expect(result).toEqual({ ok: true, data: captured });
    expect(fixture.readContacts).toHaveBeenCalledTimes(1);
    expect(fixture.readContacts.mock.calls[0]).toEqual(['waimao']);
  });

  it('requires a non-empty siteId string', async () => {
    for (const input of [null, {}, { siteId: '' }, { siteId: 42 }]) {
      expect(await readContacts()(null, input)).toEqual({
        ok: false,
        error: { code: 'INVALID_INPUT', message: '网站标识无效' },
      });
    }
    expect(fixture.readContacts).not.toHaveBeenCalled();
  });
});

describe('website browser read contacts diagnostics', () => {
  function adapterWithCapture(result: unknown) {
    const adapter = new WebsiteBrowserController({
      getWindow: () => null,
      getIdentityKey: () => 'test-identity',
      onState: () => undefined,
    });
    const view = {
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'https://waimao.office.163.com/company/list?token=secret',
        executeJavaScript: vi.fn(async () => result),
      },
    };
    (adapter as unknown as { tabs: Map<string, unknown> }).tabs = new Map([['tab-1', {
      id: 'tab-1',
      siteId: 'waimao',
      view,
      title: '网易外贸通',
      url: 'https://waimao.office.163.com/company/list?token=secret',
      homeUrl: 'https://waimao.office.163.com/',
      loaded: true,
      navigationFailed: false,
      zoomLevel: 0,
      pendingLoad: false,
      lastContactSignature: '',
    }]]);
    (adapter as unknown as { activeTabId: string | null }).activeTabId = 'tab-1';
    (adapter as unknown as { state: { status: string } }).state.status = 'ready';
    return adapter;
  }

  it('does not throw when stats are missing and keeps logging', async () => {
    const info = vi.spyOn(Log, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(Log, 'warn').mockImplementation(() => undefined);
    try {
      const adapter = adapterWithCapture({
        text: '',
        company: '',
        url: 'https://waimao.office.163.com/company/list',
        count: 0,
      });

      const result = await adapter.readContacts('waimao');

      expect(result.count).toBe(0);
      expect(result.stats.mode).toBe('none');
      expect(result.stats.emailTotal).toBe(0);
      expect(info).toHaveBeenCalledWith(
        'website-browser',
        '读取联系人 0 条 (mode=none, emails=0/0, rows=0)',
      );
      const warnings = warn.mock.calls.map(call => String(call[1])).join('\n');
      expect(warnings).toContain('当前页面没识别到联系人: waimao.office.163.com/company/list');
      expect(warnings).toContain('capture-skeleton');
      expect(warnings).not.toContain('token=secret');
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });

  it('describes page structure without leaking any contact text', () => {
    const body = { tagName: 'BODY', id: '', className: '', children: { length: 1 }, innerText: '', parentElement: null };
    const list = {
      tagName: 'DIV',
      id: 'contact-list',
      className: 'list panel',
      children: { length: 2 },
      innerText: 'Alice\nalice@example.com\nBob\nbob@example.com',
      parentElement: body,
    };
    const row = {
      tagName: 'DIV',
      id: '',
      className: 'row',
      children: { length: 0 },
      innerText: 'Carol\ncarol@example.com',
      parentElement: list,
    };
    const document = { querySelectorAll: (selector: string) => (selector === '*' ? [list, row] : []) };

    const output = describeCaptureSkeleton(document);

    expect(output).toContain('"tagName":"div"');
    expect(output).toContain('"id":"contact-list"');
    expect(output).toContain('"className":"list panel"');
    expect(output).toContain('"children":2');
    expect(output).toContain('"emails":2');
    expect(output).toContain('"tagName":"body"');
    expect(output).not.toContain('alice@example.com');
    expect(output).not.toContain('carol@example.com');
  });

  it('logs the skeleton returned by the capture script instead of stats-only', async () => {
    const info = vi.spyOn(Log, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(Log, 'warn').mockImplementation(() => undefined);
    try {
      const adapter = adapterWithCapture({
        text: '',
        company: '',
        url: 'https://waimao.office.163.com/company/list',
        count: 0,
        stats: { emailTotal: 1, containerEmails: 0, rowCandidates: 0, blocks: 0, mode: 'none' },
        skeleton: {
          truncated: false,
          elements: [{
            element: { tagName: 'body', id: '', className: 'page', children: 1, lines: 1, emails: 1 },
            ancestors: [],
          }],
        },
      });

      await adapter.readContacts('waimao');

      const warnings = warn.mock.calls.map(call => String(call[1])).join('\n');
      expect(warnings).toContain('capture-skeleton');
      expect(warnings).toContain('"tagName":"body"');
      expect(warnings).toContain('"className":"page"');
      expect(warnings).not.toContain('stats-only');
      expect(warnings).not.toContain('buyer@example.com');
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});
