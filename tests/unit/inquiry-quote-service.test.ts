import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxQuoteCard } from '../../src/shared/inbox';

const h = vi.hoisted(() => ({
  stored: null as InboxQuoteCard | null,
  lookupReplyRates: vi.fn(),
  request: vi.fn(),
  requestLive: vi.fn(),
  searchQuotes: vi.fn(),
  contacts: [] as Array<Record<string, unknown>>,
  saveFollowup: vi.fn(),
  completeFollowup: vi.fn(),
  analysisRequiresAction: true,
  bodyText: 'POL: Shanghai, China\nPOD: İzmit, Türkiye',
  myRole: 'to',
  clientAvailable: true,
  backfillIds: [] as number[],
  fromEmail: 'ali@projectcargo.com.tr',
  accountEmail: 'sales@example.com',
  analysisStatus: 'ready',
  aiConfigured: false,
  chatJson: vi.fn(),
}));

vi.mock('../../src/main/db', () => ({
  getRawDb: () => ({
    prepare: (sql: string) => ({
      get: () => sql.includes('FROM inbox_messages i')
        ? { id: 7, accountId: 1, fromEmail: h.fromEmail, subject: 'Shanghai to Izmit', bodyPreview: h.bodyText, messageId: 'mail-7', matchedContactId: null, myRole: h.myRole, accountEmail: h.accountEmail }
        : sql.includes('FROM inbox_messages WHERE')
          ? { fromEmail: h.fromEmail, subject: 'Shanghai to Izmit', bodyPreview: h.bodyText }
          : undefined,
      all: () => sql.includes('LEFT JOIN inbox_quote_cards') ? h.backfillIds.map(id => ({ id })) : [],
    }),
  }),
}));

vi.mock('../../src/main/logger', () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../src/main/services/inbox-analysis.service', () => ({
  listInboxAnalysisViews: () => new Map([[7, { status: h.analysisStatus, requiresAction: h.analysisRequiresAction, category: 'price_inquiry', summary: '询价', evidence: ['POL: Shanghai, China', 'POD: İzmit, Türkiye'] }]]),
}));
vi.mock('../../src/main/services/inbox.service', () => ({
  getBody: async () => ({ success: true, data: h.bodyText }),
  getInboxTaskRef: () => ({ success: false, error: '这封邮件还没有匹配到中心联系人' }),
}));
vi.mock('../../src/main/services/agent/reply-rates', () => ({ lookupReplyRates: h.lookupReplyRates }));
vi.mock('../../src/main/adapters/navigator-partner.adapter', () => ({ searchNavigatorPartnerQuotes: h.searchQuotes }));
vi.mock('../../src/main/services/ai.service', () => ({ chatJson: h.chatJson, generateEmailReply: vi.fn(), isAiConfigured: () => h.aiConfigured }));
vi.mock('../../src/main/core/inquiry-quote-storage', () => ({
  inboxQuoteCard: () => h.stored,
  saveInboxQuoteCard: (card: InboxQuoteCard) => { h.stored = card; },
  saveInboxQuoteFollowup: h.saveFollowup,
  completeInboxQuoteFollowup: h.completeFollowup,
}));
vi.mock('../../src/main/services/sales-workflow-client.service', () => ({
  salesWorkflowClient: () => h.clientAvailable ? ({
    contacts: async () => ({ ok: true, data: { items: h.contacts, total: h.contacts.length } }),
    requestLive: h.requestLive,
    request: h.request,
  }) : null,
}));

const { createInquiryQuoteService } = await import('../../src/main/services/inquiry-quote.service');

