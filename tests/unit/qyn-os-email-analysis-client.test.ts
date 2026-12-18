import { describe, expect, it, vi } from 'vitest';
import { createQynOsEmailAnalysisService, type QynOsEmailAnalysisInput } from '../../src/main/services/qyn-os-email-analysis.service';

const session = { baseUrl: 'https://center.example/', accessToken: 'center-token' };
const input: QynOsEmailAnalysisInput = {
  mail: {
    id: 123,
    fromEmail: 'buyer@example.test',
    to: ['sales@example.test'],
    subject: 'RFQ Shanghai to Santos',
    bodyText: 'Please quote 2x40HQ.',
    receivedAt: '2026-12-14T09:30:00+08:00',
  },
};

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const validAnalysis = {
  category: 'quote_request', priority: 'important', requiresAction: true,
  summary: '客户询价', nextAction: '查询运价', dueHint: null,
  confidence: 0.91, evidence: ['Please quote 2x40HQ'], analyzerVersion: 'qyn-os-email-v1',
};

describe('QYN OS email analysis desktop client', () => {
  it('posts to the same-origin center route with the center token', async () => {
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe('https://center.example/api/ai/qyn-os/email/analyze');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer center-token');
      expect(JSON.parse(String(init?.body))).toEqual(input);
      return response({ ok: true, data: validAnalysis });
    });
    const client = createQynOsEmailAnalysisService({ fetchImpl, session: () => session });

    await expect(client.analyze(input)).resolves.toEqual({ success: true, data: validAnalysis });
  });

  it('does not call the network without a center session', async () => {
    const fetchImpl = vi.fn();
    const client = createQynOsEmailAnalysisService({ fetchImpl, session: () => null });
    await expect(client.analyze(input)).resolves.toMatchObject({ success: false, error: expect.stringContaining('中心登录态') });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('distinguishes expired login and missing YQN OS agent', async () => {
    const unauthorized = createQynOsEmailAnalysisService({
      session: () => session,
      fetchImpl: async () => response({ ok: false, error: { code: 'UNAUTHORIZED', message: 'expired' } }, 401),
    });
    await expect(unauthorized.analyze(input)).resolves.toMatchObject({ success: false, error: '中心登录已失效，请重新登录后再试' });

    const kbExpired = createQynOsEmailAnalysisService({
      session: () => session,
      fetchImpl: async () => response({ ok: false, error: { code: 'KB_AUTH_REQUIRED', message: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接' } }),
    });
    await expect(kbExpired.analyze(input)).resolves.toMatchObject({
      success: false,
      error: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    });

    const legacyKbExpired = createQynOsEmailAnalysisService({
      session: () => session,
      fetchImpl: async () => response({ ok: false, error: { code: 'UNAUTHORIZED', message: '会话已被顶号或已登出' } }),
    });
    await expect(legacyKbExpired.analyze(input)).resolves.toMatchObject({
      success: false,
      error: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    });

    const missing = createQynOsEmailAnalysisService({
      session: () => session,
      fetchImpl: async () => response({ ok: false, error: { code: 'CONFLICT', message: '当前账号未找到 Agent' } }, 409),
    });
    await expect(missing.analyze(input)).resolves.toMatchObject({ success: false, error: expect.stringContaining('YQN OS Agent 未就绪') });
  });

  it('renews the center session once and retries after a 401', async () => {
    const calls: string[] = [];
    const client = createQynOsEmailAnalysisService({
      session: () => session,
      renewSession: async () => ({ baseUrl: 'https://center.example', accessToken: 'renewed-token' }),
      fetchImpl: async (_url, init) => {
        const token = new Headers(init?.headers).get('Authorization') || '';
        calls.push(token);
        return token === 'Bearer renewed-token'
          ? response({ ok: true, data: validAnalysis })
          : response({ ok: false, error: { code: 'UNAUTHORIZED', message: 'expired' } }, 401);
      },
    });

    await expect(client.analyze(input)).resolves.toEqual({ success: true, data: validAnalysis });
    expect(calls).toEqual(['Bearer center-token', 'Bearer renewed-token']);
  });

  it('rejects an unexpected response shape', async () => {
    const client = createQynOsEmailAnalysisService({
      session: () => session,
      fetchImpl: async () => response({ ok: true, data: { summary: 'missing fields' } }),
    });
    await expect(client.analyze(input)).resolves.toMatchObject({ success: false, error: 'YQN OS 邮件分析结果格式无效' });
  });
});
