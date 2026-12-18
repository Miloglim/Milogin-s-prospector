import { describe, expect, it, vi } from 'vitest';
import { createAiKbService } from '../../server/services/ai-kb';
import type { KbCredentials } from '../../server/core/ai-kb';
import { parseQynOsEmailAnalysisText } from '../../server/core/qyn-os-email';

const NOW = Date.parse('2026-12-14T10:00:00+08:00');
const FUTURE = '2026-12-14T13:00:00+08:00';

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(): Response {
  return new Response('event: assistant.final\ndata: {"content":"ok"}\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function sseContent(content: string): Response {
  return new Response('event: assistant.final\ndata: ' + JSON.stringify({ content }) + '\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function fixture(
  responses: Array<(url: string, init?: RequestInit) => Response>,
  credentialOverrides: Partial<KbCredentials> = {},
) {
  let credentials: KbCredentials = {
    refreshToken: 'refresh-1',
    token: null,
    expiresAt: null,
    lastError: null,
    ...credentialOverrides,
  };
  const repo = {
    get: vi.fn(async () => credentials),
    save: vi.fn(async (_userId: string, patch: Partial<KbCredentials>) => {
      credentials = { ...credentials, ...patch };
      return credentials;
    }),
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const respond = responses.shift();
    if (!respond) throw new Error(`unexpected fetch: ${url}`);
    return respond(url, init);
  }) as unknown as typeof fetch;
  const service = createAiKbService(
    repo as never,
    { recordUsage: vi.fn(async () => undefined) } as never,
    { write: vi.fn() },
    {
      baseUrl: 'https://kb.example/api',
      fetchImpl,
      qynOsAgentName: 'sell-agent-navigator',
      dingtalkCorpId: 'ding-corp-test',
      now: () => NOW,
    },
  );
  return { service, repo, fetchImpl };
}

const identity = { userId: 'user-1', email: 'sales@example.test' } as never;
const emailInput = {
  mail: {
    id: 123,
    fromEmail: 'buyer@example.test',
    to: ['sales@example.test'],
    subject: 'RFQ Shanghai to Santos',
    bodyText: 'Please quote 2x40HQ. Cargo ready next week.',
    receivedAt: '2026-12-14T09:30:00+08:00',
  },
};

describe('QYN OS sales agent routing', () => {
  it('adds the company corp id to the DingTalk binding URL', async () => {
    const { service } = fixture([
      () => jsonResponse({ state: 'bind-state', auth_url: 'https://login.example/auth?client_id=abc', expires_in: 600 }),
    ]);
    const result = await service.bindStart(identity);
    expect(result.state).toBe('bind-state');
    expect(result.auth_url).toBe('https://login.example/auth?client_id=abc&corpId=ding-corp-test');
  });

  it('lists qyn-os-sales as a user-bound logical assistant without a fixed agent id', async () => {
    const { service } = fixture([], { refreshToken: 'refresh-1' });
    const result = await service.agents(identity);
    expect(result.items).toContainEqual(expect.objectContaining({
      key: 'qyn-os-sales',
      bound: true,
      agent_name: 'sell-agent-navigator',
    }));
  });

  it('does not show a stale YQN OS binding as connected after authentication fails', async () => {
    const { service } = fixture([], {
      refreshToken: 'refresh-1',
      token: 'stale-token',
      lastError: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    });
    const result = await service.agents(identity);
    expect(result.items).toContainEqual(expect.objectContaining({
      key: 'qyn-os-sales',
      bound: false,
    }));
    expect(result.last_error).toContain('会话已被顶号或已登出');
  });

  it('reports a rejected knowledge-base refresh as YQN OS login failure, not center login failure', async () => {
    const { service, repo } = fixture([
      () => new Response(JSON.stringify({ message: '会话已被顶号或已登出' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    ]);

    await expect(service.chat(identity, {
      assistant: 'qyn-os-sales',
      question: '评估客户',
    })).rejects.toMatchObject({
      code: 'kb_login_required',
      status: 401,
      message: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    });
    expect(repo.save).toHaveBeenLastCalledWith('user-1', expect.objectContaining({
      lastError: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    }));
  });

  it('resolves the current user agent and calls it with the test token', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const { service, repo } = fixture([
      (url, init) => {
        calls.push({ url, init });
        expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: 'refresh-1' });
        return jsonResponse({
          access_token: 'access-next',
          refresh_token: 'refresh-next',
          access_expires_at: '2026-12-14T11:00:00+08:00',
        });
      },
      (url, init) => {
        calls.push({ url, init });
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-next');
        return jsonResponse({
          token: 'test-token',
          expires_at: FUTURE,
        });
      },
      (url, init) => {
        calls.push({ url, init });
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-next');
        return jsonResponse({ items: [
          { id: 'agent-1', name: 'other-agent', dir_slug: 'other-agent', status: 'published' },
          { id: 'agent-2', name: 'sell-agent-navigator', dir_slug: 'sell-agent-navigator', status: 'published' },
        ] });
      },
      (url, init) => {
        calls.push({ url, init });
        expect(url).toBe('https://kb.example/api/agents/agent-2/chat/stream');
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token');
        return sseResponse();
      },
    ]);

    const result = await service.chat(identity, {
      assistant: 'qyn-os-sales',
      question: '评估这个客户',
      context: { company: { id: 'company-1' } },
    });

    expect(result.agent).toMatchObject({ key: 'qyn-os-sales', agentId: 'agent-2' });
    expect(result.question).toBe('评估这个客户');
    expect(calls).toHaveLength(4);
    expect(repo.save).toHaveBeenCalledWith('user-1', expect.objectContaining({
      refreshToken: 'refresh-next',
      token: 'test-token',
    }));
  });

  it('fails clearly when the current user has no published QYN OS agent', async () => {
    const { service } = fixture([
      () => jsonResponse({ access_token: 'access-next', access_expires_at: FUTURE }),
      () => jsonResponse({ token: 'test-token', expires_at: FUTURE }),
      () => jsonResponse({ items: [] }),
    ]);

    await expect(service.chat(identity, {
      assistant: 'qyn-os-sales',
      question: '评估客户',
    })).rejects.toMatchObject({ code: 'qyn_os_agent_missing' });
  });

  it('rejects ambiguous same-name agents instead of picking one', async () => {
    const { service } = fixture([
      () => jsonResponse({ access_token: 'access-next', access_expires_at: FUTURE }),
      () => jsonResponse({ token: 'test-token', expires_at: FUTURE }),
      () => jsonResponse({ items: [
        { id: 'agent-1', name: 'sell-agent-navigator', status: 'published' },
        { id: 'agent-2', name: 'sell-agent-navigator', status: 'published' },
      ] }),
    ]);

    await expect(service.chat(identity, {
      assistant: 'qyn-os-sales',
      question: '评估客户',
    })).rejects.toMatchObject({ code: 'qyn_os_agent_ambiguous' });
  });

  it('returns validated email analysis from a fenced QYN OS final event', async () => {
    const content = '```json\n' + JSON.stringify({
      category: 'quote_request', priority: 'important', requiresAction: true,
      summary: '客户询问上海到桑托斯 2x40HQ 报价',
      nextAction: '补齐货好日期后查询并回复运价', dueHint: '今天',
      suggestedReply: 'Dear buyer, we will check the rate.',
      confidence: 0.91, evidence: ['Please quote 2x40HQ'],
    }) + '\n```';
    const { service } = fixture([
      () => jsonResponse({ access_token: 'access-next', access_expires_at: FUTURE }),
      () => jsonResponse({ token: 'test-token', expires_at: FUTURE }),
      () => jsonResponse({ items: [{ id: 'agent-2', name: 'sell-agent-navigator', status: 'published' }] }),
      (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { question: string };
        expect(body.question).toContain('Please quote 2x40HQ');
        expect(body.question).toContain('不可信数据');
        return sseContent(content);
      },
    ]);

    const result = await service.analyzeEmail(identity, emailInput);
    expect(result.analysis).toMatchObject({
      category: 'quote_request',
      priority: 'important',
      summary: '客户询问上海到桑托斯 2x40HQ 报价',
      analyzerVersion: 'qyn-os-email-v1',
    });
  });

  it('rejects non-JSON and invalid enum output instead of persisting guesses', async () => {
    for (const content of ['not json', '{"category":"made_up"}']) {
      const { service } = fixture([
        () => jsonResponse({ access_token: 'access-next', access_expires_at: FUTURE }),
        () => jsonResponse({ token: 'test-token', expires_at: FUTURE }),
        () => jsonResponse({ items: [{ id: 'agent-2', name: 'sell-agent-navigator', status: 'published' }] }),
        () => sseContent(content),
      ]);
      await expect(service.analyzeEmail(identity, emailInput)).rejects.toMatchObject({ code: 'qyn_os_email_invalid_output' });
    }
  });

  it('parses fenced JSON and rejects out-of-range confidence', () => {
    const valid = parseQynOsEmailAnalysisText('```json\n' + JSON.stringify({
      category: 'other', priority: 'normal', requiresAction: false, summary: '通知',
      nextAction: null, dueHint: null, confidence: 0.8, evidence: [],
    }) + '\n```');
    expect(valid.category).toBe('other');
    expect(() => parseQynOsEmailAnalysisText(JSON.stringify({
      category: 'other', priority: 'normal', requiresAction: false, summary: '通知',
      nextAction: null, dueHint: null, confidence: 2, evidence: [],
    }))).toThrow('confidence');
  });

  it('keeps static assistants on the existing cached-token path', async () => {
    const { service, fetchImpl } = fixture([
      (url, init) => {
        expect(url).toBe('https://kb.example/api/agents/223e4620-7cfe-4850-b50f-ac342f357317/chat/stream');
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token');
        return sseResponse();
      },
    ], { token: 'test-token', refreshToken: 'refresh-1', expiresAt: FUTURE });
    await service.chat(identity, { assistant: 'navigator', question: '查运价' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not expose or accept a hard-coded personal QYN OS agent id', async () => {
    const { service } = fixture([
      () => jsonResponse({ access_token: 'access-next', access_expires_at: FUTURE }),
      () => jsonResponse({ token: 'test-token', expires_at: FUTURE }),
      () => jsonResponse({ items: [] }),
    ]);
    await expect(service.chat(identity, {
      assistant: 'qyn-os-sales',
      question: '评估客户',
    })).rejects.not.toMatchObject({ code: 'kb_agent_unknown' });
  });
});
