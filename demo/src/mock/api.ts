import {
  demoIdentity, demoBootstrap, demoContacts, demoContactPage, demoContactDetail, demoContactGroups,
  demoCompanies, demoInboxItems, demoInboxLabels, demoInboxSummary, demoAssistantReminders, demoTasks,
  demoNotifications, demoRates, demoNavigatorOptions, demoCampaigns, demoCampaignDetail, demoTemplates,
  demoTeamContext, demoTeamDetail, demoTeamDirectory, demoLeadPlan, demoPoolRows, demoPoolStats,
  demoCandidates, demoTradeHits, demoTradeCompanyInfo, demoTradeRecords, demoAssignments, demoAssignmentGroups,
  demoAccountProfile, demoSettings, demoSearchData, type DemoInboxItem,
} from './data';

type Listener = (...args: unknown[]) => void;
const listeners = new Map<string, Set<Listener>>();
const emit = (channel: string, payload?: unknown) => {
  for (const listener of listeners.get(channel) ?? []) listener(payload);
};

const ok = <T>(data: T) => ({ ok: true, data });
const fail = (message: string, code = 'INVALID_INPUT') => ({ ok: false, error: { code, message } });
const success = <T>(data: T) => ({ success: true, data });
const failure = (message: string) => ({ success: false, error: message });

let contacts = [...demoContacts];
let tasks = [...demoTasks];
let inboxItems: DemoInboxItem[] = demoInboxItems.map(item => ({ ...item }));
let notifications = demoNotifications.map(item => ({ ...item }));
let campaigns = demoCampaigns.map(item => ({ ...item }));
let candidates = [...demoCandidates];
let assignments = [...demoAssignments];
let assistantReminders = [...demoAssistantReminders];
let account = { id: 1, email: demoIdentity.email, provider: 'aliyun', smtpHost: 'smtp.qiye.aliyun.com', smtpPort: 465, imapHost: 'imap.qiye.aliyun.com', imapPort: 993, displayName: demoIdentity.displayName, signature: '林晓\n上海远和国际货运代理有限公司', consecutiveFails: 0, isActive: 1, circuitOpenAt: null, circuitResetAt: null, circuitReason: null, lastFetchError: null, lastFetchAt: new Date().toISOString(), fetchFailCount: 0 };

const session = () => ok({ identity: demoIdentity, remembered: true, baseUrl: 'demo://local', localAvailable: true, connection: 'online' as const });
const includes = (value: unknown, keyword: string) => String(value ?? '').toLowerCase().includes(keyword.toLowerCase());
const pageSlice = <T>(items: T[], input: { limit?: number; offset?: number } | undefined) => {
  const limit = Number(input?.limit ?? 50);
  const offset = Number(input?.offset ?? 0);
  return items.slice(offset, offset + limit);
};

function filterContacts(input: any = {}) {
  let rows = contacts;
  const search = String(input.search ?? '').trim().toLowerCase();
  if (search) rows = rows.filter(row => [row.companyName, row.firstName, row.lastName, row.email, row.country, row.clientType, row.tags.join(' ')].some(value => includes(value, search)));
  if (input.scope === 'personal') rows = rows.filter(row => row.origin === 'personal');
  if (input.scope === 'assigned') rows = rows.filter(row => row.origin === 'operations');
  if (input.assignment === 'accepted') rows = rows.filter(row => row.assignmentStatus === 'accepted');
  if (input.crmStage) rows = rows.filter(row => row.relationshipStage === input.crmStage);
  if (input.touchStatus) rows = rows.filter(row => row.touchStatus === input.touchStatus);
  if (input.clientType) rows = rows.filter(row => row.clientType === input.clientType);
  if (input.country) rows = rows.filter(row => row.country === input.country);
  if (input.groupDimension && input.groupKey) rows = rows.filter(row => {
    if (input.groupDimension === 'country') return row.country === input.groupKey;
    if (input.groupDimension === 'company') return String(row.companyId) === String(input.groupKey);
    if (input.groupDimension === 'clientType') return row.clientType === input.groupKey;
    return true;
  });
  return rows;
}

