import { failure } from '../core/crm';
import { LEAD_CANDIDATE_ROUTES } from '../core/lead-candidate';
import type { LeadCandidateService } from '../services/lead-candidate';
import { body, send, type BrowserHandler } from './http';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/;
const STATUS = /^\/api\/crm\/lead-candidates\/([a-f0-9-]{36})\/status$/i;

export function createLeadCandidateHandler(service: LeadCandidateService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const token = TOKEN.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    if (request.method === 'GET' && url.pathname === LEAD_CANDIDATE_ROUTES.base) {
      send(response, await service.list(token, {
        status: url.searchParams.get('status') ?? undefined,
        search: url.searchParams.get('search') ?? undefined,
        limit: Number(url.searchParams.get('limit') ?? 50),
        offset: Number(url.searchParams.get('offset') ?? 0),
      }));
      return;
    }
    if (request.method === 'POST' && url.pathname === LEAD_CANDIDATE_ROUTES.base) {
      const input = await body(request, 64 * 1024);
      if (!input.ok) { send(response, input); return; }
      send(response, await service.add(token, input.data));
      return;
    }
    const status = STATUS.exec(url.pathname);
    if (request.method === 'POST' && status) {
      const input = await body(request, 4096);
      if (!input.ok) { send(response, input); return; }
      const value = input.data && typeof input.data === 'object' && 'status' in input.data ? (input.data as { status?: unknown }).status : undefined;
      send(response, await service.setStatus(token, status[1]!, value));
      return;
    }
    send(response, failure('NOT_FOUND', '候选库接口不存在'));
  };
}