describe('inquiry quote service', () => {
  beforeEach(() => {
    h.stored = null;
    h.lookupReplyRates.mockReset().mockResolvedValue({
      dtos: [{ carrier: 'MSC', container: '40HQ', pol: 'Shanghai', podRaw: 'IZMIT', oceanUsd: 1900, validFrom: '2026-12-14', validTo: '2026-12-20', etd: '2026-12-22' }],
    });
    h.request.mockReset();
    h.requestLive.mockReset().mockResolvedValue({ ok: true, data: { items: [], total: 0 } });
    h.searchQuotes.mockReset().mockRejectedValue(new Error('complete search unavailable'));
    h.contacts = [];
    h.analysisRequiresAction = true;
    h.bodyText = 'POL: Shanghai, China\nPOD: İzmit, Türkiye';
    h.myRole = 'to';
    h.clientAvailable = true;
    h.backfillIds = [];
    h.fromEmail = 'ali@projectcargo.com.tr';
    h.accountEmail = 'sales@example.com';
    h.analysisStatus = 'ready';
    h.aiConfigured = false;
    h.chatJson.mockReset();
    h.saveFollowup.mockReset().mockImplementation((input: Record<string, unknown>) => ({ followupId: 'followup-1', status: 'open', createdAt: '2026-12-15T00:00:00Z', completedAt: null, ...input }));
    h.completeFollowup.mockReset().mockReturnValue(true);
  });

  it('keeps candidates when the sender is not matched to a center contact', async () => {
    const service = createInquiryQuoteService();
    const card = await service.analyze(7);

    expect(card).toMatchObject({ state: 'ready', error: null, caseId: '', quoteCaseId: '' });
    expect(card?.candidates).toHaveLength(1);
    expect(card?.candidates[0]).toMatchObject({ carrier: 'MSC', pod: 'IZMIT', price: 1900 });
    expect(h.lookupReplyRates).toHaveBeenCalledWith(expect.objectContaining({ pod: 'İzmit, Türkiye', pol: 'Shanghai, China' }), 12);
    expect(h.request).not.toHaveBeenCalled();
  });

  it('queries rates for a direct inquiry even when the model does not mark it actionable', async () => {
    h.analysisRequiresAction = false;

    const card = await createInquiryQuoteService().analyze(7);

    expect(card).toMatchObject({ state: 'ready' });
    expect(card?.candidates).toHaveLength(1);
    expect(h.lookupReplyRates).toHaveBeenCalledOnce();
  });

  it('does not create a quote card for a copy-only email', async () => {
    h.myRole = 'cc';

    const card = await createInquiryQuoteService().analyze(7);

    expect(card).toBeNull();
    expect(h.lookupReplyRates).not.toHaveBeenCalled();
    expect(h.stored).toBeNull();
  });

  it('still creates a local quote card when the center client is temporarily unavailable', async () => {
    h.clientAvailable = false;

    const card = await createInquiryQuoteService().analyze(7);

    expect(card).not.toBeNull();
    expect(h.stored).toMatchObject({ messageId: 7, caseId: '', quoteCaseId: '' });
  });

  it('allows an internal colleague to forward a customer inquiry', async () => {
    h.fromEmail = 'colleague@yqn.com';
    h.accountEmail = 'daisy@yqn.com';

    const card = await createInquiryQuoteService().analyze(7);

    expect(card).not.toBeNull();
    expect(h.stored?.messageId).toBe(7);
  });

  it('backfills analyzed inquiries that have no quote card', async () => {
    h.backfillIds = [7];
    const service = createInquiryQuoteService();

    expect(service.backfillRecent()).toBe(1);
    await vi.waitFor(() => expect(h.stored?.messageId).toBe(7));
  });

  it('repairs an old card whose destination was parsed from an email header', async () => {
    h.analysisStatus = 'failed';
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'rate_missing',
      fields: {
        pol: { value: 'Shanghai', source: 'email', evidence: [], confidence: 0.8, resolver: null },
        pod: { value: 'buyer@example.com', source: 'email', evidence: [], confidence: 0.8, resolver: null },
        containerTypes: { value: ['40HQ'], source: 'email', evidence: [], confidence: 0.9, resolver: null },
      },
      missingFields: [], selectedCandidate: null, candidates: [], summary: '询价', error: null,
      updatedAt: '2026-12-15T00:00:00Z', followUp: null,
    };

    const card = await createInquiryQuoteService().analyze(7);

    expect(card?.fields.pod).toMatchObject({ value: 'İzmit, Türkiye' });
    expect(card?.fields.pod.value).not.toContain('@');
  });

  it('maps the four-source Partner result and preserves source status', async () => {
    h.bodyText = 'POL: Shanghai, China\nPOD: İzmit, Türkiye\nContainer: 40HQ\nVolume: 62 CBM\nGross weight: 3.7 TON';
    h.searchQuotes.mockResolvedValue({
      ok: true,
      data: {
        sources: {
          rates: { status: 'ok', count: 1 },
          space: { status: 'ok', count: 0 },
          company: { status: 'ok', count: 1 },
          realtime: { status: 'skipped', message: '未指定船司' },
          spot: { status: 'ok', count: 1 },
        },
        candidates: [
          { id: 'rate-1', source: 'rates', carrier: 'MSC', pol: 'Shanghai', pod: 'Izmit', ctype: '40HQ', price: 1900, currency: 'USD', source_group: '青岛拉美运价群', sender: '韩琦', message_text: '原始运价', image_url: '@source.png' },
          { id: 'company-1', source: 'company', carrier: 'ONE', pol: 'Shanghai', pod: 'Izmit', ctype: '40HQ', price: 1850, currency: 'USD' },
          { id: 'spot-1', source: 'spot', carrier: 'YML', pol: 'Shanghai', pod: 'Izmit', ctype: '40HQ', price: 1800, currency: 'USD', source_group: 'YQN OS 现舱' },
        ],
      },
    });

    const card = await createInquiryQuoteService().analyze(7);

    expect(h.searchQuotes).toHaveBeenCalledWith(expect.objectContaining({ pol: 'Shanghai, China', pod: 'İzmit, Türkiye', ctypes: ['40HQ'], weight: 4000, carriers: ['MSK', 'COSCO', 'OOCL', 'CMA', 'CNC'] }), expect.any(String));
    expect(h.lookupReplyRates).toHaveBeenCalledWith(expect.objectContaining({ pol: 'Shanghai, China', pod: 'İzmit, Türkiye', container: '40HQ' }), 12);
    expect(card?.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceKind: 'rates', carrier: 'MSC', price: 1900 }),
      expect.objectContaining({ sourceKind: 'company', price: 1850 }),
      expect.objectContaining({ sourceKind: 'spot', sourceGroup: 'YQN OS 现舱' }),
    ]));
    expect(card?.sourceStatus).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'rates', status: 'ok', count: 1 }),
      expect.objectContaining({ key: 'company', status: 'ok', count: 1 }),
      expect.objectContaining({ key: 'realtime', status: 'skipped', message: '未指定船司' }),
      expect.objectContaining({ key: 'spot', status: 'ok', count: 1 }),
    ]));
  });

  it('repairs a parser-era fields_pending card from structured spaced labels', async () => {
    h.bodyText = [
      'Could you pls advise FOB rates as per below shipment details ?',
      'Pol             : SHANGHAI',
      'Pod             :CONSTANTA',
      'Commodity       :CANNED TUNA',
      "Cntr type       :1*20'DC",
      'Weight          :19800 KGS',
      'Readiness date  : January 7, 2027',
    ].join('\n');
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'fields_pending',
      fields: {}, missingFields: ['pol', 'pod', 'containerTypes'], selectedCandidate: null, candidates: [], summary: '询价', error: null, updatedAt: '2026-12-15T00:00:00Z',
    };

    const card = await createInquiryQuoteService().analyze(7);

    expect(card).toMatchObject({ state: 'ready' });
    expect(card?.fields).toMatchObject({
      pol: { value: 'SHANGHAI' },
      pod: { value: 'CONSTANTA' },
      containerTypes: { value: ['20GP'] },
      commodity: { value: 'CANNED TUNA' },
      weight: { value: '19800 KGS' },
    });
    expect(h.lookupReplyRates).toHaveBeenCalledWith(expect.objectContaining({ pol: 'SHANGHAI', pod: 'CONSTANTA', container: '20GP' }), 12);
  });

  it('allows selecting a local candidate before the contact is linked', async () => {
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'unmatched',
      fields: {}, missingFields: [], selectedCandidate: null, summary: '询价', error: '未找到对应中心联系人', updatedAt: '2026-12-14T00:00:00Z',
      candidates: [{ id: 'rate-1', carrier: 'MSC', pol: 'Shanghai', pod: 'IZMIT', containerType: '40HQ', price: 1900, currency: 'USD', etd: null, validFrom: null, validTo: null, sourceUpdatedAt: null, evidence: [] }],
    };
    const service = createInquiryQuoteService();
    const result = await service.select(7, 'rate-1');

    expect(result.success).toBe(true);
    expect(h.stored?.selectedCandidate?.id).toBe('rate-1');
    expect(h.stored?.state).toBe('ready');
    expect(h.stored?.error).toBeNull();
    expect(h.request).not.toHaveBeenCalled();
  });

  it('creates a rate-missing task instead of pretending an empty rate is ready', async () => {
    h.contacts = [{ contactId: 9, customerId: 'customer-1', customerVersion: 4, email: 'ali@projectcargo.com.tr' }];
    h.lookupReplyRates.mockResolvedValueOnce({ dtos: [] });
    h.request.mockImplementation(async (_method: string, path: string, body: Record<string, unknown>) => {
      if (path === '/api/crm/sales-cases/ensure') return { ok: true, data: { caseId: 'case-1' } };
      if (path.endsWith('/transition')) return { ok: true, data: {} };
      if (path === '/api/crm/tasks') {
        expect(body).toMatchObject({ customerId: 'customer-1', sourceKind: 'mail_analysis', sourceMessageKey: 'mail-7' });
        return { ok: true, data: { taskId: 'task-rate-1' } };
      }
      if (path === '/api/crm/quote-cases/upsert') return { ok: true, data: { quoteCase: { quoteCaseId: 'quote-case-1' }, draft: { quoteId: 'quote-1' } } };
      return { ok: false, error: { message: `unexpected ${path}` } };
    });

    const card = await createInquiryQuoteService().analyze(7);
    expect(card).toMatchObject({ state: 'rate_missing', candidates: [] });
    expect(card?.error).toContain('本地补运价跟进');
    expect(h.saveFollowup).toHaveBeenCalledWith(expect.objectContaining({ messageId: 7, operationKey: expect.stringMatching(/^quote-rate-missing-/) }));
    expect(h.request).toHaveBeenCalledWith('POST', '/api/crm/tasks', expect.objectContaining({ idempotencyKey: expect.stringMatching(/^quote-rate-missing-/) }), true);
  });

  it('drafts a clarification that asks only for missing route fields', async () => {
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'fields_pending',
      fields: { pod: { value: 'Santos', source: 'email', evidence: [], confidence: 0.9, resolver: null } },
      missingFields: ['pol'], selectedCandidate: null, candidates: [], summary: '询价', error: null, updatedAt: '2026-12-15T00:00:00Z',
    };
    const result = await createInquiryQuoteService().draft(7);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.kind).toBe('clarification');
      expect(result.data.body).toContain('Port of loading');
      expect(result.data.body).not.toContain('Port of discharge');
    }
  });

  it('completes the local rate followup after a successful requery', async () => {
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'rate_missing',
      fields: {
        pol: { value: 'Shanghai, China', source: 'email', evidence: [], confidence: 0.9, resolver: null },
        pod: { value: 'İzmit, Türkiye', source: 'email', evidence: [], confidence: 0.9, resolver: null },
      },
      missingFields: [], selectedCandidate: null, candidates: [], summary: '询价', error: '等待补运价', updatedAt: '2026-12-15T00:00:00Z',
      followUp: { followupId: 'followup-7', messageId: 7, title: '补运价', dueAt: '2026-12-16T00:00:00Z', status: 'open', createdAt: '2026-12-15T00:00:00Z', completedAt: null },
    };
    const result = await createInquiryQuoteService().requery(7, {});
    expect(result.success).toBe(true);
    expect(h.completeFollowup).toHaveBeenCalledWith('followup-7');
    expect(h.stored?.state).toBe('ready');
    expect(h.stored?.followUp).toBeNull();
  });

  it('creates a local rate followup when a corrected requery still has no price', async () => {
    h.lookupReplyRates.mockResolvedValue({ dtos: [] });
    h.searchQuotes.mockResolvedValue({ ok: true, data: { sources: {}, candidates: [] } });
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'fields_pending',
      fields: {}, missingFields: ['pol', 'pod'], selectedCandidate: null, candidates: [], summary: '询价', error: null,
      updatedAt: '2026-12-16T00:00:00Z', followUp: null,
    };

    const result = await createInquiryQuoteService().requery(7, {
      pol: 'Shanghai', pod: 'Izmit', containerTypes: ['40HQ'],
    });

    expect(result.success).toBe(true);
    expect(h.saveFollowup).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 7,
      title: '补运价：Shanghai → Izmit / 40HQ',
      operationKey: expect.stringMatching(/^quote-rate-missing-/),
    }));
    expect(h.stored).toMatchObject({ state: 'rate_missing', error: expect.stringContaining('本地补运价跟进') });
    expect(h.stored?.followUp).toMatchObject({ followupId: 'followup-1', messageId: 7, status: 'open' });
  });

  it('repairs an existing rate-missing card that has no followup', async () => {
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'rate_missing',
      fields: {
        pol: { value: 'Shanghai', source: 'email', evidence: [], confidence: 1, resolver: null },
        pod: { value: 'Izmit', source: 'email', evidence: [], confidence: 1, resolver: null },
        containerTypes: { value: ['40HQ'], source: 'email', evidence: [], confidence: 1, resolver: null },
      },
      missingFields: [], selectedCandidate: null, candidates: [], summary: '询价', error: null,
      updatedAt: '2026-12-15T00:00:00Z', followUp: null,
    };

    const card = await createInquiryQuoteService().analyze(7);

    expect(h.lookupReplyRates).not.toHaveBeenCalled();
    expect(h.saveFollowup).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 7,
      title: '补运价：Shanghai → Izmit / 40HQ',
      operationKey: expect.stringMatching(/^quote-rate-missing-/),
    }));
    expect(card).toMatchObject({ state: 'rate_missing', error: expect.stringContaining('本地补运价跟进') });
    expect(card?.followUp).toMatchObject({ followupId: 'followup-1', status: 'open' });
  });

  it('refills empty stored fields from the email before requery', async () => {
    h.bodyText = 'POL: Shanghai, China\nPOD: İzmit, Türkiye\nContainer: 40HQ\nVolume: 62 CBM\nGross weight: 3.7 TON';
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'ready',
      fields: {
        pol: { value: 'Shanghai, China', source: 'user', evidence: [], confidence: 1, resolver: null },
        pod: { value: 'İzmit, Türkiye', source: 'user', evidence: [], confidence: 1, resolver: null },
        containerTypes: { value: ['40HQ'], source: 'user', evidence: [], confidence: 1, resolver: null },
        weight: { value: '', source: 'user', evidence: [], confidence: 1, resolver: null },
        carrierPreference: { value: '', source: 'user', evidence: [], confidence: 1, resolver: null },
      },
      missingFields: [], selectedCandidate: null, candidates: [], sourceStatus: [], summary: '询价', error: null, updatedAt: '2026-12-16T00:00:00Z',
    };
    h.searchQuotes.mockResolvedValue({ ok: true, data: { sources: {}, candidates: [] } });

    const result = await createInquiryQuoteService().requery(7, {});

    expect(result.success).toBe(true);
    expect(h.searchQuotes).toHaveBeenCalledWith(expect.objectContaining({ weight: 4000, carriers: ['MSK', 'COSCO', 'OOCL', 'CMA', 'CNC'] }), expect.any(String));
  });

  it('runs agent parsing before the standard query and normalizes carrier input', async () => {
    h.aiConfigured = true;
    h.chatJson.mockResolvedValue({ success: true, data: {
      pol: 'Shanghai', pod: 'Izmit', containerTypes: ['40HQ'], commodity: 'Battery',
      quantity: null, weight: '1000 KGS', incoterm: null, carrierPreference: 'MSK',
      carrierExclusion: null, targetPrice: null, validity: null, specialRequirements: null,
    } });
    h.stored = {
      messageId: 7, messageKey: 'mail-7', caseId: '', quoteCaseId: '', quoteId: '', state: 'ready',
      fields: {
        pol: { value: 'Shanghai', source: 'user', evidence: [], confidence: 1, resolver: null },
        pod: { value: 'Izmit', source: 'user', evidence: [], confidence: 1, resolver: null },
        containerTypes: { value: ['40HQ'], source: 'user', evidence: [], confidence: 1, resolver: null },
        carrierPreference: { value: '马士基 / 达飞', source: 'user', evidence: [], confidence: 1, resolver: null },
      },
      missingFields: [], selectedCandidate: null, candidates: [], sourceStatus: [], summary: '询价', error: null,
      updatedAt: '2026-12-16T00:00:00Z', followUp: null,
    };
    h.searchQuotes.mockResolvedValue({ ok: true, data: { sources: {}, candidates: [] } });

    const result = await createInquiryQuoteService().requery(7, { carrierPreference: '马士基 / 达飞' });

    expect(result.success).toBe(true);
    expect(h.chatJson).toHaveBeenCalledTimes(1);
    expect(h.searchQuotes).toHaveBeenCalledWith(expect.objectContaining({ carriers: ['MSK', 'CMA'] }), expect.any(String));
    expect(h.stored?.fields.carrierPreference?.value).toEqual(['MSK', 'CMA']);
  });

  it('keeps unpriced spot capacity in source status but not as quote candidates', async () => {
    h.lookupReplyRates.mockResolvedValue({ dtos: [] });
    h.searchQuotes.mockResolvedValue({
      ok: true,
      data: {
        sources: { spot: { status: 'ok', count: 2 } },
        candidates: [
          { id: 'spot-1', source: 'spot', carrier: 'CMA', pol: 'Qingdao', pod: 'Santos', ctype: '40HQ/HC', price: null, source_group: 'YQN OS 现舱' },
          { id: 'spot-2', source: 'spot', carrier: 'CMA', pol: 'Qingdao', pod: 'Santos', ctype: '40HQ/HC', price: null, source_group: 'YQN OS 现舱' },
        ],
      },
    });

    const card = await createInquiryQuoteService().analyze(7);

    expect(card?.state).toBe('rate_missing');
    expect(card?.candidates).toEqual([]);
    expect(card?.sourceStatus).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'spot', status: 'ok', count: 2 }),
    ]));
  });
});
