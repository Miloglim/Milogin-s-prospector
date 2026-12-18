// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CampaignTasks } from '../../src/renderer/pages/campaigns/CampaignTasks';

describe('campaign send feedback', () => {
  let root: Root;
  let host: HTMLDivElement;
  let queryClient: QueryClient;
  let dryRun: boolean;
  let engineRunning: boolean;
  let campaignPatch: Record<string, unknown>;
  let runtimePatch: Record<string, unknown>;
  let controlGate: Promise<{ success: boolean; error?: string }> | null;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    dryRun = true;
    engineRunning = true;
    campaignPatch = {};
    runtimePatch = { delaySeconds: 45, delayUntil: new Date(Date.now() + 45_000).toISOString(), delayReason: 'group' };
    controlGate = null;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    invoke = vi.fn(async (channel: string) => {
        if (channel === 'send:campaigns') return { success: true, data: [{
          id: 'campaign-1', name: 'Feedback task', status: 'running', autoSend: false, planRounds: 4, total: 100,
          pending: 0, queued: 100, sent: 0, replied: 0, bounced: 0, autoreply: 0, unsubscribed: 0, skipped: 0,
          touchesSent: 1, touchesPlanned: 400, queuedGroups: 100,
          nextTouchAt: new Date(Date.now() + 3_600_000).toISOString(), nextRound: 2, createdAt: '2026-12-14T04:47:31Z',
          ...campaignPatch,
        }] };
        if (channel === 'system:getConfig') return { success: true, data: { test: { dryRun } } };
        if (channel === 'send:campaignControl') return controlGate ?? { success: true };
        if (channel === 'send:resumeQueue') return { success: true };
        if (channel === 'send:status') return { success: true, data: {
          batchId: 'batch-1', totalItems: 100, sentCount: 1, failedCount: 0,
          isPaused: false, isRunning: engineRunning, currentItem: null,
          delaySeconds: 120, delayUntil: new Date(Date.now() + 120_000).toISOString(), delayReason: 'group',
          pausedReason: null, accountStats: [],
          campaigns: engineRunning ? [{
            campaignId: 'campaign-1', totalItems: 100, sentCount: 1, failedCount: 0,
            isRunning: engineRunning, isPaused: false, currentCompany: null,
            ...runtimePatch,
          }] : [],
        } };
        return { success: false, error: 'fixture only' };
      });
    Object.defineProperty(window, 'api', { configurable: true, value: {
      invoke,
      on: vi.fn(() => vi.fn()),
    } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
  });

  const render = async () => {
    await act(async () => { root.render(<QueryClientProvider client={queryClient}><CampaignTasks onCreate={() => undefined} onEdit={() => undefined} /></QueryClientProvider>); });
    await vi.waitFor(() => expect(host.textContent).toContain('Feedback task'), { timeout: 2000 });
  };

  it('shows a per-task wait countdown and a compact test-mode marker', async () => {
    await render();
    await vi.waitFor(() => expect(host.querySelector('[aria-label="测试模式：内部闭环，不外发"]')).toBeTruthy(), { timeout: 2000 });
    await vi.waitFor(() => expect(host.querySelector('[data-campaign-send-state="waiting"]')).toBeTruthy(), { timeout: 2000 });
    expect(host.textContent).toContain('组间等待');
    expect(host.textContent).toMatch(/组间等待 \d+秒/);
    expect(host.textContent).toContain('第 2 轮 0/100');
    await vi.waitFor(() => expect(host.textContent).toContain('队列 100'), { timeout: 2000 });
    expect(host.textContent).not.toContain('安全节奏');
    expect(host.textContent).not.toContain('发送引擎运行中');
  });

  it('shows a loading icon only while a task is actively sending', async () => {
    runtimePatch = { delaySeconds: 0, delayUntil: null, delayReason: null };
    await render();
    const state = host.querySelector('[data-campaign-send-state="sending"]');
    expect(state).toBeTruthy();
    expect(state?.querySelector('[aria-label="正在发送"]')).toBeTruthy();
    expect(state?.textContent).toContain('发送中');
  });

  it('labels the post-send safety cooldown separately from group waiting', async () => {
    runtimePatch = { delaySeconds: 18, delayUntil: new Date(Date.now() + 18_000).toISOString(), delayReason: 'rate' };
    await render();
    await vi.waitFor(() => expect(host.querySelector('[data-campaign-send-state="waiting"]')).toBeTruthy(), { timeout: 2000 });
    expect(host.textContent).toMatch(/安全冷却 \d+秒/);
  });

  it('offers start only when queue is waiting outside test mode', async () => {
    dryRun = false;
    engineRunning = false;
    await render();
    const start = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '开始发送');
    await vi.waitFor(() => expect(start).toBeTruthy(), { timeout: 2000 });
    expect(start?.closest('article')).toBeTruthy();
    expect(host.querySelector('.bg-amber-50')).toBeNull();
    await act(async () => { start!.click(); await Promise.resolve(); });
    expect(invoke).toHaveBeenCalledWith('send:campaignControl', { campaignId: 'campaign-1', action: 'resume' });
    expect(invoke).toHaveBeenCalledWith('send:resumeQueue', { campaignId: 'campaign-1' });
  });

  it('turns a due round into one clear immediate-preparation action', async () => {
    engineRunning = false;
    campaignPatch = {
      queuedGroups: 0,
      pending: 100,
      queued: 0,
      touchesSent: 100,
      nextRound: 2,
      nextTouchAt: new Date(Date.now() - 1_000).toISOString(),
    };
    await render();
    await vi.waitFor(() => expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === '立即准备本轮')).toBe(true), { timeout: 2000 });
  });

  it('shows a stopped drained task as round one complete instead of round two pending', async () => {
    dryRun = true;
    engineRunning = false;
    campaignPatch = {
      status: 'stopped',
      queuedGroups: 0,
      pending: 0,
      queued: 0,
      skipped: 100,
      touchesSent: 100,
      touchesPlanned: 100,
      nextRound: null,
      nextTouchAt: null,
    };
    await render();
    expect(host.textContent).toContain('第 1 轮 100/100');
    expect(host.textContent).toContain('无待发');
    expect(host.textContent).not.toContain('第 2 轮 0/100');
    expect(Array.from(host.querySelectorAll('button')).some(button => ['开始发送', '恢复', '暂停'].includes(button.textContent ?? ''))).toBe(false);
  });

  it('keeps a large draft start button loading and blocks repeat actions until preparation finishes', async () => {
    engineRunning = false;
    campaignPatch = {
      status: 'draft',
      pending: 999,
      queued: 0,
      queuedGroups: 0,
      nextTouchAt: null,
      nextRound: null,
    };
    let finish!: (value: { success: boolean; error?: string }) => void;
    controlGate = new Promise(resolve => { finish = resolve; });
    await render();

    const start = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '启动');
    expect(start).toBeTruthy();
    await act(async () => { start!.click(); await Promise.resolve(); });

    await vi.waitFor(() => expect(start!.classList.contains('ant-btn-loading')).toBe(true));
    const edit = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '编辑');
    expect(edit?.disabled).toBe(true);
    expect(host.querySelector('article')?.getAttribute('aria-busy')).toBe('true');

    await act(async () => { finish({ success: true }); await Promise.resolve(); });
    await vi.waitFor(() => expect(start!.classList.contains('ant-btn-loading')).toBe(false));
    expect(host.querySelector('article')?.getAttribute('aria-busy')).toBe('false');
  });
});
