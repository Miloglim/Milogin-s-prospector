// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantReminders } from '../../src/renderer/components/AssistantReminders';
import { buildRandomAssistantMock, DEV_ASSISTANT_MOCK_KEY } from '../../src/renderer/lib/dev-assistant-mock';

describe('assistant workspace mock isolation', () => {
  let root: Root;
  let host: HTMLDivElement;
  let query: QueryClient;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    invoke = vi.fn(async (channel: string) => {
      if (channel === 'assistant:snapshot') return { success: true, data: null };
      if (channel === 'assistant:queue') return { success: true, data: [] };
      return { success: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke, on: () => () => {} } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    query.clear();
    host.remove();
    localStorage.clear();
  });

  it('keeps mock rows instead of replacing them with the real queue after polling', async () => {
    const mock = buildRandomAssistantMock(4);
    localStorage.setItem(DEV_ASSISTANT_MOCK_KEY, JSON.stringify(mock));
    await act(async () => root.render(<QueryClientProvider client={query}><AntApp><AssistantReminders variant="workspace" /></AntApp></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

    expect(host.textContent).toContain('待处理 4');
    expect(host.textContent).toContain(mock[0]!.facts?.subject ?? mock[0]!.title);
    expect(invoke.mock.calls.some(([channel]) => channel === 'assistant:queue')).toBe(false);
  });
});
