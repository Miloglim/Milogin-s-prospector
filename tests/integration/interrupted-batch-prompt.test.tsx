// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { InterruptedBatchPrompt } from '../../src/renderer/components/layout/InterruptedBatchPrompt';

describe('interrupted batch prompt', () => {
  let root: Root;
  let host: HTMLDivElement;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    invoke = vi.fn(async (channel: string) => {
      if (channel === 'send:getInterruptedBatch') return { success: true, data: { batchId: 'batch-1', startedAt: '2026-12-15T03:00:00.000Z', mode: 'test', pendingGroups: 98, pendingRecipients: 98 } };
      if (channel === 'send:resumeInterruptedBatch') return { success: true, data: { queued: 98, queuedCount: 98 } };
      return { success: true, data: null };
    });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('uses a styled in-app confirmation and resumes on demand', async () => {
    await act(async () => root.render(<AntApp><InterruptedBatchPrompt /></AntApp>));
    await vi.waitFor(() => expect(document.body.textContent).toContain('恢复发送任务'));
    expect(document.body.textContent).toContain('98');
    expect(document.body.textContent).toContain('测试批次（不会真实外发）');
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.includes('恢复发送'))!;
    await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(invoke).toHaveBeenCalledWith('send:resumeInterruptedBatch');
  });

  it('does not block the application when the interrupted batch has nothing to recover', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'send:getInterruptedBatch') return { success: true, data: { batchId: 'stale', startedAt: '2026-12-15T03:00:00.000Z', mode: 'live', pendingGroups: 0, pendingRecipients: 0 } };
      return { success: true, data: null };
    });
    await act(async () => root.render(<AntApp><InterruptedBatchPrompt /></AntApp>));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(document.body.textContent).not.toContain('恢复发送任务');
  });
});
