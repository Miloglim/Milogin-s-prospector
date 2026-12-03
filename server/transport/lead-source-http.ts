import { failure } from '../core/crm';
import { LEAD_SOURCE_ROUTES } from '../core/lead-source';
import type { LeadSourceService } from '../services/lead-source';
import { body, send, type BrowserHandler } from './http';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/;

export function createLeadSourceHandler(service: LeadSourceService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== LEAD_SOURCE_ROUTES.tradesparq) { send(response, failure('NOT_FOUND', '查询接口不存在')); return; }
    if (request.method !== 'POST') { send(response, failure('INVALID_INPUT', '请使用 POST')); return; }
    const token = TOKEN.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    const input = await body(request, 16 * 1024);
    if (!input.ok) { send(response, input); return; }
    send(response, await service.search(token, input.data));
  };
}
