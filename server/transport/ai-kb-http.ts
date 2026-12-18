import type { AuthService } from '../services/auth';
import type { AiKbService } from '../services/ai-kb';
import { KbAgentError } from '../services/ai-kb';
import { KB_AGENT_ROUTES, KB_LIMITS, kbAgent } from '../core/ai-kb';
import { body, send, type BrowserHandler } from './http';
import { failure, success } from '../core/crm';

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;
const LONG_AGENT_TIMEOUT_MS = KB_LIMITS.chatTimeoutMs + 10_000;

function finalContent(accumulated: string): string {
  const match = accumulated.match(/event:\s*assistant\.final\s*[\r\n]+data:\s*(\{[\s\S]*?\})[\r\n]*/);
  const raw = match?.[1];
  if (!raw) return '';
  try {
    const payload = JSON.parse(raw);
    return typeof payload?.content === 'string' ? payload.content : '';
  } catch {
    return '';
  }
}

export function createAiKbHandler(auth: AuthService, kb: AiKbService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = url.pathname;
    if (!Object.values(KB_AGENT_ROUTES).some((value) => value === route)) {
      send(response, failure('NOT_FOUND', 'KB Agent 接口不存在'));
      return;
    }
    const token = BEARER.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    const identity = await auth.me(token, 'api');
    if (!identity.ok) { send(response, identity); return; }

    try {
      if (request.method === 'GET' && route === KB_AGENT_ROUTES.agents) {
        send(response, success(await kb.agents(identity.data)));
        return;
      }
      if (request.method === 'POST' && route === KB_AGENT_ROUTES.bindStart) {
        send(response, success(await kb.bindStart(identity.data)));
        return;
      }
      if (request.method === 'GET' && route === KB_AGENT_ROUTES.bindStatus) {
        const state = url.searchParams.get('state') ?? '';
        send(response, success(await kb.bindStatus(identity.data, state)));
        return;
      }
      if (request.method === 'POST' && route === KB_AGENT_ROUTES.analyzeEmail) {
        request.setTimeout(LONG_AGENT_TIMEOUT_MS);
        response.setTimeout(LONG_AGENT_TIMEOUT_MS);
        const input = await body(request, 256 * 1024);
        if (!input.ok) { send(response, input); return; }
        const controller = new AbortController();
        response.on('close', () => { if (!response.writableEnded) controller.abort(); });
        const result = await kb.analyzeEmail(identity.data, input.data, controller.signal);
        await kb.recordUsage(identity.data, 'qyn-os-sales', result.question, result.output, 'ok', Date.now() - result.startedAt);
        send(response, success(result.analysis));
        return;
      }
      if (request.method === 'POST' && route === KB_AGENT_ROUTES.chat) {
        const input = await body(request, 256 * 1024);
        if (!input.ok) { send(response, input); return; }
        const raw = input.data as Record<string, unknown>;
        const agent = kbAgent(raw.assistant);
        if (!agent) { send(response, failure('INVALID_INPUT', '助手不存在')); return; }
        const controller = new AbortController();
        response.on('close', () => { if (!response.writableEnded) controller.abort(); });
        const result = await kb.chat(identity.data, {
          assistant: agent.key,
          question: String(raw.question ?? ''),
          session_id: typeof raw.session_id === 'string' ? raw.session_id : undefined,
          context: raw.context && typeof raw.context === 'object' && !Array.isArray(raw.context)
            ? raw.context as Record<string, unknown> : undefined,
        }, controller.signal);
        response.statusCode = 200;
        response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        response.setHeader('Cache-Control', 'no-cache, no-transform');
        response.setHeader('Connection', 'keep-alive');
        response.flushHeaders?.();
        const reader = result.response.body!.getReader();
        let accumulated = '';
        let status: 'ok' | 'error' = 'ok';
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const buffer = Buffer.from(value);
            response.write(buffer);
            accumulated += buffer.toString('utf8');
            if (accumulated.length > 300_000) accumulated = accumulated.slice(-300_000);
          }
        } catch (error) {
          status = 'error';
          if (!controller.signal.aborted) {
            response.write('event: error\ndata: ' + JSON.stringify({
              code: 'kb_stream_interrupted',
              message: error instanceof Error ? error.message : '知识库流式响应中断',
            }) + '\n\n');
          }
        } finally {
          response.end();
          await kb.recordUsage(identity.data, agent.key, result.question,
            finalContent(accumulated), status, Date.now() - result.startedAt);
        }
        return;
      }
      send(response, failure('NOT_FOUND', 'KB Agent 接口不存在'));
    } catch (error) {
      if (error instanceof KbAgentError) {
        if (error.code === 'kb_login_required' || error.code === 'qyn_os_agent_binding_required') {
          send(response, failure('KB_AUTH_REQUIRED', error.message));
          return;
        }
        const code = error.status === 401 ? 'UNAUTHORIZED'
          : error.status === 400 ? 'INVALID_INPUT'
            : error.status === 409 ? 'CONFLICT'
              : 'UNAVAILABLE';
        send(response, failure(code, error.message));
        return;
      }
      send(response, failure('UNAVAILABLE', error instanceof Error ? error.message : 'KB Agent 请求失败'));
    }
  };
}
