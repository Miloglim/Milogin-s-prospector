import { failResult, okResult, type Result } from '../errors';
import { netFetch } from '../net-proxy';
import { getCenterAiSession, renewCenterAiSession, type CenterAiSession } from './center-ai-session.service';
import type { InboxAnalysisCategory, InboxAnalysisPriority } from '../../shared/inbox';

const QYN_OS_EMAIL_ROUTE = '/api/ai/qyn-os/email/analyze';
const ANALYZER_VERSION = 'qyn-os-email-v1';
const TIMEOUT_MS = 125_000;

export interface QynOsEmailAnalysisInput {
  mail: {
    id: number;
    fromEmail: string;
    to: string[];
    subject: string | null;
    bodyText: string;
    receivedAt: string;
  };
  contact?: {
    email?: string;
    name?: string;
    customerId?: string;
    contactId?: string;
    language?: string;
  };
  recentThread?: Array<{
    fromEmail: string;
    subject: string | null;
    bodyText: string;
    receivedAt: string;
  }>;
  customerContext?: Record<string, string | number | boolean | null>;
}

export interface QynOsEmailAnalysis {
  category: InboxAnalysisCategory;
  priority: InboxAnalysisPriority;
  requiresAction: boolean;
  summary: string;
  nextAction: string | null;
  dueHint: string | null;
  suggestedReply?: string | null;
  confidence: number;
  evidence: string[];
  analyzerVersion: typeof ANALYZER_VERSION;
}

export interface QynOsEmailAnalysisPort {
  isConfigured(): boolean;
  analyze(input: QynOsEmailAnalysisInput, signal?: AbortSignal): Promise<Result<QynOsEmailAnalysis>>;
}

interface QynOsEmailAnalysisOptions {
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  session?: () => CenterAiSession | null;
  renewSession?: () => Promise<CenterAiSession | null>;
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

function analysis(value: unknown): QynOsEmailAnalysis | null {
  if (!record(value)) return null;
  if (typeof value.category !== 'string' || typeof value.priority !== 'string') return null;
  if (typeof value.requiresAction !== 'boolean' || typeof value.summary !== 'string') return null;
  if (typeof value.confidence !== 'number' || !Number.isFinite(value.confidence)) return null;
  if (!Array.isArray(value.evidence) || !value.evidence.every(item => typeof item === 'string')) return null;
  if (value.nextAction !== null && typeof value.nextAction !== 'string') return null;
  if (value.dueHint !== null && typeof value.dueHint !== 'string') return null;
  if (value.suggestedReply != null && typeof value.suggestedReply !== 'string') return null;
  if (value.analyzerVersion !== ANALYZER_VERSION) return null;
  return {
    category: value.category as InboxAnalysisCategory,
    priority: value.priority as InboxAnalysisPriority,
    requiresAction: value.requiresAction,
    summary: value.summary,
    nextAction: value.nextAction,
    dueHint: value.dueHint,
    ...(typeof value.suggestedReply === 'string' ? { suggestedReply: value.suggestedReply } : {}),
    confidence: value.confidence,
    evidence: value.evidence,
    analyzerVersion: ANALYZER_VERSION,
  };
}

export function createQynOsEmailAnalysisService(options: QynOsEmailAnalysisOptions = {}): QynOsEmailAnalysisPort {
  const request = options.fetchImpl ?? netFetch;
  const session = options.session ?? getCenterAiSession;
  const renewSession = options.renewSession ?? renewCenterAiSession;

  return {
    isConfigured() {
      return !!session();
    },

    async analyze(input, outerSignal) {
      const current = session();
      if (!current) return failResult('中心登录态不可用，暂时不能调用 YQN OS 邮件分析');

      const controller = new AbortController();
      const abort = () => controller.abort();
      if (outerSignal?.aborted) controller.abort();
      else outerSignal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, TIMEOUT_MS);
      try {
        const send = (session: CenterAiSession) => request(`${session.baseUrl.replace(/\/$/, '')}${QYN_OS_EMAIL_ROUTE}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(input),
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
          const message = typeof error?.message === 'string' ? error.message : `YQN OS 邮件分析返回 HTTP ${response.status}`;
          const kbLoginExpired = error?.code === 'KB_AUTH_REQUIRED'
            || /会话已被顶号|已登出|知识库登录已失效|YQN OS 登录已失效/.test(message);
          if (kbLoginExpired) return failResult(message.startsWith('YQN OS 登录已失效') ? message : `YQN OS 登录已失效：${message}，请在设置中重新连接`);
          if (response.status === 401 || error?.code === 'UNAUTHORIZED') return failResult('中心登录已失效，请重新登录后再试');
          if (response.status === 409 || error?.code === 'CONFLICT') return failResult(`YQN OS Agent 未就绪：${message}`);
          return failResult(message);
        }
        const parsed = analysis(payload?.data);
        return parsed ? okResult(parsed) : failResult('YQN OS 邮件分析结果格式无效');
      } catch (error) {
        if (controller.signal.aborted && !outerSignal?.aborted) return failResult('YQN OS 邮件分析超时，请稍后重试');
        return failResult(`YQN OS 邮件分析失败：${errorDetail(error)}`, error);
      } finally {
        clearTimeout(timer);
        outerSignal?.removeEventListener('abort', abort);
      }
    },
  };
}