function inboxResponse(input: any = {}) {
  let rows = inboxItems.filter(item => !input.classification || item.classification === input.classification);
  if (input.search) rows = rows.filter(item => [item.subject, item.fromName, item.fromEmail, item.bodyPreview].some(value => includes(value, input.search)));
  if (input.startAt) rows = rows.filter(item => item.receivedAt >= input.startAt);
  if (input.endAt) rows = rows.filter(item => item.receivedAt <= input.endAt);
  const ordered = rows.slice().sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
  return { success: true, data: { items: pageSlice(ordered, input), total: ordered.length, nextCursor: null } };
}

async function handle(channel: string, args: any[]): Promise<unknown> {
  const input = args[0];
  switch (channel) {
    case 'online:restore':
    case 'online:status': return session();
    case 'online:account-list': return ok({ accounts: [{ accountId: 'demo-account', email: demoIdentity.email, displayName: demoIdentity.displayName, lastLoginAt: Date.now(), autoLogin: true }], selectedAccountId: 'demo-account' });
    case 'online:bootstrap': return ok(demoBootstrap);
    case 'online:feed': return ok({ items: notifications, nextCursor: 'demo-cursor-end', hasMore: false });
    case 'online:read': { const item = notifications.find(value => value.id === input); if (item) item.read = true; return ok(undefined); }
    case 'online:read-all': { notifications = notifications.map(item => ({ ...item, read: true })); return ok({ marked: notifications.length }); }
    case 'online:account-profile': return ok(demoAccountProfile);
    case 'online:task-list': {
      let rows = tasks;
      if (input?.customerId) rows = rows.filter(item => item.customerId === input.customerId);
      if (input?.status) rows = rows.filter(item => item.status === input.status);
      return ok({ items: pageSlice(rows, input), total: rows.length });
    }
    case 'online:task-create': {
      const next = { taskId: `task-${tasks.length + 1}`, customerId: input.customerId, title: input.title, dueAt: input.dueAt, status: 'open' as const, version: 1, responsibleUserId: demoIdentity.userId, responsibleName: demoIdentity.displayName, createdBy: demoIdentity.userId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: null, completedBy: null, feedback: null, canManage: true, sourceKind: 'mail_manual' as const, sourceContactId: null };
      tasks = [next, ...tasks]; return ok(next);
    }
    case 'online:task-complete': { const item = tasks.find(value => value.taskId === input.taskId); if (item) { item.status = 'completed'; item.completedAt = new Date().toISOString(); item.updatedAt = item.completedAt; } return ok(item); }
    case 'assistant:snapshot': return success({ reminders: assistantReminders, settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true } }, lastCheckedAt: new Date().toISOString(), lastError: null, aiConfigured: true, due: false });
    case 'assistant:queue': return success(assistantReminders);
    case 'assistant:run': return success({ reminders: assistantReminders, settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true } }, lastCheckedAt: new Date().toISOString(), lastError: null, aiConfigured: true, due: false, ran: true });
    case 'assistant:dismiss': { assistantReminders = assistantReminders.filter(item => item.reminderId !== input); return success({ reminders: assistantReminders, settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true } }, lastCheckedAt: new Date().toISOString(), lastError: null, aiConfigured: true, due: false }); }
    case 'assistant:delete': { assistantReminders = assistantReminders.filter(item => item.facts?.messageId !== input?.messageId); return success(assistantReminders); }
    case 'assistant:settingsUpdate': return success({ reminders: assistantReminders, settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, ...input }, lastCheckedAt: new Date().toISOString(), lastError: null, aiConfigured: true, due: false });
    case 'accounts:list': return success([account]);
    case 'system:getConfig': return success(demoSettings);
    case 'system:updateConfig': return success(undefined);
    case 'system:appVersion': return success('0.74.0-demo');
    case 'system:dataRoot': return success('演示环境 · 本地示例数据');
    case 'system:setAutoLaunch': return success(undefined);
    case 'system:openPath': return success(undefined);
    case 'contacts:count': return success(contacts.length);
    case 'update:status': return success({ phase: 'idle', version: null });
    case 'agent:listConversations': return success([]);
    case 'agent:status': return success({ running: false, configured: true });
    case 'agent:toolCalls': return success([]);
    case 'ai:status': return success(true);
    case 'inbox:list': return inboxResponse(input);
    case 'inbox:summary': return success(demoInboxSummary);
    case 'inbox:syncState': return { accounts: [{ accountId: 1, email: demoIdentity.email, hasImap: true, phase: 'ready', lastSyncedAt: new Date().toISOString(), unread: demoInboxSummary.unread, total: 86 }], initializing: false, failed: false };
    case 'inbox:labels': return success(demoInboxLabels);
    case 'inbox:getBody': {
      const item = inboxItems.find(value => value.id === Number(input));
      const name = item?.fromName ?? '客户';
      const body = `<div style="font-family:Segoe UI,Microsoft YaHei,sans-serif;font-size:13px;line-height:1.75;color:#333"><p>Hi Lin,</p><p>${item?.bodyPreview ?? ''}</p><p>Please confirm and share the latest schedule when you have a moment.</p><p>Best regards,<br/>${name}</p></div>`;
      return success(body);
    }
    case 'inbox:markRead': { const item = inboxItems.find(value => value.id === Number(input)); if (item) item.isRead = 1; return success(undefined); }
    case 'inbox:delete': { inboxItems = inboxItems.filter(value => value.id !== Number(input)); return success(undefined); }
    case 'inbox:classify': return success(undefined);
    case 'inbox:todoState': { const item = inboxItems.find(value => value.id === input?.messageId); if (item) item._todoState = input.state; return success({ messageId: input?.messageId, state: input?.state, changed: true }); }
    case 'inbox:todoStateBatch': return success({ messageIds: input?.messageIds ?? [], updated: input?.messageIds?.length ?? 0, state: input?.state });
    case 'inbox:taskRef': return success(null);
    case 'inbox:analysisRun': { const item = inboxItems.find(value => value.id === Number(input)); return success(item?._analysis ?? null); }
    case 'inbox:quoteSelect': return success(undefined);
    case 'inbox:folderSuggest': return success({ created: 0 });
    case 'inbox:bounceMatchStats': return success({ count: 0, emails: [] });
    case 'inbox:bounceMatches': return success([]);
    case 'inbox:deleteBounce': return success(undefined);
    case 'inbox:fetch': return success(undefined);
    case 'inbox:todayBrief': return success(null);
    case 'online:contact-list': {
      const rows = filterContacts(input);
      return ok({ items: pageSlice(rows, input), total: rows.length });
    }
    case 'online:contact-groups': {
      const dimension = input?.dimension ?? 'batch';
      const rows = demoContactGroups[dimension] ?? [];
      return ok({ items: pageSlice(rows, input), total: rows.length });
    }
    case 'online:contact-detail': {
      const detail = demoContactDetail(input ?? {});
      return detail ? ok(detail) : fail('联系人不存在', 'NOT_FOUND');
    }
    case 'online:contact-update':
    case 'online:contact-followup':
    case 'online:company-update': return ok(demoContactDetail(input ?? {}));
    case 'online:contact-delete': return ok({ deleted: 1 });
    case 'online:contact-monitor-detail': { const detail = demoContactDetail(input ?? {}); return detail ? ok({ ...detail, auditId: 'audit-demo', accessedAt: new Date().toISOString(), relationship: 'direct_leader', contact: detail.contact }) : fail('联系人不存在', 'NOT_FOUND'); }
    case 'online:contact-mail-analysis': return fail('演示环境未启用邮件分析记录', 'NOT_FOUND');
    case 'online:contact-mail-analysis-queue': return ok({ enabled: true, pending: 0, running: 0, retrying: 0, completed: 24, failed: 0, lastError: null });
    case 'online:company-list': {
      const search = String(input?.search ?? '').toLowerCase();
      const rows = search ? demoCompanies.filter(row => includes(row.name, search) || includes(row.country, search)) : demoCompanies;
      return ok({ items: pageSlice(rows, input), total: rows.length });
    }
    case 'online:company-detail': {
      const company = demoCompanies.find(row => row.companyId === Number(input?.companyId)) ?? demoCompanies[0]!;
      return ok({ company, contacts: contacts.filter(row => row.companyId === company.companyId) });
    }
    case 'online:company-create': return ok({ company: demoCompanies[0], contacts: [] });
    case 'online:company-delete': return ok({ companyId: input?.companyId });
    case 'online:assignment-list': { const rows = input?.status && input.status !== 'all' ? assignments.filter(row => row.status === input.status) : assignments; return ok({ items: pageSlice(rows, input), total: rows.length }); }
    case 'online:assignment-groups': return ok({ items: demoAssignmentGroups, total: demoAssignmentGroups.length });
    case 'online:assignment-create': return ok({ items: assignments });
    case 'online:assignment-accept': { const item = assignments.find(row => row.requestId === input?.requestId); if (item) item.status = 'accepted'; return ok(item); }
    case 'online:assignment-reject': { const item = assignments.find(row => row.requestId === input?.requestId); if (item) item.status = 'rejected'; return ok(item); }
    case 'online:assignment-group-accept': { assignments = assignments.map(row => ({ ...row, status: 'accepted' })); return ok({ items: assignments }); }
    case 'online:assignment-group-reject': { assignments = assignments.map(row => ({ ...row, status: 'rejected' })); return ok({ items: assignments }); }
    case 'online:members': return ok({ items: demoTeamDirectory.items.map(item => ({ userId: item.userId, displayName: item.displayName, assignable: true, email: item.email, teamNames: ['华东销售一组'], supervisorNames: ['周翊'], isSupervisor: item.manager })), total: demoTeamDirectory.items.length });
    case 'online:team-context': return ok(demoTeamContext);
    case 'online:team-detail': return ok(demoTeamDetail);
    case 'online:team-directory': return ok(demoTeamDirectory);
    case 'online:team-messages': return ok({ items: [], hasMore: false, nextCursor: null });
    case 'online:team-conversations': return ok({ items: [] });
    case 'online:team-presence': return ok({ state: 'online', lastSeenAt: new Date().toISOString(), unread: false });
    case 'online:team-events-start':
    case 'online:team-events-stop':
    case 'online:team-message-send': return ok(undefined);
    case 'online:quote-review-list': return ok({ items: [], total: 0 });
    case 'online:quote-case-list': return ok({ items: [], total: 0 });
    case 'online:customer-status': return ok({ events: [], version: 1 });
    case 'online:lead-pool-list': {
      let rows = demoPoolRows;
      if (input?.search) rows = rows.filter(row => includes(row.companyName, input.search) || includes(row.country, input.search));
      if (input?.segment) rows = rows.filter(row => row.segment === input.segment);
      if (input?.lane) rows = rows.filter(row => row.lane === input.lane);
      if (input?.source) rows = rows.filter(row => row.source === input.source);
      if (input?.hasEmail) rows = rows.filter(row => row.emails.length > 0);
      if (input?.status === 'duplicates') rows = rows.filter(row => row.duplicateCount > 0);
      if (input?.status === 'in-crm') rows = rows.filter(row => row.inCrm);
      if (input?.status === 'in-candidates') rows = rows.filter(row => row.inCandidates);
      if (input?.status === 'unique') rows = rows.filter(row => !row.duplicateCount && !row.inCrm && !row.inCandidates);
      return ok({ items: pageSlice(rows, input), total: rows.length, stats: demoPoolStats });
    }
    case 'online:candidate-list': return ok({ items: pageSlice(candidates, input), total: candidates.length });
    case 'online:candidate-add': {
      const row = input;
      const next = { id: `cand-${candidates.length + 1}`, comId: row?.comId ?? `cand-${Date.now()}`, companyName: row?.companyName ?? '演示公司', country: row?.country, role: row?.role ?? 'buyer', segment: row?.segment, emails: row?.emails ?? [], phones: row?.phones ?? [], address: row?.address, tradeSummary: row?.tradeSummary ?? {}, status: 'new', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      candidates = [next, ...candidates]; return ok(next);
    }
    case 'online:candidate-status': return ok(candidates[0]);
    case 'leadPlan:get': return success(demoLeadPlan);
    case 'leadSource:tradesparq-search': {
      if (input?.kind === 'dictionaries') return ok({ kind: 'dictionaries', dictionaries: { countries: [{ key: 'US', label: '美国' }, { key: 'DE', label: '德国' }, { key: 'NL', label: '荷兰' }, { key: 'SE', label: '瑞典' }], dataSources: [{ key: 'USIB', label: '美国进口', ie: 'I' }, { key: 'CNIB', label: '中国进口', ie: 'I' }], incoterms: [{ key: 'FOB', label: 'FOB' }, { key: 'CIF', label: 'CIF' }], transTypes: [{ key: 'FCL', label: '整柜' }, { key: 'LCL', label: '拼箱' }] }, cached: false, fetchedAt: new Date().toISOString() });
      if (input?.kind === 'companyInfo') return ok({ kind: 'companyInfo', company: demoTradeCompanyInfo(input.comId), cached: false, fetchedAt: new Date().toISOString() });
      if (input?.kind === 'companyBatch') return ok({ kind: 'companyBatch', companies: (input.comIds ?? []).map((comId: string) => demoTradeCompanyInfo(comId)), statuses: (input.comIds ?? []).map((comId: string, index: number) => ({ comId, inCrm: index % 3 === 0, inCandidates: index % 4 === 0, duplicateCount: index === 2 ? 1 : 0 })), failed: [], cached: false, fetchedAt: new Date().toISOString() });
      if (input?.kind === 'companyRecords') return ok({ kind: 'companyRecords', hits: demoTradeRecords.length, items: demoTradeRecords, page: 1, pageSize: 20, cached: false, fetchedAt: new Date().toISOString() });
      return ok({ kind: 'buyerStats', hits: demoTradeHits.length, items: demoTradeHits, page: 1, pageSize: 20, cached: false, fetchedAt: new Date().toISOString() });
    }
    case 'rates:navigatorStatus': return ok({ authenticated: true, user: { user_id: 'demo-navigator', name: 'linxiao', display_name: demoIdentity.displayName, role: 'sales' }, baseUrl: 'demo://navigator' });
    case 'rates:options': return ok(demoNavigatorOptions);
    case 'rates:list': {
      let rows = demoRates;
      if (input?.carrier) rows = rows.filter(row => row.carrier === input.carrier);
      if (input?.lane) rows = rows.filter(row => row.lane === input.lane);
      if (Array.isArray(input?.container) && input.container.length) rows = rows.filter(row => input.container.some((value: string) => row.container?.includes(value.replace('/HC', ''))));
      if (Array.isArray(input?.pol) && input.pol.length) rows = rows.filter(row => input.pol.includes(row.pol));
      if (Array.isArray(input?.pod) && input.pod.length) rows = rows.filter(row => input.pod.includes(row.podRaw));
      return { success: true, data: rows };
    }
    case 'rates:image': return success(null);
    case 'rates:openBoard': return success(undefined);
    case 'rates:navigatorLogout': return ok({ authenticated: false, baseUrl: 'demo://navigator' });
    case 'rates:navigatorLogin': return ok({ authenticated: true, user: { user_id: 'demo-navigator', name: 'linxiao', display_name: demoIdentity.displayName, role: 'sales' }, baseUrl: 'demo://navigator' });
    case 'rates:partnerStatus': return { configured: true, baseUrl: 'https://navigator-demo.example' };
    case 'rates:partnerEnsure':
    case 'rates:partnerSave':
    case 'rates:partnerClear': return ok(undefined);
    case 'send:campaigns': return success(campaigns);
    case 'send:campaignDetail': return success(demoCampaignDetail(String(input)));
    case 'send:status': return success({ batchId: null, totalItems: 0, sentCount: 37, failedCount: 2, isPaused: false, isRunning: true, currentItem: null, delaySeconds: 0, delayUntil: null, delayReason: null, pausedReason: null });
    case 'send:getInterruptedBatch': return success(null);
    case 'send:getPickerStats': return success({ neverIds: [6, 9], lastSent: [{ id: 1, label: '今天' }, { id: 2, label: '3 天前' }, { id: 5, label: '一周前' }], inCampaign: [{ id: 4, campaignName: '欧洲进口商 12 月开发' }] });
    case 'send:campaignPreview': return success({ total: 12, eligible: 10, excluded: 2, reachedReplied: 3, sample: contacts.slice(0, 5).map(row => ({ id: row.contactId, name: [row.firstName, row.lastName].filter(Boolean).join(' '), email: row.email })) });
    case 'send:preview': return success({ subject: String(input?.subject ?? 'Demo subject'), body: String(input?.body ?? 'Demo body') });
    case 'send:campaignControl': return success(undefined);
    case 'send:campaignDelete': campaigns = campaigns.filter(row => row.id !== input); return success(undefined);
    case 'send:test': return success(undefined);
    case 'templates:list': return success(demoTemplates);
    case 'templates:upsert': return success(undefined);
    case 'templates:delete': return success(undefined);
    case 'history:list': return success(pageSlice([], input));
    case 'history:clear': return success(undefined);
    case 'search:global': return demoSearchData(String(input?.query ?? ''));
    default: break;
  }

  if (channel === 'online:sync-status') return ok({ connection: 'online', syncing: false, pending: 0, failed: 0, conflicts: 0, lastSyncedAt: new Date().toISOString(), issues: [] });
  if (channel === 'online:contact-shares' || channel === 'online:sales-case-list') return ok({ items: [], total: 0 });
  if (channel === 'online:contact-share-members' || channel === 'online:sales-case-proposals') return ok({ items: [] });
  if (channel === 'online:preview') return ok({ headers: [], rows: [], fileName: 'demo.csv', sheets: [] });
  if (channel === 'websiteBrowser:open') return { ok: false, error: { code: 'DEMO_ONLY', message: '交互演示版不打开外部网站' } };
  if (channel.startsWith('websiteBrowser:')) return { ok: true, data: null };
  if (channel === 'navigator:identityChanged') return success(undefined);
  if (channel === 'agent:toolMeta') return success([]);
  if (channel === 'update:install') return success(undefined);
  if (channel === 'accounts:validate') return success({ smtpOk: true, imapConfigured: true, imapOk: true });
  if (channel === 'accounts:upsert') return success({ ...account, ...input, id: account.id });
  if (channel === 'accounts:delete') return success(undefined);
  if (channel === 'accounts:resetCircuit') return success(undefined);
  if (channel === 'contacts:listForMatch') return success(contacts.map(row => ({ id: row.contactId, email: row.email, companyName: row.companyName, contactVersion: row.contactVersion, canDelete: true, centerReference: { contactId: row.contactId, customerId: row.customerId } })));
  if (channel === 'contacts:list' || channel === 'contacts:listIds') return success(channel.endsWith('Ids') ? { ids: contacts.map(row => row.contactId) } : { items: [], total: 0 });
  if (channel === 'contacts:upsert') return success(undefined);
  if (channel === 'contacts:delete' || channel === 'contacts:deleteBatch') return success(undefined);
  if (channel === 'export:contactsToExcel' || channel === 'export:notesToCsv') return success('');
  if (channel === 'assistant:updated') return success(undefined);
  if (channel.startsWith('online:')) return ok(null);
  return success(null);
}

export function createMockApi() {
  return {
    async invoke(channel: string, ...args: unknown[]) {
      try {
        const result = await handle(channel, args);
        return result;
      } catch (error) {
        return { ok: false, success: false, error: { code: 'DEMO_ERROR', message: error instanceof Error ? error.message : '演示数据读取失败' } };
      }
    },
    send(_channel: string, ..._args: unknown[]) {
      // Browser demo has no native window controls; titlebar buttons are visual only.
    },
    on(channel: string, callback: Listener) {
      const set = listeners.get(channel) ?? new Set<Listener>();
      set.add(callback);
      listeners.set(channel, set);
      return () => set.delete(callback);
    },
    channels: { invoke: [], events: [] },
  };
}
