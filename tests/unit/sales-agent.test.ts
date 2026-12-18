import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createAiKbService, KbAgentError } from '../../server/services/ai-kb';
import { createSalesAgentHandler } from '../../server/transport/sales-agent-http';
import {
  SALES_AGENT_ROUTES,
  parseSalesAgentGuideInput,
  parseSalesAgentGuideText,
  type SalesAgentGuideResult,
} from '../../server/core/sales-agent';
import { success } from '../../server/core/crm';
import { createSalesAgentGuideService } from '../../src/main/services/sales-agent-guide.service';

const NOW = Date.parse('2026-12-15T10:00:00+08:00');
const FUTURE = '2026-12-15T13:00:00+08:00';
const TOKEN = 'a'.repeat(43);
const identity = { userId: 'user-1', email: 'sales@example.test' } as never;

function validGuide(): SalesAgentGuideResult {
  return {
    summary: '先回复客户询价，再由人工确认报价',
    tasks: [{
      id: 'task-1',
      kind: 'quote',
      title: '回复上海到汉堡的询价',
      summary: '客户询问 40HQ 运价',
      reason: '来信明确要求报价',
      priority: 'high',
      dueHint: '今天',
      customerId: 'customer-1',
      contactId: 'contact-1',
      messageId: 123,
      evidence: ['Please quote 40HQ Shanghai to Hamburg'],
      suggestedReply: 'We will confirm the rate shortly.',
      quoteOptions: [{
        carrier: 'Maersk', pol: 'Shanghai', pod: 'Hamburg', containerType: '40HQ',
        price: 1880, currency: 'USD', validFrom: '2026-12-15', validTo: '2026-12-20', etd: '2026-12-28', space: 'available',
      }],
      actions: [{ type: 'open_mail', target: 'inbox:123', params: {} }, { type: 'request_quote' }],
      confidence: 0.86,
    }],
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function sseContent(content: string): Response {
  return new Response('event: assistant.final\ndata: ' + JSON.stringify({ content }) + '\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function fixture(responses: Array<(url: string, init?: RequestInit) => Response>) {
  let credentials = { refreshToken: 'refresh-1', token: null, expiresAt: null, lastError: null };
  const repo = {
    get: vi.fn(async () => credentials),
    save: vi.fn(async (_userId: string, patch: Partial<typeof credentials>) => {
      credentials = { ...credentials, ...patch };
      return credentials;
    }),
  };
  const usage = vi.fn(async () => undefined);
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const respond = responses.shift();
    if (!respond) throw new Error(`unexpected fetch: ${url}`);
    return respond(url, init);
  }) as unknown as typeof fetch;
  const service = createAiKbService(repo as never, { recordUsage: usage } as never, { write: vi.fn() }, {
    baseUrl: 'https://kb.example/api',
    fetchImpl,
    qynOsAgentName: 'sell-agent-navigator',
    now: () => NOW,
  });
  return { service, fetchImpl, usage, repo };
}

function agentResponses(content: string, calls?: Array<{ url: string; init?: RequestInit }>) {
  return [
    (url: string, init?: RequestInit) => { calls?.push({ url, init }); return jsonResponse({ access_token: 'access-next', refresh_token: 'refresh-next' }); },
    (url: string, init?: RequestInit) => { calls?.push({ url, init }); return jsonResponse({ token: 'test-token', expires_at: FUTURE }); },
    (url: string, init?: RequestInit) => { calls?.push({ url, init }); return jsonResponse({ items: [{ id: 'agent-2', name: 'sell-agent-navigator', status: 'published' }] }); },
    (url: string, init?: RequestInit) => { calls?.push({ url, init }); return sseContent(content); },
  ];
}

describe('sales agent contract', () => {
  it('returns a hard timeout even when the center request never settles', async () => {
    const service = createSalesAgentGuideService({
      fetchImpl: () => new Promise(() => {}),
      session: () => ({ baseUrl: 'http://center.test', accessToken: 'token' } as never),
      timeoutMs: 20,
    });
    expect(await service.guide({ question: '下一步' })).toEqual({ ok: false, error: '销售 Agent 超时，请稍后重试' });
  });

  it('parses a valid guide result and rejects illegal actions or out-of-range confidence', () => {
    const guide = parseSalesAgentGuideText(JSON.stringify(validGuide()));
    expect(guide.tasks[0]).toMatchObject({ kind: 'quote', priority: 'high', messageId: 123 });
    expect(guide.tasks[0]!.actions[0]).toMatchObject({ type: 'open_mail', target: 'inbox:123' });

    const invalidAction = validGuide();
    (invalidAction.tasks[0]!.actions[0] as { type: string }).type = 'send_email';
    expect(() => parseSalesAgentGuideText(JSON.stringify(invalidAction))).toThrow('type 不在允许范围');

    const invalidConfidence = validGuide();
    invalidConfidence.tasks[0]!.confidence = 1.01;
    expect(() => parseSalesAgentGuideText(JSON.stringify(invalidConfidence))).toThrow('confidence');
  });

  it('limits question length and rejects secrets or client-supplied identity fields', () => {
    expect(() => parseSalesAgentGuideInput({ question: 'x'.repeat(4001) })).toThrow('question');
    expect(() => parseSalesAgentGuideInput({ question: '跟进客户', userId: 'spoofed' })).toThrow('不允许的字段');
    expect(() => parseSalesAgentGuideInput({ question: '跟进客户', context: { accessToken: 'secret' } })).toThrow('秘密或凭证');
    expect(() => parseSalesAgentGuideInput({ question: '跟进客户', context: { note: 'Bearer ' + 'a'.repeat(30) } })).toThrow('敏感内容');
  });
});

describe('KB sales agent service', () => {
  it('reuses the dynamic agent grant for nearby calls instead of rotating the refresh token every time', async () => {
    const output = JSON.stringify(validGuide());
    const { service, fetchImpl } = fixture([
      ...agentResponses(output),
      (_url, _init) => sseContent(output),
    ]);

    await service.guideSalesAgent(identity, { question: 'first task' });
    await service.guideSalesAgent(identity, { question: 'second task' });

    const urls = vi.mocked(fetchImpl).mock.calls.map(([input]) => String(input));
    expect(urls.filter(url => url.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(urls.filter(url => url.endsWith('/me/agents'))).toHaveLength(1);
  });

  it('uses the current user qyn-os-sales agent path and records prospect usage', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const { service, usage } = fixture(agentResponses(JSON.stringify(validGuide()), calls));

    const result = await service.guideSalesAgent(identity, { question: '整理今天的询价客户' });

    expect(result.guide).toMatchObject({ summary: validGuide().summary });
    expect(calls[calls.length - 1]!.url).toBe('https://kb.example/api/agents/agent-2/chat/stream');
    expect(new Headers(calls[calls.length - 1]!.init?.headers).get('Authorization')).toBe('Bearer test-token');
    const prompt = JSON.parse(String(calls[calls.length - 1]!.init?.body)) as { question: string };
    expect(prompt.question).toContain('不得编造客户');
    expect(prompt.question).toContain('报价必须来自 Navigator');
    expect(prompt.question).toContain('整理今天的询价客户');
    await service.recordUsage(identity, 'qyn-os-sales', result.question, result.output, 'ok', 12);
    expect(usage).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', product: 'prospector', feature: 'agent', model: 'kb-agent', status: 'ok',
    }));
  });

  it('rejects invalid agent JSON and illegal actions instead of returning unchecked output', async () => {
    const { service } = fixture(agentResponses('not json'));
    await expect(service.guideSalesAgent(identity, { question: '生成任务' }))
      .rejects.toMatchObject({ code: 'sales_agent_invalid_output' });

    const bad = validGuide();
    (bad.tasks[0]!.actions[0] as { type: string }).type = 'send_email';
    const second = fixture(agentResponses(JSON.stringify(bad)));
    await expect(second.service.guideSalesAgent(identity, { question: '生成任务' }))
      .rejects.toMatchObject({ code: 'sales_agent_invalid_output' });
  });

  it('rejects invalid input before invoking the KB agent', async () => {
    const { service, fetchImpl } = fixture([]);
    await expect(service.guideSalesAgent(identity, { question: '', context: {} }))
      .rejects.toMatchObject({ code: 'sales_agent_invalid_input' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('sales agent HTTP route', () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = null;
  });

  async function start() {
    const kb = {
      guideSalesAgent: vi.fn(async (_identity: unknown, input: unknown) => {
        try { parseSalesAgentGuideInput(input); } catch (error) {
          throw new KbAgentError('sales_agent_invalid_input', error instanceof Error ? error.message : '参数无效', 400);
        }
        return { guide: validGuide(), question: 'q', output: JSON.stringify(validGuide()), startedAt: Date.now() };
      }),
      recordUsage: vi.fn(async () => undefined),
    };
    const auth = { me: vi.fn(async () => success(identity)) };
    const handler = createSalesAgentHandler(auth as never, kb as never);
    server = createServer((request, response) => { void handler(request, response); });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    return { base: `http://127.0.0.1:${address.port}`, kb };
  }

  async function request(base: string, body?: unknown, token = TOKEN) {
    const response = await fetch(base + SALES_AGENT_ROUTES.guide, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  }

  it('requires center bearer auth and rejects client-supplied identity or oversized bodies', async () => {
    const { base, kb } = await start();
    expect((await request(base, { question: '跟进客户' }, '')).status).toBe(401);
    expect(kb.guideSalesAgent).not.toHaveBeenCalled();
    expect((await request(base, { question: '跟进客户', userId: 'spoofed' })).status).toBe(400);
    expect(kb.guideSalesAgent).toHaveBeenCalledTimes(1);
    expect((await request(base, { question: 'x'.repeat(270_000) })).status).toBe(413);
    expect(kb.guideSalesAgent).toHaveBeenCalledTimes(1);
  });

  it('returns the validated result and records kb-agent usage', async () => {
    const { base, kb } = await start();
    const response = await request(base, { question: '整理今天的询价客户' });
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ ok: true, data: { tasks: [{ id: 'task-1' }] } });
    expect(kb.recordUsage).toHaveBeenCalledWith(identity, 'qyn-os-sales', 'q', expect.any(String), 'ok', expect.any(Number));
  });
});

describe('desktop sales agent adapter', () => {
  it('calls the center sales route without exposing a token to the renderer', async () => {
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://center.example/api/ai/sales/guide');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer center-session-token');
      return jsonResponse({ ok: true, data: validGuide() });
    });
    const service = createSalesAgentGuideService({
      fetchImpl: fetchImpl as never,
      session: () => ({ baseUrl: 'https://center.example', accessToken: 'center-session-token' }),
      renewSession: async () => null,
    });
    const result = await service.guide({ question: '整理今天的询价客户' });
    expect(result).toMatchObject({ ok: true, data: { tasks: [{ id: 'task-1' }] } });
  });

  it('rejects malformed center results at the desktop boundary', async () => {
    const service = createSalesAgentGuideService({
      fetchImpl: vi.fn(async () => jsonResponse({ ok: true, data: { summary: 'x', tasks: [{ kind: 'send' }] } })) as never,
      session: () => ({ baseUrl: 'https://center.example', accessToken: 'token' }),
      renewSession: async () => null,
    });
    await expect(service.guide({ question: '生成任务' })).resolves.toEqual({ ok: false, error: '销售任务卡结果格式无效' });
  });
});
