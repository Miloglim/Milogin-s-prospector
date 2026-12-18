import { netFetch } from '../net-proxy';
import { getCenterAiSession, renewCenterAiSession, type CenterAiSession } from './center-ai-session.service';
import {
  SALES_AGENT_ROUTE,
  parseSalesAgentGuideInput,
  parseSalesAgentGuideResult,
  type SalesAgentGuideResponse,
} from '../../shared/sales-agent';

const TIMEOUT_MS = 90_000;

interface SalesAgentGuideOptions {
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  session?: () => CenterAiSession | null;
  renewSession?: () => Promise<CenterAiSession | null>;
  timeoutMs?: number;
}

export interface SalesAgentGuidePort {
  isConfigured(): boolean;
  guide(input: unknown, signal?: AbortSignal): Promise<SalesAgentGuideResponse>;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error) return `${error.message}: ${cause.message}`;
  return error.message;
}

export function createSalesAgentGuideService(options: SalesAgentGuideOptions = {}): SalesAgentGuidePort {
  const request = options.fetchImpl ?? netFetch;
  const session = options.session ?? getCenterAiSession;
  const renewSession = options.renewSession ?? renewCenterAiSession;

  return {
    isConfigured() {
      return !!session();
    },

    async guide(input, outerSignal) {
      let normalized;
      try {
        normalized = parseSalesAgentGuideInput(input);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '销售任务卡参数无效' };
      }
      const current = session();
      if (!current) return { ok: false, error: '中心登录态不可用，暂时不能生成销售任务卡' };

      const controller = new AbortController();
      const abort = () => controller.abort();
      if (outerSignal?.aborted) controller.abort();
      else outerSignal?.addEventListener('abort', abort, { once: true });
      const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const deadline = new Promise<SalesAgentGuideResponse>(resolve => {
        timer = setTimeout(() => {
          abort();
          resolve({ ok: false, error: '销售 Agent 超时，请稍后重试' });
        }, timeoutMs);
      });
      try {
        const run = async (): Promise<SalesAgentGuideResponse> => {
          const send = (active: CenterAiSession) => request(`${active.baseUrl.replace(/\/$/, '')}${SALES_AGENT_ROUTE}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${active.accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(normalized),
          signal: controller.signal,
        });
          let response = await send(current);
          let payload = await response.json().catch(() => null) as Record<string, unknown> | null;
          if (!response.ok && (response.status === 401 || (record(payload?.error) && payload.error.code === 'UNAUTHORIZED'))) {
            const renewed = await renewSession();
            if (renewed) {
              response = await send(renewed);
              payload = await response.json().catch(() => null) as Record<string, unknown> | null;
            }
          }
          if (!response.ok || payload?.ok !== true) {
            const error = record(payload?.error) ? payload.error : null;
            const message = typeof error?.message === 'string' ? error.message : `销售 Agent 返回 HTTP ${response.status}`;
            const kbLoginExpired = error?.code === 'KB_AUTH_REQUIRED'
              || /会话已被顶号|已登出|知识库登录已失效|YQN OS 登录已失效/.test(message);
            if (kbLoginExpired) return { ok: false, error: message.startsWith('YQN OS 登录已失效') ? message : `YQN OS 登录已失效：${message}，请在设置中重新连接` };
            if (response.status === 401 || error?.code === 'UNAUTHORIZED') return { ok: false, error: '中心登录已失效，请重新登录后再试' };
            if (response.status === 409 || error?.code === 'CONFLICT') return { ok: false, error: `销售 Agent 未就绪：${message}` };
            return { ok: false, error: message.slice(0, 300) };
          }
          try {
            return { ok: true, data: parseSalesAgentGuideResult(payload?.data) };
          } catch {
            return { ok: false, error: '销售任务卡结果格式无效' };
          }
        };
        return await Promise.race([run(), deadline]);
      } catch (error) {
        if (controller.signal.aborted && !outerSignal?.aborted) return { ok: false, error: '销售 Agent 超时，请稍后重试' };
        return { ok: false, error: `销售任务卡生成失败：${errorDetail(error)}` };
      } finally {
        if (timer) clearTimeout(timer);
        outerSignal?.removeEventListener('abort', abort);
      }
    },
  };
}
