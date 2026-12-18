import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  aiConfigured: false,
  modelCalls: 0,
  rows: new Map<number, Record<string, unknown>>(),
  analyses: new Map<number, Record<string, unknown>>(),
  contextRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../src/main/db', () => ({
  getRawDb: () => ({
    prepare(sql: string) {
      if (sql.includes('LEFT JOIN email_accounts')) {
        return { get: (id: number) => state.rows.get(Number(id)) };
      }
      if (sql.includes('LEFT JOIN inbox_mail_analyses')) {
        if (sql.includes('analysisSummary')) return { all: () => state.contextRows };
        return {
          all: (...args: unknown[]) => {
            const limit = Number(args[args.length - 1]);
            return [...state.rows.keys()].slice(0, Number.isFinite(limit) ? limit : undefined).map(id => ({ id }));
          },
        };
      }
      if (sql.includes('INSERT INTO inbox_mail_analyses')) {
        return {
          run: (...values: unknown[]) => state.analyses.set(Number(values[0]), {
            message_id: values[0], content_hash: values[1], category: values[2], priority: values[3],
            requires_action: values[4], summary: values[5], next_action: values[6], due_hint: values[7],
            confidence: values[8], evidence_json: values[9], source: values[10],
            analyzer_version: values[11], status: values[12], error: values[13],
          }),
        };
      }
      return { run: () => undefined, all: () => [] };
    },
  }),
  getDb: () => null,
  saveDatabase: () => undefined,
}));

vi.mock('../../src/main/services/ai.service', () => ({
  isAiConfigured: () => state.aiConfigured,
  chatJson: vi.fn(async () => {
    state.modelCalls++;
    return {
      success: true,
      data: {
        category: 'other', priority: 'normal', requiresAction: false, summary: 'model result',
        nextAction: null, dueHint: null, confidence: 0.8, evidence: [],
      },
    };
  }),
}));

import { createInboxAnalysisService } from '../../src/main/services/inbox-analysis.service';

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    accountId: 1,
    accountEmail: 'sales@example.test',
    fromEmail: 'mailer-daemon@example.test',
    subject: 'Delivery failed',
    bodyPreview: 'The recipient address was rejected.',
    classification: 'bounce',
    myRole: 'to',
    receivedAt: '2026-11-10T00:00:00Z',
    ...overrides,
  };
}

