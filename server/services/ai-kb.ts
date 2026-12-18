import type { Identity } from '../core/auth';
import {
  DEFAULT_QYN_OS_SALES_AGENT_NAME,
  KB_AGENTS,
  KB_LIMITS,
  isDynamicKbAgent,
  kbAgent,
  type KbAgent,
  type KbAgentKey,
  type KbChatInput,
  type ResolvedKbAgent,
} from '../core/ai-kb';
import {
  QYN_OS_EMAIL_LIMITS,
  buildQynOsEmailPrompt,
  extractAssistantFinalContent,
  parseQynOsEmailAnalysisText,
  parseQynOsEmailInput,
  type QynOsEmailAnalysis,
  type QynOsEmailAnalyzeInput,
} from '../core/qyn-os-email';
import {
  SALES_AGENT_LIMITS,
  buildSalesAgentGuidePrompt,
  parseSalesAgentGuideInput,
  parseSalesAgentGuideText,
  type SalesAgentGuideResult,
} from '../core/sales-agent';
import type { AiRepository } from '../core/ai';
import type { PostgresAiKbRepository } from '../adapters/postgres/ai-kb-repository';

const QYN_AGENT_CACHE_MS = 5 * 60 * 1000;
const QYN_ACCESS_CACHE_MS = 10 * 60 * 1000;
const DEFAULT_DINGTALK_CORP_ID = 'ding8fca722c713c3796';

type Log = { write(level: string, context: string, message: string): void };

type KbSession = { testToken: string; accessToken: string | null };

export interface AiKbServiceOptions {
  baseUrl?: string;
  serviceToken?: string;
  qynOsAgentName?: string;
  dingtalkCorpId?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  qynAgentCacheMs?: number;
}

