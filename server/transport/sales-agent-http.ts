import type { AuthService } from '../services/auth';
import type { AiKbService } from '../services/ai-kb';
import { KbAgentError } from '../services/ai-kb';
import { SALES_AGENT_ROUTES } from '../core/sales-agent';
import { body, send, type BrowserHandler } from './http';
import { failure, success } from '../core/crm';

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;
const LONG_AGENT_TIMEOUT_MS = 130_000;
const MAX_BODY_BYTES = 256 * 1024;

function safeFailure(error: unknown) {
  if (error instanceof KbAgentError) {
    if (error.code === 'kb_login_required' || error.code === 'qyn_os_agent_binding_required') {
      return failure('KB_AUTH_REQUIRED', error.message);
    }
    if (error.code === 'sales_agent_invalid_input') {
      return failure('INVALID_INPUT', error.message);
    }
    if (error.code === 'qyn_os_agent_missing' || error.code === 'qyn_os_agent_ambiguous') {
      return failure('CONFLICT', error.message);
    }
    if (error.code === 'kb_agent_unknown') {
      return failure('NOT_FOUND', '销售 Agent 未配置');
    }
    if (error.code === 'sales_agent_empty_output' || error.code === 'sales_agent_invalid_output') {
      return failure('UNAVAILABLE', '销售任务卡结果暂不可用，请稍后重试');
    }
    return failure(error.status === 401 ? 'UNAUTHORIZED' : 'UNAVAILABLE', '销售 Agent 暂不可用，请稍后重试');
  }
  return failure('UNAVAILABLE', '销售 Agent 暂不可用，请稍后重试');
}

export function createSalesAgentHandler(auth: AuthService, kb: AiKbService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== SALES_AGENT_ROUTES.guide || request.method !== 'POST') {
      send(response, failure('NOT_FOUND', '销售 Agent 接口不存在'));
      return;
    }
    const token = BEARER.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    const identity = await auth.me(token, 'api');
    if (!identity.ok) { send(response, identity); return; }

    request.setTimeout(LONG_AGENT_TIMEOUT_MS);
    response.setTimeout(LONG_AGENT_TIMEOUT_MS);
    const input = await body(request, MAX_BODY_BYTES);
    if (!input.ok) { send(response, input); return; }

    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    let question = '';
    let startedAt: number | null = null;
    try {
      const result = await kb.guideSalesAgent(identity.data, input.data, controller.signal);
      question = result.question;
      startedAt = result.startedAt;
      await kb.recordUsage(identity.data, 'qyn-os-sales', result.question, result.output, 'ok', Date.now() - result.startedAt);
      send(response, success(result.guide));
    } catch (error) {
      if (startedAt !== null) {
        await kb.recordUsage(identity.data, 'qyn-os-sales', question, '', 'error', Date.now() - startedAt);
      }
      send(response, safeFailure(error));
    }
  };
}
