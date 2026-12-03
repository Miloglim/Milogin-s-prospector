import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  shell: { openExternal: vi.fn() },
  session: {},
  WebContentsView: class {},
}));

import {
  CAPTURE_WATCH_INTERVAL_MS,
  WebsiteBrowserController,
} from '../../src/main/adapters/website-browser.adapter';
import {
  WAIMAO_CONTACT_CAPTURE_SCRIPT,
  WAIMAO_CONTACT_PROBE_SCRIPT,
  type ContactCaptureSignal,
} from '../../src/shared/website-contact-capture';

const CAPTURE_URL = 'https://waimao.office.163.com/company/list';

function signal(company: string, count: number, email = ''): ContactCaptureSignal {
  return {
    signature: `${company}|${count}|${email}`,
    count,
    company,
  };
}

function captureFor(value: ContactCaptureSignal) {
  return {
    text: value.company ? `${value.company}\nbuyer@example.com` : '',
    company: value.company,
    url: CAPTURE_URL,
    count: value.count,
    stats: { emailTotal: value.count, containerEmails: value.count, rowCandidates: value.count, blocks: value.count, mode: 'rows' },
  };
}

interface Harness {
  adapter: WebsiteBrowserController;
  executeJavaScript: ReturnType<typeof vi.fn>;
  onContacts: ReturnType<typeof vi.fn>;
  setProbe(value: ContactCaptureSignal | Promise<ContactCaptureSignal>): void;
  setVisible(value: boolean): void;
}

function harness(): Harness {
  let visible = true;
  let nextProbe: ContactCaptureSignal | Promise<ContactCaptureSignal> = signal('Acme', 1, 'a@acme.example');
  const executeJavaScript = vi.fn((script: string) => {
    if (script === WAIMAO_CONTACT_PROBE_SCRIPT) return Promise.resolve(nextProbe);
    if (script === WAIMAO_CONTACT_CAPTURE_SCRIPT) return Promise.resolve(captureFor(signal('Acme', 1, 'a@acme.example')));
    return Promise.reject(new Error(`unexpected script: ${script.slice(0, 20)}`));
  });
  const webContents = {
    isDestroyed: () => false,
    getURL: () => CAPTURE_URL,
    executeJavaScript,
  };
  const view = {
    webContents,
    getVisible: () => visible,
  };
  const onContacts = vi.fn();
  const adapter = new WebsiteBrowserController({
    getWindow: () => null,
    getIdentityKey: () => 'test-identity',
    onState: () => undefined,
    onContacts,
  });
  const internals = adapter as unknown as {
    tabs: Map<string, unknown>;
    activeTabId: string | null;
    state: { status: string };
  };
  internals.tabs = new Map([['tab-1', {
    id: 'tab-1',
    siteId: 'waimao',
    view,
    title: '网易外贸通',
    url: CAPTURE_URL,
    homeUrl: CAPTURE_URL,
    loaded: true,
    navigationFailed: false,
    zoomLevel: 0,
    pendingLoad: false,
    lastContactSignature: '',
  }]]);
  internals.activeTabId = 'tab-1';
  internals.state.status = 'ready';

  return {
    adapter,
    executeJavaScript,
    onContacts,
    setProbe(value) {
      nextProbe = value;
    },
    setVisible(value) {
      visible = value;
    },
  };
}

describe('website browser contact watch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('polls every 6 seconds', () => {
    expect(CAPTURE_WATCH_INTERVAL_MS).toBe(6_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes once when the signature changes and ignores the next identical round', async () => {
    const h = harness();
    h.adapter.startContactWatch('waimao');

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);
    expect(h.onContacts).toHaveBeenCalledTimes(1);
    expect(h.onContacts.mock.calls[0]![0]).toMatchObject({ siteId: 'waimao' });
    expect(h.executeJavaScript).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);
    expect(h.onContacts).toHaveBeenCalledTimes(1);
    expect(h.executeJavaScript).toHaveBeenCalledTimes(3);
  });

  it('records a zero-count signature without pushing', async () => {
    const h = harness();
    h.setProbe(signal('', 0));
    h.adapter.startContactWatch('waimao');

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);

    expect(h.onContacts).not.toHaveBeenCalled();
    expect(h.executeJavaScript).toHaveBeenCalledTimes(1);
  });

  it('pushes a new capture when a different company appears', async () => {
    const h = harness();
    h.adapter.startContactWatch('waimao');
    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);

    h.setProbe(signal('Beta Logistics', 2, 'b@beta.example'));
    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);

    expect(h.onContacts).toHaveBeenCalledTimes(2);
  });

  it('does not probe after stop', async () => {
    const h = harness();
    h.adapter.startContactWatch('waimao');
    h.adapter.stopContactWatch();

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS * 3);

    expect(h.executeJavaScript).not.toHaveBeenCalled();
    expect(h.onContacts).not.toHaveBeenCalled();
  });

  it('skips a round while a probe is still in flight', async () => {
    const h = harness();
    let resolveProbe: ((value: ContactCaptureSignal) => void) | null = null;
    h.setProbe(new Promise<ContactCaptureSignal>(resolve => {
      resolveProbe = resolve;
    }));
    h.adapter.startContactWatch('waimao');

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);
    expect(h.executeJavaScript).toHaveBeenCalledTimes(1);

    resolveProbe!(signal('Acme', 1, 'a@acme.example'));
    await vi.advanceTimersByTimeAsync(0);

    expect(h.onContacts).toHaveBeenCalledTimes(1);
    h.adapter.stopContactWatch();
  });

  it('skips probes while the view is hidden or the page is not ready', async () => {
    const h = harness();
    h.setVisible(false);
    h.adapter.startContactWatch('waimao');

    await vi.advanceTimersByTimeAsync(CAPTURE_WATCH_INTERVAL_MS);
    expect(h.executeJavaScript).not.toHaveBeenCalled();
  });
});