describe('local inbox analysis routing', () => {
  beforeEach(() => {
    state.aiConfigured = false;
    state.modelCalls = 0;
    state.rows.clear();
    state.analyses.clear();
    state.contextRows = [];
  });

  afterEach(() => {
    delete process.env.PROSPECTOR_MAIL_AI_MODE;
  });

  it('processes high-confidence rules without a configured model', async () => {
    state.rows.set(1, row());
    const service = createInboxAnalysisService();

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(1)?.status).toBe('ready'));

    expect(state.analyses.get(1)).toMatchObject({ source: 'rule', category: 'notification', requires_action: 1 });
    expect(state.modelCalls).toBe(0);
    service.stop();
  });

  it('classifies an explicit freight RFQ before touching the AI queue', () => {
    state.rows.set(24, row({
      id: 24,
      fromEmail: 'KeremPasinligil@allcargo.global',
      subject: "Bestwill new orders---NAKLİYE ÜCRETİ--- OCAK SEVKİYATI",
      bodyPreview: 'Please advise rates. EXW 3X20DC + FOB 6X20DC. POL QINGDAO. POD AMBARLI. We need the rates within today working hours.',
      classification: 'other',
    }));
    const analyzeJson = vi.fn();
    const qynAnalyze = vi.fn();
    const service = createInboxAnalysisService({
      model: { analyzeJson },
      qynOs: { isConfigured: () => true, analyze: qynAnalyze },
    });

    expect(service.enqueueRecent()).toBe(1);
    expect(state.analyses.get(24)).toMatchObject({
      source: 'rule', category: 'quote_request', requires_action: 1, status: 'ready',
    });
    expect(analyzeJson).not.toHaveBeenCalled();
    expect(qynAnalyze).not.toHaveBeenCalled();
    service.stop();
  });

  it('passes recent contact history into the AI prompt', async () => {
    state.aiConfigured = true;
    state.rows.set(2, row({
      id: 2,
      fromEmail: 'buyer@example.test',
      subject: 'Re: shipment',
      bodyPreview: 'Please confirm the latest schedule.',
      classification: 'replied',
    }));
    state.contextRows = [{
      subject: 'Original inquiry',
      bodyPreview: 'Shanghai to Rotterdam',
      classification: 'replied',
      receivedAt: '2026-11-09T00:00:00Z',
      analysisSummary: `客户先询问上海到鹿特丹船期${'长'.repeat(300)}TAIL_SHOULD_NOT_APPEAR`,
      analysisCategory: 'schedule_request',
      analysisConfidence: 0.88,
    }];
    const analyzeJson = vi.fn(async (_system: string, user: string) => {
      expect(user).toContain('最近往来上下文');
      expect(user).toContain('客户先询问上海到鹿特丹船期');
      expect(user).not.toContain('TAIL_SHOULD_NOT_APPEAR');
      return {
        success: true as const,
        data: {
          category: 'schedule_request', priority: 'important', requiresAction: true,
          summary: '客户看起来在确认上海到鹿特丹的船期', nextAction: '核对船期后回复',
          dueHint: null, confidence: 0.82, evidence: ['Please confirm the latest schedule.'],
        },
      };
    });
    const service = createInboxAnalysisService({ model: { analyzeJson } });

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(2)?.status).toBe('ready'));

    expect(analyzeJson).toHaveBeenCalledTimes(1);
    expect(state.analyses.get(2)).toMatchObject({ source: 'ai', category: 'schedule_request' });
    service.stop();
  });

  it('uses the QYN OS email analyzer before the legacy model', async () => {
    state.aiConfigured = true;
    state.rows.set(21, row({
      id: 21,
      fromEmail: 'buyer@example.test',
      to: 'sales@example.test',
      subject: 'Re: shipment update',
      bodyPreview: 'Could you look into 2x40HQ and let me know?',
      classification: 'replied',
    }));
    const qynOs = {
      isConfigured: vi.fn(() => true),
      analyze: vi.fn(async (input: { mail: { bodyText: string } }) => {
        expect(input.mail.bodyText).toContain('2x40HQ');
        return {
          success: true as const,
          data: {
            category: 'quote_request', priority: 'important', requiresAction: true,
            summary: '客户询问上海到桑托斯 2x40HQ 报价',
            nextAction: '补齐货好日期后查询并回复运价', dueHint: '今天',
            confidence: 0.91, evidence: ['Please quote 2x40HQ'],
          },
        };
      }),
    };
    const service = createInboxAnalysisService({ qynOs });

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(21)?.status).toBe('ready'));

    expect(qynOs.analyze).toHaveBeenCalledTimes(1);
    expect(state.modelCalls).toBe(0);
    expect(state.analyses.get(21)).toMatchObject({
      source: 'qyn-os',
      category: 'quote_request',
      analyzer_version: 'qyn-os-email-v1',
    });
    service.stop();
  });

  it('labels legacy model fallback as ai when QYN OS is unavailable', async () => {
    state.aiConfigured = true;
    state.rows.set(22, row({
      id: 22,
      fromEmail: 'buyer@example.test',
      subject: 'Re: schedule',
      bodyPreview: 'Please confirm the latest schedule.',
      classification: 'replied',
    }));
    const qynOs = {
      isConfigured: vi.fn(() => true),
      analyze: vi.fn(async () => ({ success: false as const, error: 'YQN OS unavailable' })),
    };
    const service = createInboxAnalysisService({ qynOs });

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(22)?.status).toBe('ready'));

    expect(qynOs.analyze).toHaveBeenCalledTimes(1);
    expect(state.modelCalls).toBe(1);
    expect(state.analyses.get(22)).toMatchObject({ source: 'ai', analyzer_version: 'inbox-ai-v5' });
    service.stop();
  });

  it('does not retry a rejected QYN OS login for every queued mail', async () => {
    state.rows.set(31, row({
      id: 31,
      fromEmail: 'buyer@example.test',
      subject: 'Re: shipment update',
      bodyPreview: 'Could you look into this and let me know?',
      classification: 'replied',
    }));
    state.rows.set(32, row({
      id: 32,
      fromEmail: 'buyer2@example.test',
      subject: 'Re: another update',
      bodyPreview: 'Could you check this and reply?',
      classification: 'replied',
    }));
    const analyzeJson = vi.fn(async () => ({
      success: true as const,
      data: { category: 'other', priority: 'normal', requiresAction: false, summary: 'model result', nextAction: null, dueHint: null, confidence: 0.8, evidence: [] },
    }));
    const qynAnalyze = vi.fn(async () => ({
      success: false as const,
      error: 'YQN OS 登录已失效：会话已被顶号或已登出，请在设置中重新连接',
    }));
    const service = createInboxAnalysisService({
      model: { analyzeJson },
      qynOs: { isConfigured: () => true, analyze: qynAnalyze },
    });

    expect(service.retry(31)).toBe(true);
    await vi.waitFor(() => expect(state.analyses.get(31)?.status).toBe('ready'));
    expect(service.retry(32)).toBe(true);
    await vi.waitFor(() => expect(state.analyses.get(32)?.status).toBe('ready'));

    expect(qynAnalyze).toHaveBeenCalledTimes(1);
    expect(analyzeJson).toHaveBeenCalledTimes(2);
    service.stop();
  });

  it('keeps the YQN OS login reason when the fallback model is also unavailable', async () => {
    state.rows.set(33, row({
      id: 33,
      fromEmail: 'buyer@example.test',
      subject: 'Re: shipment update',
      bodyPreview: 'Could you look into this and let me know?',
      classification: 'replied',
    }));
    const service = createInboxAnalysisService({
      model: { analyzeJson: vi.fn(async () => ({ success: false as const, error: '备用模型未配置' })) },
      qynOs: {
        isConfigured: () => true,
        analyze: vi.fn(async () => ({ success: false as const, error: 'YQN OS 登录已失效：会话已被顶号或已登出' })),
      },
    });

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(33)?.status).toBe('failed'));
    expect(String(state.analyses.get(33)?.error)).toContain('YQN OS 登录已失效');
    expect(String(state.analyses.get(33)?.error)).toContain('备用模型：备用模型未配置');
    service.stop();
  });

  it('pauses the automatic queue after both AI providers are unavailable', async () => {
    for (let id = 40; id < 50; id++) {
      state.rows.set(id, row({
        id,
        fromEmail: `buyer${id}@example.test`,
        subject: `Re: shipment update ${id}`,
        bodyPreview: 'Could you look into this and let me know?',
        classification: 'replied',
      }));
    }
    const analyzeJson = vi.fn(async () => ({ success: false as const, error: '本地模型未配置' }));
    const qynAnalyze = vi.fn(async () => ({
      success: false as const,
      error: 'YQN OS 登录已失效：会话已被顶号或已登出',
    }));
    const service = createInboxAnalysisService({
      model: { analyzeJson },
      qynOs: { isConfigured: () => true, analyze: qynAnalyze },
    });

    expect(service.enqueueRecent()).toBe(10);
    await vi.waitFor(() => expect(state.analyses.get(40)?.status).toBe('failed'));
    expect(qynAnalyze).toHaveBeenCalledTimes(1);
    expect(analyzeJson).toHaveBeenCalledTimes(1);
    expect([...state.analyses.entries()].filter(([, value]) => value.status === 'failed')).toHaveLength(1);
    expect([...state.analyses.entries()].filter(([, value]) => value.status === 'pending')).toHaveLength(9);
    service.stop();
  });

  it('bounds long real-mail fields before sending to QYN OS', async () => {
    state.aiConfigured = false;
    state.rows.set(23, row({
      id: 23,
      fromEmail: 'buyer@example.test',
      subject: `Shipment details ${'long-subject '.repeat(80)}`,
      bodyPreview: `Could you review 2x40HQ?\0 ${'detail '.repeat(1200)}`,
      classification: 'replied',
    }));
    const analyze = vi.fn(async (input: { mail: { subject: string; bodyText: string } }) => {
      expect(input.mail.subject.length).toBeLessThanOrEqual(500);
      expect(input.mail.bodyText.length).toBeLessThanOrEqual(6000);
      expect(input.mail.bodyText).not.toContain('\0');
      return {
        success: true as const,
        data: {
          category: 'quote_request', priority: 'important', requiresAction: true,
          summary: '客户询价', nextAction: '查询运价', dueHint: null,
          confidence: 0.9, evidence: ['Please quote 2x40HQ'],
        },
      };
    });
    const service = createInboxAnalysisService({ qynOs: { isConfigured: () => true, analyze } });

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(23)?.status).toBe('ready'));
    expect(analyze).toHaveBeenCalledTimes(1);
    service.stop();
  });

  it('uses the internal-domain rate update rule without calling AI', async () => {
    state.rows.set(3, row({
      id: 3,
      accountEmail: 'sales@yqn.com',
      fromEmail: 'katey_huang@yqn.com',
      subject: '阳明海运更新WCSA的FAK运价，有效期11月13日至17日',
      bodyPreview: '新增Caldera为POD。',
      classification: 'replied',
    }));
    const service = createInboxAnalysisService();

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(3)?.status).toBe('ready'));

    expect(state.analyses.get(3)).toMatchObject({ source: 'rule', category: 'rate_update', requires_action: 0 });
    expect(state.modelCalls).toBe(0);
    service.stop();
  });

  it('routes cc-only copies without calling AI or requesting action', async () => {
    state.aiConfigured = true;
    state.rows.set(4, row({
      id: 4,
      fromEmail: 'buyer@example.test',
      subject: 'Please quote Shanghai to Rotterdam',
      bodyPreview: '2x40HQ urgently.',
      classification: 'other',
      myRole: 'cc',
    }));
    const service = createInboxAnalysisService();

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(4)?.status).toBe('ready'));

    expect(state.analyses.get(4)).toMatchObject({ source: 'rule', category: 'other', requires_action: 0 });
    expect(state.modelCalls).toBe(0);
    service.stop();
  });

  it('leaves AI-only mail unqueued when the development AI mode is off', () => {
    process.env.PROSPECTOR_MAIL_AI_MODE = 'off';
    state.aiConfigured = true;
    state.rows.set(5, row({
      id: 5,
      fromEmail: 'buyer@example.test',
      subject: 'Re: shipment update',
      bodyPreview: 'Could you look into 2x40HQ and let me know?',
      classification: 'replied',
    }));
    const service = createInboxAnalysisService();

    expect(service.enqueueRecent()).toBe(0);
    expect(service.status().enabled).toBe(false);
    service.stop();
  });

  it('caps automatic analysis at the newest 50 messages', async () => {
    state.aiConfigured = true;
    for (let id = 1; id <= 60; id++) {
      state.rows.set(id, row({
        id,
        fromEmail: `buyer${id}@example.test`,
        subject: `Hello ${id}`,
        bodyPreview: 'Just checking in.',
        classification: 'replied',
      }));
    }
    const analyzeJson = vi.fn(async () => ({
      success: true as const,
      data: { category: 'other', priority: 'normal', requiresAction: false, summary: 'model result', nextAction: null, dueHint: null, confidence: 0.8, evidence: [] },
    }));
    const service = createInboxAnalysisService({ model: { analyzeJson } });

    expect(service.enqueueRecent(200)).toBe(50);
    await vi.waitFor(() => expect(analyzeJson).toHaveBeenCalledTimes(50), { timeout: 5000 });
    expect(state.analyses.size).toBe(50);
    service.stop();
  });

  it('uses deterministic mock analysis without a configured model', async () => {
    process.env.PROSPECTOR_MAIL_AI_MODE = 'mock';
    state.aiConfigured = false;
    state.rows.set(6, row({
      id: 6,
      fromEmail: 'buyer@example.test',
      subject: '[MOCK:quote_request] Shipment update',
      bodyPreview: 'Could you look into 2x40HQ and let me know?',
      classification: 'replied',
    }));
    const service = createInboxAnalysisService();

    expect(service.enqueueRecent()).toBe(1);
    await vi.waitFor(() => expect(state.analyses.get(6)?.status).toBe('ready'));

    expect(state.analyses.get(6)).toMatchObject({ source: 'mock', category: 'quote_request', requires_action: 1 });
    expect(state.analyses.get(6)?.analyzer_version).toBe('inbox-ai-v5-mock');
    expect(state.modelCalls).toBe(0);
    service.stop();
  });
});