export class KbAgentError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function createAiKbService(
  repo: PostgresAiKbRepository,
  aiRepo: AiRepository,
  log: Log,
  options: AiKbServiceOptions = {},
) {
  const bindings = new Map<string, { userId: string; expiresAt: number }>();
  const qynAgents = new Map<string, { agent: ResolvedKbAgent; expiresAt: number }>();
  const accessTokens = new Map<string, { token: string; expiresAt: number }>();
  const kbBase = (options.baseUrl || process.env.CENTER_KB_BASE_URL || 'https://knowledge.iyunquna.com/api').replace(/\/$/, '');
  const serviceToken = (options.serviceToken ?? process.env.CENTER_KB_SERVICE_TOKEN ?? '').trim();
  const qynAgentName = (options.qynOsAgentName || process.env.CENTER_QYN_OS_AGENT_NAME || DEFAULT_QYN_OS_SALES_AGENT_NAME).trim();
  const dingtalkCorpId = (options.dingtalkCorpId || process.env.CENTER_DINGTALK_CORP_ID || DEFAULT_DINGTALK_CORP_ID).trim();
  const request = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const qynAgentCacheMs = options.qynAgentCacheMs ?? QYN_AGENT_CACHE_MS;

  async function kbJson(path: string, init: RequestInit = {}): Promise<any> {
    const response = await request(kbBase + path, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let payload: any = null;
    try { payload = JSON.parse(text); } catch { payload = null; }
    if (!response.ok) {
      const message = String(payload?.message || payload?.detail || `知识库返回 HTTP ${response.status}`);
      throw new KbAgentError('kb_upstream_error', message, response.status);
    }
    return payload?.data ?? payload;
  }

  const refreshLocks = new Map<string, Promise<KbSession>>();

  function cachedAccessToken(userId: string): string | null {
    const cached = accessTokens.get(userId);
    if (!cached) return null;
    if (cached.expiresAt > now()) return cached.token;
    accessTokens.delete(userId);
    return null;
  }

  async function refreshToken(userId: string, force: boolean): Promise<KbSession> {
    const pending = refreshLocks.get(userId);
    if (pending) return pending;
    const task = refreshTokenUnlocked(userId, force);
    refreshLocks.set(userId, task);
    try { return await task; } finally { refreshLocks.delete(userId); }
  }

  async function refreshTokenUnlocked(userId: string, force: boolean): Promise<KbSession> {
    const cred = await repo.get(userId);
    const expires = cred.expiresAt ? Date.parse(cred.expiresAt) : 0;
    if (!force && cred.token && !cred.lastError && expires - now() > KB_LIMITS.tokenRefreshEarlyMs) {
      return { testToken: cred.token, accessToken: null };
    }
    if (!cred.refreshToken) {
      if (serviceToken) return { testToken: serviceToken, accessToken: null };
      throw new KbAgentError('kb_login_required', '请先在中心绑定知识库账号', 401);
    }
    try {
      const access = await kbJson('/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refresh_token: cred.refreshToken }),
      });
      const accessToken = String(access?.access_token || '');
      if (!accessToken) throw new KbAgentError('kb_refresh_failed', '知识库续期未返回访问令牌');
      const minted = await kbJson('/me/test-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + accessToken },
        body: '{}',
      });
      const token = String(minted?.token || '');
      if (!token) throw new KbAgentError('kb_refresh_failed', '知识库未返回测试令牌');
      await repo.save(userId, {
        refreshToken: String(access?.refresh_token || cred.refreshToken),
        token,
        expiresAt: minted?.expires_at ? new Date(minted.expires_at).toISOString() : null,
        lastError: null,
      });
      accessTokens.set(userId, { token: accessToken, expiresAt: now() + QYN_ACCESS_CACHE_MS });
      log.write('INFO', 'ai.kb.token', `用户 ${userId} 知识库令牌已续期`);
      return { testToken: token, accessToken };
    } catch (error) {
      accessTokens.delete(userId);
      const message = error instanceof Error ? error.message : '知识库续期失败';
      const loginExpired = error instanceof KbAgentError && error.status === 401;
      const normalized = loginExpired ? `YQN OS 登录已失效：${message}，请在设置中重新连接` : message;
      await repo.save(userId, { lastError: normalized.slice(0, 300) });
      if (loginExpired) throw new KbAgentError('kb_login_required', normalized, 401);
      throw error instanceof KbAgentError ? error : new KbAgentError('kb_refresh_failed', message, 401);
    }
  }

  async function resolveAgent(base: KbAgent, userId: string, accessToken: string | null): Promise<ResolvedKbAgent> {
    if (!isDynamicKbAgent(base)) return { ...base, agentId: base.agentId };
    const cached = qynAgents.get(userId);
    if (cached && cached.expiresAt > now()) return cached.agent;
    if (!accessToken) {
      throw new KbAgentError('qyn_os_agent_binding_required', '请先在中心绑定当前员工的知识库账号，以使用自己的 YQN OS Agent', 409);
    }
    const payload = await kbJson('/me/agents', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
    });
    const rows: unknown[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.data?.items)
          ? payload.data.items
          : [];
    const matches = rows.filter((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
      const value = row as Record<string, unknown>;
      return value.status === 'published'
        && typeof value.id === 'string'
        && (value.name === qynAgentName || value.dir_slug === qynAgentName);
    });
    if (!matches.length) {
      throw new KbAgentError('qyn_os_agent_missing', `当前账号未找到已发布的 YQN OS Agent：${qynAgentName}`, 409);
    }
    if (matches.length > 1) {
      throw new KbAgentError('qyn_os_agent_ambiguous', `当前账号有多个同名 YQN OS Agent：${qynAgentName}，请先确认唯一实例`, 409);
    }
    const agent = { ...base, agentId: String((matches[0] as Record<string, unknown>).id) };
    qynAgents.set(userId, { agent, expiresAt: now() + qynAgentCacheMs });
    return agent;
  }

  async function invokeAgent(identity: Identity, configured: KbAgent, question: string, signal?: AbortSignal, sessionId?: string) {
    const dynamic = isDynamicKbAgent(configured);
    const cachedAccess = dynamic ? cachedAccessToken(identity.userId) : null;
    let session = await refreshToken(identity.userId, dynamic && !cachedAccess);
    if (dynamic && cachedAccess && !session.accessToken) session = { ...session, accessToken: cachedAccess };
    let agent = await resolveAgent(configured, identity.userId, session.accessToken);
    const requestBody = {
      question,
      ...(sessionId ? { session_id: sessionId } : {}),
    };
    const send = (accessToken: string, agentId: string) => request(`${kbBase}/agents/${agentId}/chat/stream`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(requestBody),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(KB_LIMITS.chatTimeoutMs)]) : AbortSignal.timeout(KB_LIMITS.chatTimeoutMs),
    });
    let response = await send(session.testToken, agent.agentId);
    if (response.status === 401) {
      qynAgents.delete(identity.userId);
      accessTokens.delete(identity.userId);
      session = await refreshToken(identity.userId, true);
      agent = await resolveAgent(configured, identity.userId, session.accessToken);
      response = await send(session.testToken, agent.agentId);
    }
    if (!response.ok) {
      const upstream = await response.text().catch(() => '');
      throw new KbAgentError(response.status === 401 ? 'kb_login_required' : 'kb_upstream_error',
        response.status === 401 ? '知识库登录已失效，请重新绑定' : `知识库 Agent 返回 HTTP ${response.status}${upstream ? '：' + upstream.slice(0, 200) : ''}`,
        response.status === 401 ? 401 : 502);
    }
    if (!response.body) throw new KbAgentError('kb_upstream_error', '知识库未返回流式响应', 502);
    return { response, agent, question, startedAt: now() };
  }

  async function readFinalOutput(
    result: Awaited<ReturnType<typeof invokeAgent>>,
    streamCode: string,
    streamMessage: string,
    emptyCode: string,
    emptyMessage: string,
  ): Promise<string> {
    const reader = result.response.body!.getReader();
    let accumulated = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void reader.cancel().catch(error => log.write('WARN', 'ai.kb.stream', `取消超时响应流失败：${error instanceof Error ? error.message : String(error)}`));
        reject(new KbAgentError(streamCode, '模型响应超时，请稍后重试', 504));
      }, KB_LIMITS.chatTimeoutMs + 5_000);
    });
    try {
      while (true) {
        const chunk = await Promise.race([reader.read(), deadline]);
        if (chunk.done) break;
        accumulated += Buffer.from(chunk.value).toString('utf8');
        if (accumulated.length > 300_000) accumulated = accumulated.slice(-300_000);
      }
    } catch (error) {
      throw new KbAgentError(streamCode, error instanceof Error ? error.message : streamMessage, 502);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const output = extractAssistantFinalContent(accumulated);
    if (!output) throw new KbAgentError(emptyCode, emptyMessage, 502);
    return output;
  }

  return {
    async agents(identity: Identity) {
      const cred = await repo.get(identity.userId);
      const sharedBound = Boolean(cred.refreshToken) || Boolean(serviceToken);
      return {
        items: KB_AGENTS.map((agent) => ({
          key: agent.key,
          name: agent.name,
          bound: isDynamicKbAgent(agent) ? Boolean(cred.refreshToken) && !cred.lastError : sharedBound,
          ...(isDynamicKbAgent(agent) ? { agent_name: qynAgentName } : {}),
        })),
        service_token: Boolean(serviceToken),
        last_error: cred.lastError,
      };
    },

    async bindStart(identity: Identity) {
      const data = await kbJson('/auth/dingtalk/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ device_type: 'web' }),
      });
      const state = String(data?.state || '');
      const rawAuthUrl = String(data?.auth_url || '');
      if (!state || !rawAuthUrl) throw new KbAgentError('kb_bind_failed', '知识库未返回登录地址', 502);
      let authUrl = rawAuthUrl;
      try {
        const url = new URL(rawAuthUrl);
        if (dingtalkCorpId && !url.searchParams.has('corpId')) url.searchParams.set('corpId', dingtalkCorpId);
        authUrl = url.toString();
      } catch {
        throw new KbAgentError('kb_bind_failed', '知识库返回的登录地址无效', 502);
      }
      bindings.set(state, { userId: identity.userId, expiresAt: now() + KB_LIMITS.bindStateTtlMs });
      return { auth_url: authUrl, state, expires_in: Math.floor(KB_LIMITS.bindStateTtlMs / 1000) };
    },

    async bindStatus(identity: Identity, state: string) {
      const pending = bindings.get(state);
      if (!pending || pending.userId !== identity.userId || pending.expiresAt < now()) {
        throw new KbAgentError('kb_bind_expired', '登录会话已过期，请重新扫码', 400);
      }
      const data = await kbJson('/auth/dingtalk/status?state=' + encodeURIComponent(state));
      const status = String(data?.status || '');
      if (status === 'pending' || status === 'processing') return { status: 'pending' };
      if (status !== 'success') throw new KbAgentError('kb_bind_failed', String(data?.message || '知识库登录失败'), 400);
      const refreshToken = String(data?.refresh_token || '');
      if (!refreshToken) throw new KbAgentError('kb_bind_failed', '知识库未返回续期凭据', 502);
      accessTokens.delete(identity.userId);
      qynAgents.delete(identity.userId);
      await repo.save(identity.userId, { refreshToken, token: null, expiresAt: null, lastError: null });
      await refreshTokenForUser(identity.userId);
      bindings.delete(state);
      return { status: 'connected' };
    },

    async chat(identity: Identity, input: KbChatInput, signal?: AbortSignal) {
      const configured = kbAgent(input.assistant);
      if (!configured) throw new KbAgentError('kb_agent_unknown', '未配置该助手', 404);
      const question = String(input.question || '').trim();
      if (!question || question.length > KB_LIMITS.maxQuestionChars) {
        throw new KbAgentError('kb_invalid_question', `问题不能为空且不超过 ${KB_LIMITS.maxQuestionChars} 字`, 400);
      }
      const contextText = input.context ? JSON.stringify(input.context).slice(0, KB_LIMITS.maxContextChars) : '';
      const result = await invokeAgent(identity, configured, contextText ? `${question}\n\n[产品上下文]\n${contextText}` : question, signal, input.session_id);
      return { ...result, question };
    },

    async analyzeEmail(identity: Identity, input: unknown, signal?: AbortSignal): Promise<{
      analysis: QynOsEmailAnalysis;
      question: string;
      output: string;
      startedAt: number;
    }> {
      const configured = kbAgent('qyn-os-sales');
      if (!configured) throw new KbAgentError('kb_agent_unknown', '未配置 YQN OS 销售助手', 404);
      let normalized: QynOsEmailAnalyzeInput;
      try {
        normalized = parseQynOsEmailInput(input);
      } catch (error) {
        throw new KbAgentError('qyn_os_email_invalid_input', error instanceof Error ? error.message : '邮件分析参数无效', 400);
      }
      const question = buildQynOsEmailPrompt(normalized);
      if (question.length > QYN_OS_EMAIL_LIMITS.questionChars) {
        throw new KbAgentError('qyn_os_email_invalid_input', '邮件分析输入过长', 400);
      }
      const result = await invokeAgent(identity, configured, question, signal);
      const output = await readFinalOutput(
        result,
        'qyn_os_email_stream_failed',
        'YQN OS 邮件分析响应中断',
        'qyn_os_email_empty_output',
        'YQN OS 未返回邮件分析结果',
      );
      try {
        return {
          analysis: parseQynOsEmailAnalysisText(output),
          question: result.question,
          output,
          startedAt: result.startedAt,
        };
      } catch (error) {
        throw new KbAgentError('qyn_os_email_invalid_output', error instanceof Error ? error.message : 'YQN OS 邮件分析结果格式无效', 502);
      }
    },

    async guideSalesAgent(identity: Identity, input: unknown, signal?: AbortSignal): Promise<{
      guide: SalesAgentGuideResult;
      question: string;
      output: string;
      startedAt: number;
    }> {
      const configured = kbAgent('qyn-os-sales');
      if (!configured) throw new KbAgentError('kb_agent_unknown', '未配置 YQN OS 销售助手', 404);
      let normalized;
      try {
        normalized = parseSalesAgentGuideInput(input);
      } catch (error) {
        throw new KbAgentError('sales_agent_invalid_input', error instanceof Error ? error.message : '销售任务卡参数无效', 400);
      }
      const question = buildSalesAgentGuidePrompt(normalized);
      if (question.length > SALES_AGENT_LIMITS.promptChars) {
        throw new KbAgentError('sales_agent_invalid_input', '销售任务卡输入过长', 400);
      }
      const result = await invokeAgent(identity, configured, question, signal);
      const output = await readFinalOutput(
        result,
        'sales_agent_stream_failed',
        '销售 Agent 响应中断',
        'sales_agent_empty_output',
        '销售 Agent 未返回任务卡结果',
      );
      try {
        return {
          guide: parseSalesAgentGuideText(output),
          question: result.question,
          output,
          startedAt: result.startedAt,
        };
      } catch (error) {
        throw new KbAgentError('sales_agent_invalid_output', error instanceof Error ? error.message : '销售任务卡结果格式无效', 502);
      }
    },
    async recordUsage(identity: Identity, assistant: KbAgentKey, question: string, output: string, status: 'ok' | 'error', latencyMs: number) {
      try {
        await aiRepo.recordUsage({
          userId: identity.userId,
          product: assistant === 'navigator' ? 'navigator' : 'prospector',
          feature: 'agent',
          model: 'kb-agent',
          inputTokens: estimateTokens(question),
          outputTokens: estimateTokens(output || ''),
          status,
          latencyMs,
        });
      } catch (error) {
        log.write('WARN', 'ai.kb.usage', `用量记录失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };

  async function refreshTokenForUser(userId: string) {
    return refreshToken(userId, true);
  }
}

export type AiKbService = ReturnType<typeof createAiKbService>;
