import { failure } from '../core/crm';
import { LEAD_SOURCE_POOL_ROUTES } from '../core/lead-source-pool';
import type { LeadSourcePoolService } from '../services/lead-source-pool';
import { send, type BrowserHandler } from './http';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/;

export function createLeadSourcePoolHandler(service: LeadSourcePoolService): BrowserHandler {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const token = TOKEN.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (!token) { send(response, failure('UNAUTHORIZED', '请先登录中心账号')); return; }
    if (request.method === 'GET' && url.pathname === LEAD_SOURCE_POOL_ROUTES.list) {
      send(response, await service.list(token, {
        search: url.searchParams.get('search') ?? '',
        country: url.searchParams.get('country') ?? '',
        segment: url.searchParams.get('segment') ?? '',
        source: url.searchParams.get('source') ?? '',
        lane: url.searchParams.get('lane') ?? '',
        review: url.searchParams.get('review') ?? '',
        hasEmail: url.searchParams.get('hasEmail') ?? '',
        status: url.searchParams.get('status') ?? 'all',
        limit: url.searchParams.get('limit') ?? undefined,
        offset: url.searchParams.get('offset') ?? undefined,
      }));
      return;
    }
    send(response, failure('NOT_FOUND', '公海线索库接口不存在'));
  };
}
