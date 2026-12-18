import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_ROUTES, ONLINE_DEFAULTS } from '../../server/core/auth';
import type { AuthService } from '../../server/services/auth';
import { createOnlineServer } from '../../server/transport/http';

let server: ReturnType<typeof createOnlineServer> | null = null;

async function start(navigatorAccess: AuthService['navigatorAccess']) {
  const service = { navigatorAccess } as AuthService;
  server = createOnlineServer(service, { allow: () => true }, {
    ...ONLINE_DEFAULTS, navigator_url: 'http://127.0.0.1:8795',
  }, { write: () => undefined }, 'partner-key-test');
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing test address');
  return `http://127.0.0.1:${address.port}`;
}

async function post(base: string, token: string) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const request = httpRequest(`${base}${API_ROUTES.navigatorPartnerKey}`, {
      method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {},
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('end', () => {
        try { resolve({ status: response.statusCode || 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.end();
  });
}

describe('center Navigator Partner key route', () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = null;
  });

  it('forwards the current center identity to the internal Navigator API without exposing OAuth', async () => {
    const navigatorAccess = vi.fn(async () => ({ ok: true as const, data: {
      userId: 'user-1', email: 'sales@example.test', displayName: 'Sales', role: 'sales' as const,
    } }));
    const upstream = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { secret: 'nav_sec_test' } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', upstream);
    const base = await start(navigatorAccess);
    const result = await post(base, 'center-token');
    expect(result).toEqual({ status: 200, body: { ok: true, data: { secret: 'nav_sec_test' } } });
    expect(navigatorAccess).toHaveBeenCalledWith('center-token');
    expect(upstream).toHaveBeenCalledWith('http://127.0.0.1:8795/api/prospector/partner-key', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer center-token' }),
    }));
  });

  it('does not call Navigator when the center account lacks Navigator access', async () => {
    const navigatorAccess = vi.fn(async () => ({ ok: false as const, error: { code: 'FORBIDDEN' as const, message: '无权限' } }));
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const base = await start(navigatorAccess);
    const result = await post(base, 'center-token');
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(upstream).not.toHaveBeenCalled();
  });
});
