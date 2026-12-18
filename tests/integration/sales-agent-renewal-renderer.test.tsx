// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SalesAgentTaskCards } from '../../src/renderer/components/SalesAgentTaskCards';
import { ONLINE_CHANNELS } from '../../src/shared/online-crm';
import type { AssistantReminder } from '../../src/shared/assistant';

const task = {
  reminderId: 'quote-1',
  title: '回复 Duyen 询价',
  detail: '宁波到 Livorno，40HQ',
  target: 'inbox:123',
  priority: 2,
  source: 'ai',
  kind: 'quote',
  facts: { messageId: 123, pol: 'Ningbo', pod: 'Livorno', containerType: '40HQ' },
} as AssistantReminder;

function clickButton(text: string): void {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.replace(/\s+/g, '') === text);
  if (!button) throw new Error(`button not found: ${text}`);
  button.click();
}

async function waitForButton(text: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (Array.from(document.querySelectorAll<HTMLButtonElement>('button')).some(item => item.textContent?.replace(/\s+/g, '') === text)) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`button not found: ${text}`);
}

describe('sales agent YQN OS renewal', () => {
  let root: Root;
  let host: HTMLDivElement;
  let query: QueryClient;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    invoke = vi.fn();
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: () => () => {} } });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    query.clear();
    host.remove();
    document.body.innerHTML = '';
    invoke.mockReset();
  });

  async function render(): Promise<void> {
    await act(async () => root.render(
      <QueryClientProvider client={query}>
        <AntApp>
          <SalesAgentTaskCards currentTask={task} onOpenTarget={() => undefined} />
        </AntApp>
      </QueryClientProvider>,
    ));
  }

  async function generateAndWait(): Promise<void> {
    await act(async () => { clickButton('用当前任务'); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
  }

  it('opens renewal, starts authorization and retries the exact same request', async () => {
    const requests: unknown[] = [];
    invoke.mockImplementation(async (channel: string, payload?: unknown) => {
      if (channel === 'ai:salesGuide') {
        requests.push(payload);
        return requests.length === 1
          ? { ok: false, error: 'YQN OS 登录已失效：会话已被顶号或已登出' }
          : { ok: true, data: { summary: '已生成', tasks: [] } };
      }
      if (channel === ONLINE_CHANNELS.QYN_OS_BIND_START) return { ok: true, data: { auth_url: 'https://example.test', state: 'state-1', expires_in: 300 } };
      if (channel === ONLINE_CHANNELS.QYN_OS_BIND_STATUS) return { ok: true, data: { status: 'connected' } };
      return { ok: true, data: null };
    });
    await render();
    await generateAndWait();

    expect(document.body.textContent).toContain('YQN OS 连接已失效');
    await act(async () => { await waitForButton('重新连接'); });
    await act(async () => { clickButton('重新连接'); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

    expect(invoke).toHaveBeenCalledWith(ONLINE_CHANNELS.QYN_OS_BIND_START);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(document.body.textContent).toContain('已生成');
  }, 15_000);

  it('does not retry when renewal is dismissed', async () => {
    invoke.mockResolvedValue({ ok: false, error: 'YQN OS 登录已失效：请重新连接' });
    await render();
    await generateAndWait();

    await act(async () => { await waitForButton('稍后'); });
    await act(async () => { clickButton('稍后'); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(invoke.mock.calls.filter(([channel]) => channel === 'ai:salesGuide')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([channel]) => channel === ONLINE_CHANNELS.QYN_OS_BIND_START)).toHaveLength(0);
  }, 15_000);

  it('keeps ordinary failures inline without opening renewal', async () => {
    invoke.mockResolvedValue({ ok: false, error: '销售 Agent 暂不可用，请稍后重试' });
    await render();
    await generateAndWait();

    expect(document.body.textContent).toContain('销售 Agent 暂不可用，请稍后重试');
    expect(document.body.textContent).not.toContain('YQN OS 连接已失效');
    expect(invoke.mock.calls.filter(([channel]) => channel === ONLINE_CHANNELS.QYN_OS_BIND_START)).toHaveLength(0);
  }, 15_000);

  it('lets the user stop waiting and ignores a late response', async () => {
    let resolveGuide: ((value: unknown) => void) | undefined;
    invoke.mockImplementation((channel: string) => {
      if (channel === 'ai:salesGuide') return new Promise(resolve => { resolveGuide = resolve; });
      return Promise.resolve({ ok: true, data: null });
    });
    await render();
    await act(async () => { clickButton('用当前任务'); await new Promise(resolve => setTimeout(resolve, 20)); });

    expect(document.querySelector('[aria-label="正在分析"]')).toBeTruthy();
    await act(async () => { await waitForButton('停止等待'); clickButton('停止等待'); });
    expect(document.querySelector('[aria-label="正在分析"]')).toBeNull();
    expect(document.body.textContent).toContain('已停止等待');
    expect(document.querySelector<HTMLInputElement>('.assistant-sales-agent-form input')?.disabled).toBe(false);

    await act(async () => {
      resolveGuide?.({ ok: true, data: { summary: '迟到结果', tasks: [] } });
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(document.body.textContent).not.toContain('迟到结果');
  }, 15_000);
});
