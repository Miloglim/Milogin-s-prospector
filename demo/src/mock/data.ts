import type {
  CenterContact,
  CenterContactDetail,
  CenterContactGroup,
  CenterContactPage,
  FollowupTask,
  LeadBootstrap,
  Identity,
} from '../../../src/shared/online-crm';
import type { InboxAnalysisView, InboxLabel, InboxSummary } from '../../../src/shared/inbox';
import type { AssistantReminder } from '../../../src/shared/assistant';
import type { LeadPlan } from '../../../src/shared/lead-plan';
import type { LeadSourcePoolRow } from '../../../src/shared/online-crm';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const day = (offsetDays: number) => iso(offsetDays * DAY);
const date = (offsetDays: number) => day(offsetDays).slice(0, 10);

export const demoIdentity: Identity = {
  userId: 'demo-user-linxiao',
  displayName: '林晓',
  email: 'lin.xiao@yonghe-demo.cn',
  emailVerified: true,
  identityAdmin: false,
  crmRoles: ['sales'],
  crmCapabilities: null,
};

export const demoBootstrap: LeadBootstrap = {
  userId: demoIdentity.userId,
  capabilities: ['leads.develop', 'leads.claim', 'tasks.write', 'quotes.review', 'contacts.read'],
  scope: 'personal',
  summary: { pool: 38, mine: 24 },
  feedCursor: 'demo-cursor-1',
};

type ContactSeed = {
  id: number; customerId: string; companyId: number; company: string; first: string; last: string;
  email: string; title: string; country: string; city: string; clientType: string; language: string;
  stage: string; touch: CenterContact['touchStatus']; relationship: CenterContact['relationshipStage'];
  source: string; sourceDetail: string; website: string; phone: string; note: string; tags: string[]; daysAgo: number;
};

const CONTACT_SEEDS: ContactSeed[] = [
  { id: 1, customerId: 'c0000001-0000-4000-8000-000000000001', companyId: 101, company: 'Atlas Foods B.V.', first: 'Marta', last: 'Vos', email: 'marta.vos@atlasfoods.nl', title: 'Import Manager', country: 'Netherlands', city: 'Rotterdam', clientType: '直客', language: 'EN', stage: 'f2', touch: 'replied', relationship: 'quoting', source: '运营线索', sourceDetail: '欧洲食品进口商名录', website: 'atlasfoods.nl', phone: '+31 10 555 0182', note: '关注上海/宁波到鹿特丹的食品柜，要求每周三截关。', tags: ['重点客户', '食品'], daysAgo: 0 },
  { id: 2, customerId: 'c0000002-0000-4000-8000-000000000002', companyId: 102, company: 'Nordic Freight AS', first: 'Jonas', last: 'Berg', email: 'jonas.berg@nordicfreight.no', title: 'Operations Lead', country: 'Norway', city: 'Oslo', clientType: '同行', language: 'EN', stage: 'f1', touch: 'replied', relationship: 'reaching', source: '运营线索', sourceDetail: '北欧货代目录', website: 'nordicfreight.no', phone: '+47 22 41 88 30', note: '北欧代理，询上海到奥斯陆的拼箱与整柜价格。', tags: ['海外代理', '北欧'], daysAgo: 1 },
  { id: 3, customerId: 'c0000003-0000-4000-8000-000000000003', companyId: 103, company: 'Bluewave Logistics SRL', first: 'Elena', last: 'Rossi', email: 'elena.rossi@bluewave.it', title: 'Ocean Freight Manager', country: 'Italy', city: 'Genoa', clientType: '代理', language: 'EN', stage: 'f2', touch: 'contacted', relationship: 'quoting', source: '自有线索', sourceDetail: '热那亚代理展会', website: 'bluewave.it', phone: '+39 010 247 8890', note: '意大利清关能力强，希望互推地中海进口货。', tags: ['海外代理', '地中海'], daysAgo: 4 },
  { id: 4, customerId: 'c0000004-0000-4000-8000-000000000004', companyId: 104, company: 'RheinCargo GmbH', first: 'Daniel', last: 'Fischer', email: 'd.fischer@rheincargo.de', title: 'Procurement', country: 'Germany', city: 'Hamburg', clientType: '直客', language: 'EN', stage: 'f3', touch: 'contacted', relationship: 'trial', source: '运营线索', sourceDetail: '德国工业品进口商', website: 'rheincargo.de', phone: '+49 40 3388 120', note: '已报汉堡 40HQ，等待客户确认试单。', tags: ['重点客户', '工业品'], daysAgo: 7 },
  { id: 5, customerId: 'c0000005-0000-4000-8000-000000000005', companyId: 105, company: 'Hexa Retail France', first: 'Sophie', last: 'Martin', email: 'sophie.martin@hexaretail.fr', title: 'Sourcing Director', country: 'France', city: 'Le Havre', clientType: '直客', language: 'EN', stage: 'f2', touch: 'replied', relationship: 'quoting', source: '运营线索', sourceDetail: '法国零售采购名单', website: 'hexaretail.fr', phone: '+33 2 35 41 20 18', note: '需要宁波到勒阿弗尔的周班，关注免箱期。', tags: ['零售', '重点客户'], daysAgo: 2 },
  { id: 6, customerId: 'c0000006-0000-4000-8000-000000000006', companyId: 106, company: 'Pacific Crest Trading', first: 'Michael', last: 'Brown', email: 'michael.brown@pacificcrest.com', title: 'Logistics Buyer', country: 'United States', city: 'Los Angeles', clientType: '直客', language: 'EN', stage: 'f0', touch: 'uncontacted', relationship: 'reaching', source: '公海线索', sourceDetail: '美西进口商名单', website: 'pacificcrest.com', phone: '+1 213 555 0177', note: '从未触达，主营家居用品。', tags: ['美西', '家居'], daysAgo: 18 },
  { id: 7, customerId: 'c0000007-0000-4000-8000-000000000007', companyId: 107, company: 'Gulf Cargo Line LLC', first: 'Aisha', last: 'Rahman', email: 'aisha.rahman@gulfcargoline.ae', title: 'Commercial Manager', country: 'United Arab Emirates', city: 'Dubai', clientType: '同行', language: 'EN', stage: 'f1', touch: 'contacted', relationship: 'reaching', source: '自有线索', sourceDetail: '迪拜货代合作', website: 'gulfcargoline.ae', phone: '+971 4 887 2201', note: '中东代理，关注杰贝阿里中转。', tags: ['中东', '海外代理'], daysAgo: 5 },
  { id: 8, customerId: 'c0000008-0000-4000-8000-000000000008', companyId: 108, company: 'Atlantico Foods Ltda', first: 'Carlos', last: 'Mendes', email: 'carlos.mendes@atlanticofoods.br', title: 'Supply Chain Lead', country: 'Brazil', city: 'Santos', clientType: '直客', language: 'EN', stage: 'f2', touch: 'replied', relationship: 'quoting', source: '运营线索', sourceDetail: '巴西食品进口商', website: 'atlanticofoods.br', phone: '+55 13 3222 7810', note: '需要上海到桑托斯的冷箱报价。', tags: ['拉美', '冷箱'], daysAgo: 3 },
  { id: 9, customerId: 'c0000009-0000-4000-8000-000000000009', companyId: 109, company: 'Sakura Trading Co.', first: 'Yuki', last: 'Tanaka', email: 'yuki.tanaka@sakuratrading.jp', title: 'Import Section', country: 'Japan', city: 'Tokyo', clientType: '直客', language: 'EN', stage: 'f0', touch: 'uncontacted', relationship: 'reaching', source: '公海线索', sourceDetail: '日本进口商名录', website: 'sakuratrading.jp', phone: '+81 3 5555 9012', note: '未触达，主营家居杂货。', tags: ['日本'], daysAgo: 21 },
  { id: 10, customerId: 'c0000010-0000-4000-8000-000000000010', companyId: 110, company: 'Chennai Freight Solutions', first: 'Priya', last: 'Nair', email: 'priya.nair@chennaifreight.in', title: 'Pricing Head', country: 'India', city: 'Chennai', clientType: '同行', language: 'EN', stage: 'f1', touch: 'contacted', relationship: 'reaching', source: '自有线索', sourceDetail: '印度代理询价', website: 'chennaifreight.in', phone: '+91 44 4210 7788', note: '印度代理，关注中印红海线。', tags: ['中印红', '海外代理'], daysAgo: 9 },
  { id: 11, customerId: 'c0000011-0000-4000-8000-000000000011', companyId: 111, company: 'Brasil Log Transportes', first: 'Lucas', last: 'Silva', email: 'lucas.silva@brasillog.br', title: 'Operations', country: 'Brazil', city: 'Sao Paulo', clientType: '同行', language: 'EN', stage: 'f1', touch: 'bounced', relationship: 'reaching', source: '运营线索', sourceDetail: '巴西物流公司名单', website: 'brasillog.br', phone: '+55 11 3011 2288', note: '邮箱退信，需核对新的采购负责人。', tags: ['拉美', '邮箱待核对'], daysAgo: 12 },
  { id: 12, customerId: 'c0000012-0000-4000-8000-000000000012', companyId: 112, company: 'Northstar Imports Ltd', first: 'Emma', last: 'Wilson', email: 'emma.wilson@northstarimports.co.uk', title: 'Logistics Manager', country: 'United Kingdom', city: 'Felixstowe', clientType: '直客', language: 'EN', stage: 'f2', touch: 'replied', relationship: 'trial', source: '运营线索', sourceDetail: '英国进口商名单', website: 'northstarimports.co.uk', phone: '+44 1394 55 7788', note: '已安排试单，关注费利克斯托清关时效。', tags: ['英国', '试单'], daysAgo: 6 },
];

const clientTypeCode = (label: string) => label === '直客' ? 'direct' : 'agent';

export const demoContacts: CenterContact[] = CONTACT_SEEDS.map(seed => ({
  contactId: seed.id,
  customerId: seed.customerId,
  customerVersion: 3 + seed.id,
  contactVersion: 3 + seed.id,
  canDelete: true,
  canEdit: true,
  canAssign: true,
  canFollowup: true,
  canSendMail: true,
  isShared: false,
  relationshipStage: seed.relationship,
  aiDealPending: false,
  attentionReason: seed.touch === 'replied' ? 'reply' : seed.daysAgo >= 7 ? 'stage' : undefined,
  attentionDueAt: seed.touch === 'replied' ? iso(6 * HOUR) : seed.daysAgo >= 7 ? iso(-DAY) : null,
  lastFollowupAt: iso(-seed.daysAgo * DAY),
  lastFollowupNote: seed.note,
  companyId: seed.companyId,
  companyName: seed.company,
  email: seed.email,
  businessType: seed.clientType === '直客' ? '进口商' : '国际货运代理',
  website: seed.website,
  firstName: seed.first,
  lastName: seed.last,
  title: seed.title,
  phone: seed.phone,
  whatsapp: null,
  linkedinUrl: null,
  country: seed.country,
  clientType: clientTypeCode(seed.clientType),
  language: seed.language,
  stage: seed.stage,
  status: 'active',
  tags: seed.tags,
  extra: { note: seed.note, '城市': seed.city },
  touchStatus: seed.touch,
  assignee: demoIdentity.displayName,
  source: seed.source,
  sourceDetail: seed.sourceDetail,
  sourceLevel1: seed.sourceDetail,
  sourceLevel2: seed.city,
  createdAt: day(-45 + seed.id),
  updatedAt: iso(-seed.daysAgo * DAY),
  ownerUserId: demoIdentity.userId,
  ownerName: demoIdentity.displayName,
  origin: seed.source === '运营线索' ? 'operations' : 'personal',
  state: 'owned',
  assignmentStatus: seed.source === '运营线索' ? 'accepted' : null,
}));

export const demoContactPage = (items = demoContacts): CenterContactPage => ({ items, total: items.length });

export function demoContactDetail(reference: { contactId: number }): CenterContactDetail | null {
  const contact = demoContacts.find(item => item.contactId === reference.contactId);
  if (!contact) return null;
  const seed = CONTACT_SEEDS.find(item => item.id === contact.contactId)!;
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ');
  return {
    contact,
    activities: [
      { id: `act-${contact.contactId}-1`, actorId: demoIdentity.userId, actorName: demoIdentity.displayName, note: seed.note, stage: seed.relationship ?? null, createdAt: iso(-seed.daysAgo * DAY), method: 'email', occurredAt: iso(-seed.daysAgo * DAY), contactId: contact.contactId, contactName: name, contactStatus: seed.touch },
      { id: `act-${contact.contactId}-2`, actorId: 'demo-user-zhouyi', actorName: '周翊', note: '已核对公司背景与主要进口品类，建议从近期询价切入。', stage: 'reaching', createdAt: iso(-(seed.daysAgo + 3) * DAY), method: 'note', occurredAt: iso(-(seed.daysAgo + 3) * DAY), contactId: contact.contactId, contactName: name, contactStatus: 'contacted' },
    ],
    company: { revision: `rev-${contact.companyId}`, canEdit: true, customerType: seed.clientType, industry: seed.clientType === '直客' ? '进口贸易' : '国际物流', country: seed.country, size: '50-200 人', companyId: contact.companyId, name: seed.company, domain: seed.website, backcheckData: { 主营: seed.note, 城市: seed.city } },
    permissions: undefined, canSendMail: true, canDelete: true, canEdit: true, canFollowup: true, canAssign: true,
    mailAvailable: true, mailEventLimit: 20,
    mailEvents: [{
      contactId: contact.contactId, customerId: contact.customerId, eventKey: `mail-${contact.contactId}-1`, mailboxKey: demoIdentity.email, messageKey: `demo-message-${contact.contactId}`,
      kind: seed.touch === 'bounced' ? 'bounce' : 'replied', direction: 'inbound', occurredAt: iso(-seed.daysAgo * DAY),
      subject: seed.touch === 'bounced' ? 'Undelivered Mail Returned to Sender' : `Re: ${seed.company} cooperation`, preview: seed.note,
      fromEmail: contact.email ?? '', toEmails: [demoIdentity.email], ccEmails: [], eventId: `mail-event-${contact.contactId}`,
      actorId: demoIdentity.userId, recordedAt: iso(-seed.daysAgo * DAY), activityId: `act-${contact.contactId}-1`, contentHash: `hash-${contact.contactId}`,
    }],
  };
}

export const demoContactGroups: Record<string, CenterContactGroup[]> = {
  batch: [
    { key: '2026-11-欧洲线索', label: '2026-11 欧洲线索', count: 5, companyCount: 5, countryCount: 4, touchedCount: 4, companies: ['Atlas Foods B.V.', 'Nordic Freight AS', 'Bluewave Logistics SRL'], countries: ['Netherlands', 'Norway', 'Italy'], latestImportedAt: day(-8), latestUpdatedAt: iso(-HOUR) },
    { key: '2026-11-美洲线索', label: '2026-11 美洲线索', count: 3, companyCount: 3, countryCount: 2, touchedCount: 2, companies: ['Pacific Crest Trading', 'Atlantico Foods Ltda', 'Brasil Log Transportes'], countries: ['United States', 'Brazil'], latestImportedAt: day(-10), latestUpdatedAt: iso(-3 * DAY) },
    { key: '历史重点客户', label: '历史重点客户', count: 2, companyCount: 2, countryCount: 2, touchedCount: 2, companies: ['RheinCargo GmbH', 'Northstar Imports Ltd'], countries: ['Germany', 'United Kingdom'], latestImportedAt: day(-30), latestUpdatedAt: iso(-6 * DAY) },
    { key: '本周新导入', label: '本周新导入', count: 2, companyCount: 2, countryCount: 2, touchedCount: 0, companies: ['Sakura Trading Co.', 'Chennai Freight Solutions'], countries: ['Japan', 'India'], latestImportedAt: day(-2), latestUpdatedAt: iso(-2 * DAY) },
  ],
  country: [
    { key: 'Netherlands', label: '荷兰', count: 1 }, { key: 'Norway', label: '挪威', count: 1 },
    { key: 'Italy', label: '意大利', count: 1 }, { key: 'Germany', label: '德国', count: 1 },
    { key: 'France', label: '法国', count: 1 }, { key: 'United States', label: '美国', count: 1 },
    { key: 'United Arab Emirates', label: '阿联酋', count: 1 }, { key: 'Brazil', label: '巴西', count: 2 },
    { key: 'Japan', label: '日本', count: 1 }, { key: 'India', label: '印度', count: 1 },
    { key: 'United Kingdom', label: '英国', count: 1 },
  ],
  company: CONTACT_SEEDS.map(seed => ({ key: String(seed.companyId), label: seed.company, count: 1 })),
  clientType: [{ key: 'direct', label: '直客', count: 7 }, { key: 'agent', label: '同行 / 代理', count: 5 }],
};

export const demoCompanies = CONTACT_SEEDS.map(seed => ({
  companyId: seed.companyId, customerType: seed.clientType, name: seed.company, domain: seed.website,
  industry: seed.clientType === '直客' ? '进口贸易' : '国际物流', country: seed.country, size: '50-200 人',
  revision: `rev-${seed.companyId}`, createdAt: day(-45 + seed.id), updatedAt: iso(-seed.daysAgo * DAY),
  contactCount: 1, canDelete: true,
}));

function analysis(input: Partial<InboxAnalysisView> & Pick<InboxAnalysisView, 'messageId' | 'category' | 'summary'>): InboxAnalysisView {
  return {
    messageId: input.messageId, category: input.category, priority: input.priority ?? 'normal', requiresAction: input.requiresAction ?? false,
    summary: input.summary, nextAction: input.nextAction ?? null, dueHint: input.dueHint ?? null, confidence: input.confidence ?? 0.9,
    evidence: input.evidence ?? [], source: input.source ?? 'ai', analyzerVersion: 'demo-1', status: 'ready', error: null, updatedAt: iso(-HOUR),
  };
}

export interface DemoInboxItem {
  id: number; fromEmail: string; fromName: string | null; subject: string | null; bodyPreview: string | null;
  classification: string | null; intent: string | null; matchedContactId: number | null; isRead: number; receivedAt: string;
  myRole?: string | null; to?: string | null; cc?: string | null; accountId?: number; messageId?: string | null;
  _accountEmail?: string | null; _contactStatus?: string | null; _contactTags?: string | null; _labelIds?: number[];
  _pinned?: boolean; _centerContact?: { contactId: number; customerId: string; companyName?: string; email?: string } | null;
  _centerMessageKeys?: string[]; _analysis?: InboxAnalysisView | null; _todoState?: 'open' | 'done' | null;
  _conversationState?: 'todo' | 'needs_reply' | 'waiting_other' | 'important' | null;
}

const inbox = (input: Omit<DemoInboxItem, 'isRead' | 'accountId' | 'to' | '_accountEmail'> & { read?: boolean }): DemoInboxItem => ({
  ...input, isRead: input.read ? 1 : 0, accountId: 1, to: demoIdentity.email, _accountEmail: demoIdentity.email,
});

export const demoInboxItems: DemoInboxItem[] = [
  inbox({ id: 101, fromEmail: 'marta.vos@atlasfoods.nl', fromName: 'Marta Vos', subject: 'Re: Shanghai – Rotterdam 40HQ weekly rate', bodyPreview: 'Hi Lin, thanks for the update. Could you confirm the 40HQ rate and free time for the next four weeks?', classification: 'replied', intent: 'price_inquiry', matchedContactId: 1, receivedAt: iso(-2 * HOUR), _centerContact: { contactId: 1, customerId: demoContacts[0]!.customerId, companyName: 'Atlas Foods B.V.', email: 'marta.vos@atlasfoods.nl' }, _pinned: true, _labelIds: [1], _todoState: 'open', _conversationState: 'needs_reply', _analysis: analysis({ messageId: 101, category: 'price_inquiry', priority: 'urgent', requiresAction: true, summary: '客户确认收到报价，要求确认未来四周 40HQ 价格与免箱期。', nextAction: '回复并确认 40HQ 周班价格与免箱期', dueHint: '今天', evidence: ['next four weeks', '40HQ rate and free time'], confidence: 0.94 }) }),
  inbox({ id: 102, fromEmail: 'jonas.berg@nordicfreight.no', fromName: 'Jonas Berg', subject: 'Rate request: Shanghai → Oslo', bodyPreview: 'We have a new project for Oslo. Please quote 20GP and 40HQ, CIF basis.', classification: 'replied', intent: 'quote_request', matchedContactId: 2, receivedAt: iso(-5 * HOUR), _centerContact: { contactId: 2, customerId: demoContacts[1]!.customerId, companyName: 'Nordic Freight AS', email: 'jonas.berg@nordicfreight.no' }, _labelIds: [3], _todoState: 'open', _conversationState: 'needs_reply', _analysis: analysis({ messageId: 102, category: 'quote_request', priority: 'important', requiresAction: true, summary: '北欧代理询问上海到奥斯陆 20GP/40HQ 的 CIF 报价。', nextAction: '整理奥斯陆报价并回复', evidence: ['quote 20GP and 40HQ', 'CIF basis'], confidence: 0.88 }) }),
  inbox({ id: 103, fromEmail: 'elena.rossi@bluewave.it', fromName: 'Elena Rossi', subject: 'Agency cooperation – Mediterranean imports', bodyPreview: 'Our Genoa team can support your Mediterranean imports. Shall we exchange rate sheets?', classification: 'replied', intent: 'cooperation', matchedContactId: 3, receivedAt: iso(-DAY), _centerContact: { contactId: 3, customerId: demoContacts[2]!.customerId, companyName: 'Bluewave Logistics SRL', email: 'elena.rossi@bluewave.it' }, _labelIds: [3], _analysis: analysis({ messageId: 103, category: 'cooperation', priority: 'important', requiresAction: true, summary: '意大利代理希望互换地中海进口货报价表。', nextAction: '发送公司简介与地中海优势航线', evidence: ['exchange rate sheets'], confidence: 0.86 }) }),
  inbox({ id: 104, fromEmail: 'mailer-daemon@googlemail.com', fromName: 'Mail Delivery System', subject: 'Undelivered Mail Returned to Sender', bodyPreview: 'Your message to lucas.silva@brasillog.br could not be delivered.', classification: 'bounce', intent: 'bounce', matchedContactId: 11, receivedAt: iso(-1.2 * DAY), _centerContact: { contactId: 11, customerId: demoContacts[10]!.customerId, companyName: 'Brasil Log Transportes', email: 'lucas.silva@brasillog.br' }, _labelIds: [], _analysis: analysis({ messageId: 104, category: 'notification', priority: 'normal', requiresAction: true, summary: '发往 Brasil Log 的邮件退信，需要核对邮箱。', nextAction: '核对联系人邮箱后重新发送', evidence: ['could not be delivered'], confidence: 0.99 }) }),
  inbox({ id: 105, fromEmail: 'news@freightweekly.com', fromName: 'Freight Weekly', subject: 'Weekly market update: Asia–Europe rates soften', bodyPreview: 'Container spot rates on Asia–Europe lanes eased 3.2% this week.', classification: 'other', intent: 'marketing', matchedContactId: null, receivedAt: iso(-1.5 * DAY), _labelIds: [], _analysis: analysis({ messageId: 105, category: 'marketing', priority: 'normal', summary: '行业资讯推广邮件，无需跟进。', confidence: 0.97 }) }),
  inbox({ id: 106, fromEmail: 'ops@yonghe-demo.cn', fromName: '运营中心', subject: '本周线索分配已完成', bodyPreview: '本周欧洲区线索已分配至各位销售，请及时跟进。', classification: 'other', intent: 'notification', matchedContactId: null, receivedAt: iso(-2 * DAY), myRole: 'to', _labelIds: [], _analysis: analysis({ messageId: 106, category: 'notification', priority: 'normal', requiresAction: false, summary: '内部运营通知。', confidence: 0.96 }) }),
  inbox({ id: 107, fromEmail: 'billing@maersk.com', fromName: 'Maersk Billing', subject: 'Invoice MAEU-2026-11882', bodyPreview: 'Please find the invoice for shipment MAEU-2026-11882 attached.', classification: 'other', intent: 'invoice', matchedContactId: null, receivedAt: iso(-2.2 * DAY), _labelIds: [], _analysis: analysis({ messageId: 107, category: 'invoice', priority: 'normal', requiresAction: true, summary: '船司账单，需转财务核对。', nextAction: '转交财务核对账单', confidence: 0.93 }) }),
  inbox({ id: 108, fromEmail: 'sophie.martin@hexaretail.fr', fromName: 'Sophie Martin', subject: 'Re: Ningbo – Le Havre weekly service', bodyPreview: 'The weekly service looks good. Can you hold 2 x 40HQ for the first sailing?', classification: 'replied', intent: 'order_followup', matchedContactId: 5, receivedAt: iso(-2.5 * DAY), _centerContact: { contactId: 5, customerId: demoContacts[4]!.customerId, companyName: 'Hexa Retail France', email: 'sophie.martin@hexaretail.fr' }, _labelIds: [1], _todoState: 'open', _conversationState: 'needs_reply', _analysis: analysis({ messageId: 108, category: 'order_followup', priority: 'urgent', requiresAction: true, summary: '客户希望锁定首航次 2 个 40HQ。', nextAction: '确认舱位并回复客户', dueHint: '今天', evidence: ['hold 2 x 40HQ'], confidence: 0.95 }) }),
  inbox({ id: 109, fromEmail: 'aisha.rahman@gulfcargoline.ae', fromName: 'Aisha Rahman', subject: 'Jebel Ali transshipment schedule', bodyPreview: 'Could you share the transshipment schedule for Jebel Ali in December?', classification: 'replied', intent: 'schedule_request', matchedContactId: 7, receivedAt: iso(-3 * DAY), _centerContact: { contactId: 7, customerId: demoContacts[6]!.customerId, companyName: 'Gulf Cargo Line LLC', email: 'aisha.rahman@gulfcargoline.ae' }, _labelIds: [3], _analysis: analysis({ messageId: 109, category: 'schedule_request', priority: 'important', requiresAction: true, summary: '中东代理询问 12 月杰贝阿里中转船期。', nextAction: '发送 12 月中转船期表', evidence: ['transshipment schedule'], confidence: 0.9 }) }),
  inbox({ id: 110, fromEmail: 'carlos.mendes@atlanticofoods.br', fromName: 'Carlos Mendes', subject: 'Reefer quote Shanghai → Santos', bodyPreview: 'Please quote reefer 40HQ for frozen food, Shanghai to Santos.', classification: 'replied', intent: 'price_inquiry', matchedContactId: 8, receivedAt: iso(-3.5 * DAY), _centerContact: { contactId: 8, customerId: demoContacts[7]!.customerId, companyName: 'Atlantico Foods Ltda', email: 'carlos.mendes@atlanticofoods.br' }, _labelIds: [1, 2], _analysis: analysis({ messageId: 110, category: 'price_inquiry', priority: 'important', requiresAction: true, summary: '巴西客户询上海到桑托斯冷箱价格。', nextAction: '补充冷箱报价并回复', evidence: ['reefer 40HQ'], confidence: 0.91 }) }),
];

export const demoInboxLabels: InboxLabel[] = [
  { labelId: 1, name: '重点客户', color: '#2563eb', count: 3, source: 'user', status: 'active', createdAt: day(-30), updatedAt: day(-1) },
  { labelId: 2, name: '待报价', color: '#b45309', count: 2, source: 'user', status: 'active', createdAt: day(-20), updatedAt: day(-2) },
  { labelId: 3, name: '海外代理', color: '#0f766e', count: 3, source: 'user', status: 'active', createdAt: day(-18), updatedAt: day(-3) },
  { labelId: 4, name: '本周跟进', color: '#7c3aed', count: 2, source: 'ai', status: 'suggested', createdAt: day(-5), updatedAt: day(-1) },
];

export const demoInboxSummary: InboxSummary = {
  total: demoInboxItems.length, allTotal: 86, unread: demoInboxItems.filter(item => !item.isRead).length,
  byClassification: {
    replied: { total: 6, unread: 4, latestAt: now - 2 * HOUR, email: demoIdentity.email },
    bounce: { total: 1, unread: 1, latestAt: now - 1.2 * DAY, email: demoIdentity.email },
    autoreply: { total: 2, unread: 0, latestAt: now - 4 * DAY, email: demoIdentity.email },
    sent: { total: 47, unread: 0, latestAt: now - 3 * HOUR, email: demoIdentity.email },
    other: { total: 30, unread: 2, latestAt: now - 2 * DAY, email: demoIdentity.email },
  },
  byDate: {}, byAccount: { '1': { total: 86, unread: demoInboxItems.filter(item => !item.isRead).length, latestAt: now, email: demoIdentity.email } },
  labels: { '1': 3, '2': 2, '3': 3, '4': 2 }, pinned: 1, conversations: [], pinnedItems: [],
};

export const demoAssistantReminders: AssistantReminder[] = [
  { reminderId: 'demo-mail-101', kind: 'mail', title: '客户在等回复：Atlas Foods', detail: 'Marta 要求确认未来四周 40HQ 价格与免箱期。', target: 'inbox:101', priority: 1, source: 'rule', createdAt: iso(-2 * HOUR), facts: { messageId: 101, customerName: 'Atlas Foods B.V.', customerEmail: 'marta.vos@atlasfoods.nl', senderEmail: 'marta.vos@atlasfoods.nl', subject: 'Re: Shanghai – Rotterdam 40HQ weekly rate', waitedHours: 5, pol: 'Shanghai', pod: 'Rotterdam', carrier: 'MAERSK', containerType: '40HQ', mailExcerpt: 'Could you confirm the 40HQ rate and free time for the next four weeks?', receivedAt: iso(-2 * HOUR) } },
  { reminderId: 'demo-quote-1', kind: 'quote', title: '报价待你确认：上海 → 洛杉矶', detail: '客户询价已匹配到 3 条报价，请确认后回复。', target: 'team_review', priority: 1, source: 'ai', createdAt: iso(-3 * HOUR), facts: { customerName: 'Pacific Crest Trading', pol: 'Shanghai', pod: 'Los Angeles', carrier: 'ONE', containerType: '40HQ', price: 1850, currency: 'USD', validTo: date(12), selectedCandidateId: 'rate-3', candidates: [ { id: 'rate-1', carrier: 'ONE', pol: 'Shanghai', pod: 'Los Angeles', containerType: '40HQ', price: 1850, currency: 'USD', validTo: date(12) }, { id: 'rate-2', carrier: 'CMA', pol: 'Shanghai', pod: 'Los Angeles', containerType: '40HQ', price: 1920, currency: 'USD', validTo: date(10) }, { id: 'rate-3', carrier: 'MAERSK', pol: 'Shanghai', pod: 'Los Angeles', containerType: '40HQ', price: 1880, currency: 'USD', validTo: date(15) } ], fieldSummary: [{ label: '货类', value: '家居用品' }, { label: '箱量', value: '2 x 40HQ' }], source: 'Navigator' } },
  { reminderId: 'demo-task-bundle', kind: 'task', title: '待办：今天 3 件跟进到期', detail: '今天到期的客户跟进任务，按优先级处理。', target: 'team_review', priority: 2, source: 'rule', createdAt: iso(-6 * HOUR), facts: { total: 3, items: [ { id: 'task-1', title: '回复 Atlas Foods 40HQ 报价', detail: '今天 11:00 到期 · Atlas Foods B.V.', target: 'inbox:101', meta: '逾期' }, { id: 'task-2', title: '确认 Hexa Retail 舱位', detail: '今天 15:00 到期 · Hexa Retail France', target: 'inbox:108' }, { id: 'task-3', title: '跟进 RheinCargo 试单', detail: '今天 17:00 到期 · RheinCargo GmbH', target: 'customers:c0000004-0000-4000-8000-000000000004:4' } ] } },
  { reminderId: 'demo-followup-bundle', kind: 'followup', title: '跟进停了 9 天的客户', detail: '有 4 位客户超过 7 天没有新的跟进记录。', target: 'team_review', priority: 3, source: 'rule', createdAt: iso(-DAY), facts: { total: 4, maxDays: 18, items: [ { id: 'follow-1', title: 'Pacific Crest Trading', detail: '从未触达 · 美国', target: 'customers:c0000006-0000-4000-8000-000000000006:6', meta: '18 天' }, { id: 'follow-2', title: 'Sakura Trading Co.', detail: '从未触达 · 日本', target: 'customers:c0000009-0000-4000-8000-000000000009:9', meta: '21 天' }, { id: 'follow-3', title: 'Chennai Freight Solutions', detail: '最后跟进 9 天前 · 印度', target: 'customers:c0000010-0000-4000-8000-000000000010:10', meta: '9 天' } ] } },
];

const task = (input: Partial<FollowupTask> & Pick<FollowupTask, 'taskId' | 'customerId' | 'title' | 'dueAt'>): FollowupTask => ({
  taskId: input.taskId, customerId: input.customerId, title: input.title, dueAt: input.dueAt, status: input.status ?? 'open', version: 1,
  responsibleUserId: demoIdentity.userId, responsibleName: demoIdentity.displayName, createdBy: demoIdentity.userId,
  createdAt: input.createdAt ?? iso(-2 * DAY), updatedAt: input.updatedAt ?? iso(-HOUR), completedAt: null, completedBy: null,
  feedback: null, canManage: true, sourceKind: 'mail_manual', sourceContactId: input.sourceContactId ?? null,
});

export const demoTasks: FollowupTask[] = [
  task({ taskId: 'task-1', customerId: demoContacts[0]!.customerId, title: '回复 Atlas Foods 40HQ 报价', dueAt: iso(-2 * HOUR), sourceContactId: 1 }),
  task({ taskId: 'task-2', customerId: demoContacts[4]!.customerId, title: '确认 Hexa Retail 舱位', dueAt: iso(3 * HOUR), sourceContactId: 5 }),
  task({ taskId: 'task-3', customerId: demoContacts[3]!.customerId, title: '跟进 RheinCargo 试单', dueAt: iso(6 * HOUR), sourceContactId: 4 }),
  task({ taskId: 'task-4', customerId: demoContacts[7]!.customerId, title: '补充桑托斯冷箱报价', dueAt: day(1), sourceContactId: 8 }),
  task({ taskId: 'task-5', customerId: demoContacts[11]!.customerId, title: '跟进 Northstar 试单清关', dueAt: day(2), sourceContactId: 12 }),
];

export const demoNotifications = [
  { id: 'n1', eventType: 'crm.contact.followup', customerId: demoContacts[0]!.customerId, version: 1, cursor: 'c1', createdAt: iso(-2 * HOUR), read: false, canOpen: true, contactId: 1, summary: { companyName: 'Atlas Foods B.V.', contactName: 'Marta Vos', actorName: 'Marta Vos', note: '客户回复：请确认未来四周 40HQ 价格' }, change: { kind: 'mail' as const, direction: 'inbound', title: '客户回复' } },
  { id: 'n2', eventType: 'crm.task.due', customerId: demoContacts[4]!.customerId, version: 1, cursor: 'c2', createdAt: iso(-3 * HOUR), read: false, canOpen: true, contactId: 5, taskId: 'task-2', summary: { companyName: 'Hexa Retail France', contactName: 'Sophie Martin', actorName: '系统', note: '确认 Hexa Retail 舱位今天到期' }, change: { kind: 'task' as const, title: '确认 Hexa Retail 舱位' } },
  { id: 'n3', eventType: 'crm.contact.updated', customerId: demoContacts[2]!.customerId, version: 1, cursor: 'c3', createdAt: iso(-DAY), read: true, canOpen: true, contactId: 3, summary: { companyName: 'Bluewave Logistics SRL', contactName: 'Elena Rossi', actorName: '周翊', note: '补充了意大利代理的合作范围' }, change: { kind: 'fields' as const, fields: ['sourceDetail'], changes: [{ field: 'sourceDetail', from: '未填写', to: '热那亚代理展会' }] } },
  { id: 'n4', eventType: 'crm.ai.deal_won', customerId: demoContacts[11]!.customerId, version: 1, cursor: 'c4', createdAt: iso(-2 * DAY), read: true, canOpen: true, contactId: 12, summary: { companyName: 'Northstar Imports Ltd', contactName: 'Emma Wilson', actorName: 'AI 助手', note: '识别到试单成交信号，建议确认' }, change: { kind: 'deal_won' as const, stage: 'trial' } },
];

export const demoRates = [
  { podRaw: 'Rotterdam', lane: '欧地', carrier: 'MAERSK', container: '40HQ', oceanUsd: 1820, validFrom: date(-2), validTo: date(12), pol: 'Shanghai', note: '含码头操作费，不含目的港费用', sourceGroup: '欧地报价群', msgTime: iso(-4 * HOUR), validityRaw: '11/28-12/15', freeDays: '14 天', shortfallFee: 'USD 150/柜', sender: 'Maersk 陈经理', imageUrl: null },
  { podRaw: 'Rotterdam', lane: '欧地', carrier: 'CMA', container: '40HQ', oceanUsd: 1790, validFrom: date(-1), validTo: date(10), pol: 'Ningbo', note: '周班，重货另议', sourceGroup: '欧地报价群', msgTime: iso(-5 * HOUR), validityRaw: '11/29-12/13', freeDays: '14 天', shortfallFee: 'USD 200/柜', sender: 'CMA 王经理', imageUrl: null },
  { podRaw: 'Hamburg', lane: '欧地', carrier: 'COSCO', container: '40HQ', oceanUsd: 1880, validFrom: date(-3), validTo: date(9), pol: 'Shanghai', note: '含燃油附加费', sourceGroup: '欧地报价群', msgTime: iso(-6 * HOUR), validityRaw: '11/27-12/12', freeDays: '14 天', shortfallFee: 'USD 180/柜', sender: 'COSCO 刘经理', imageUrl: null },
  { podRaw: 'Oslo', lane: '欧地', carrier: 'ONE', container: '40HQ', oceanUsd: 2650, validFrom: date(-1), validTo: date(14), pol: 'Shanghai', note: '经鹿特丹中转', sourceGroup: '北欧专项', msgTime: iso(-8 * HOUR), validityRaw: '11/29-12/18', freeDays: '10 天', shortfallFee: 'USD 250/柜', sender: 'ONE Nordic Desk', imageUrl: null },
  { podRaw: 'Los Angeles', lane: '美加', carrier: 'ONE', container: '40HQ', oceanUsd: 1850, validFrom: date(-2), validTo: date(12), pol: 'Shanghai', note: '含 PSS', sourceGroup: '美线报价群', msgTime: iso(-9 * HOUR), validityRaw: '11/28-12/15', freeDays: '7 天', shortfallFee: 'USD 300/柜', sender: 'ONE 张经理', imageUrl: null },
  { podRaw: 'Los Angeles', lane: '美加', carrier: 'MAERSK', container: '40HQ', oceanUsd: 1880, validFrom: date(-1), validTo: date(15), pol: 'Shanghai', note: '含旺季附加费', sourceGroup: '美线报价群', msgTime: iso(-10 * HOUR), validityRaw: '11/29-12/18', freeDays: '7 天', shortfallFee: 'USD 300/柜', sender: 'Maersk 陈经理', imageUrl: null },
  { podRaw: 'Santos', lane: '拉美', carrier: 'MSC', container: '40HQ', oceanUsd: 3450, validFrom: date(-2), validTo: date(20), pol: 'Shanghai', note: '冷箱另加 USD 800', sourceGroup: '拉美报价群', msgTime: iso(-12 * HOUR), validityRaw: '11/28-12/23', freeDays: '7 天', shortfallFee: 'USD 400/柜', sender: 'MSC 李经理', imageUrl: null },
  { podRaw: 'Jebel Ali', lane: '中印红', carrier: 'HAPAG', container: '40HQ', oceanUsd: 1450, validFrom: date(-4), validTo: date(11), pol: 'Ningbo', note: '中东直航', sourceGroup: '中东报价群', msgTime: iso(-14 * HOUR), validityRaw: '11/26-12/14', freeDays: '14 天', shortfallFee: 'USD 120/柜', sender: 'Hapag 周经理', imageUrl: null },
  { podRaw: 'Genoa', lane: '欧地', carrier: 'OOCL', container: '20GP', oceanUsd: 1120, validFrom: date(-1), validTo: date(13), pol: 'Shanghai', note: '地西基本港', sourceGroup: '欧地报价群', msgTime: iso(-16 * HOUR), validityRaw: '11/29-12/16', freeDays: '14 天', shortfallFee: 'USD 150/柜', sender: 'OOCL 何经理', imageUrl: null },
  { podRaw: 'Felixstowe', lane: '欧地', carrier: 'EVERGREEN', container: '40HQ', oceanUsd: 1760, validFrom: date(-2), validTo: date(8), pol: 'Ningbo', note: '英国基本港', sourceGroup: '欧地报价群', msgTime: iso(-18 * HOUR), validityRaw: '11/28-12/11', freeDays: '14 天', shortfallFee: 'USD 180/柜', sender: 'Evergreen 林经理', imageUrl: null },
  { podRaw: 'Tokyo', lane: '东南亚', carrier: 'SITC', container: '40HQ', oceanUsd: 980, validFrom: date(-1), validTo: date(16), pol: 'Shanghai', note: '日本关东', sourceGroup: '近洋报价群', msgTime: iso(-20 * HOUR), validityRaw: '11/29-12/19', freeDays: '7 天', shortfallFee: 'USD 80/柜', sender: 'SITC 吴经理', imageUrl: null },
  { podRaw: 'Chennai', lane: '中印红', carrier: 'ZIM', container: '40HQ', oceanUsd: 1560, validFrom: date(-3), validTo: date(9), pol: 'Shanghai', note: '印度东岸', sourceGroup: '中印红报价群', msgTime: iso(-22 * HOUR), validityRaw: '11/27-12/12', freeDays: '10 天', shortfallFee: 'USD 160/柜', sender: 'ZIM 郑经理', imageUrl: null },
];

export const demoNavigatorOptions = {
  ports: [
    { n: 'Shanghai', c: '上海', e: 'CNSHA', k: 'pol' }, { n: 'Ningbo', c: '宁波', e: 'CNNGB', k: 'pol' },
    { n: 'Shenzhen', c: '深圳', e: 'CNSZX', k: 'pol' }, { n: 'Rotterdam', c: '鹿特丹', e: 'NLRTM', k: 'pod' },
    { n: 'Hamburg', c: '汉堡', e: 'DEHAM', k: 'pod' }, { n: 'Oslo', c: '奥斯陆', e: 'NOOSL', k: 'pod' },
    { n: 'Los Angeles', c: '洛杉矶', e: 'USLAX', k: 'pod' }, { n: 'Santos', c: '桑托斯', e: 'BRSSZ', k: 'pod' },
    { n: 'Jebel Ali', c: '杰贝阿里', e: 'AEJEA', k: 'pod' }, { n: 'Genoa', c: '热那亚', e: 'ITGOA', k: 'pod' },
    { n: 'Felixstowe', c: '费利克斯托', e: 'GBFXT', k: 'pod' }, { n: 'Tokyo', c: '东京', e: 'JPTYO', k: 'pod' }, { n: 'Chennai', c: '金奈', e: 'INMAA', k: 'pod' },
  ],
  portGroups: [
    { n: '欧地基本港', c: '欧地', k: 'pod' }, { n: '美西基本港', c: '美西', k: 'pod' }, { n: '拉美东岸', c: '拉美', k: 'pod' },
  ],
  carriers: ['MAERSK', 'CMA', 'COSCO', 'MSC', 'ONE', 'HAPAG', 'EVERGREEN', 'OOCL', 'SITC', 'ZIM'].map(n => ({ n })),
  routes: ['欧地', '美加', '拉美', '中印红', '东南亚'].map(n => ({ n })),
};

export const demoCampaigns = [
  { id: 'campaign-eu-01', name: '欧洲进口商 12 月开发', status: 'running', autoSend: true, planRounds: 3, total: 86, pending: 33, queued: 12, sent: 41, replied: 7, bounced: 2, autoreply: 1, unsubscribed: 0, skipped: 0, touchesSent: 41, touchesPlanned: 86, queuedGroups: 4, createdAt: day(-6) },
  { id: 'campaign-nordic-02', name: '北欧货代首批触达', status: 'draft', autoSend: false, planRounds: 2, total: 24, pending: 24, queued: 0, sent: 0, replied: 0, bounced: 0, autoreply: 0, unsubscribed: 0, skipped: 0, touchesSent: 0, touchesPlanned: 48, queuedGroups: 0, createdAt: day(-2) },
  { id: 'campaign-latam-03', name: '拉美食品进口商跟进', status: 'done', autoSend: true, planRounds: 2, total: 42, pending: 0, queued: 0, sent: 42, replied: 9, bounced: 1, autoreply: 2, unsubscribed: 1, skipped: 0, touchesSent: 42, touchesPlanned: 84, queuedGroups: 0, createdAt: day(-18) },
];

export const demoCampaignDetail = (id: string) => {
  const campaign = demoCampaigns.find(item => item.id === id) ?? null;
  return {
    campaign,
    targets: demoContacts.slice(0, 6).map((contact, index) => ({ contactId: contact.contactId, name: [contact.firstName, contact.lastName].filter(Boolean).join(' '), email: contact.email ?? '', status: index < 2 ? 'sent' : index < 4 ? 'queued' : 'pending', round: index < 2 ? 2 : 1, nextTouchAt: index < 4 ? iso((index + 1) * HOUR) : null, lastSentAt: index < 2 ? iso(-(index + 1) * DAY) : null })),
    queue: [
      { id: 'group-1', companyName: 'Atlas Foods B.V.', recipientCount: 1, status: 'sent', error: null, sentAt: iso(-2 * HOUR), accountEmail: demoIdentity.email },
      { id: 'group-2', companyName: 'RheinCargo GmbH', recipientCount: 1, status: 'sending', error: null, sentAt: null, accountEmail: demoIdentity.email },
      { id: 'group-3', companyName: 'Hexa Retail France', recipientCount: 1, status: 'pending', error: null, sentAt: null, accountEmail: demoIdentity.email },
    ],
    raw: {
      accountPolicy: 'rotate' as const,
      accountIds: [1],
      schedule: { windowStartHour: 9, windowEndHour: 18 },
      autoSend: false,
      sendMode: 'individual' as const,
      touches: [
        { stage: 'f1', delayDays: 0, mode: 'individual', templateId: 1 },
        { stage: 'f2', delayDays: 3, mode: 'individual', templateId: 3 },
        { stage: 'f3', delayDays: 7, mode: 'individual', templateId: 4 },
      ],
    },
  };
};

export const demoTemplates = [
  { id: 1, name: '欧洲进口商首次联系', language: 'EN', category: 'direct', stage: 'initial', version: 3, subject: 'Reliable China–Europe ocean freight for {{company}}', body: 'Hi {{name}},\n\nI noticed {{company}} imports {{product}} into {{country}}. We run weekly consolidations from Shanghai and Ningbo to Rotterdam, Hamburg and Le Havre with stable space and 14-day free time.\n\nWould it be useful if I shared this week\'s rate sheet?\n\nBest regards,\nLin Xiao' },
  { id: 2, name: '海外代理合作', language: 'EN', category: 'peer', stage: 'initial', version: 2, subject: 'Agency cooperation – China export lanes', body: 'Hi {{name}},\n\nWe are a China-based forwarder covering Shanghai, Ningbo and Shenzhen. Your strength in {{country}} complements our export base. Could we exchange rate sheets and explore mutual agency support?\n\nBest regards,\nLin Xiao' },
  { id: 3, name: '报价跟进', language: 'EN', category: 'direct', stage: 'followup', version: 4, subject: 'Following up on {{pol}} – {{pod}} quotation', body: 'Hi {{name}},\n\nJust following up on the quotation for {{pol}} to {{pod}}. Space is still available for the next two sailings. If the rate works, I can hold equipment for you today.\n\nBest regards,\nLin Xiao' },
  { id: 4, name: '试单确认', language: 'EN', category: 'direct', stage: 'closing', version: 1, subject: 'Booking confirmation for your first shipment', body: 'Hi {{name}},\n\nThank you for confirming the trial shipment. I have reserved space and will send the booking confirmation within the hour. Please share the cargo readiness date so we can plan the gate-in.\n\nBest regards,\nLin Xiao' },
  { id: 5, name: '中文首次联系', language: 'CN', category: 'general', stage: 'initial', version: 2, subject: '上海/宁波出口海运合作', body: '您好 {{name}}，\n\n我们是位于上海的货代，主做中国到欧洲、地中海和拉美的海运整柜。看到贵司有相关进口需求，想先发一份近期运价供您参考。\n\n祝好，\n林晓' },
  { id: 6, name: '节假日前舱位提醒', language: 'EN', category: 'general', stage: 'followup', version: 1, subject: 'Space reminder before the holiday schedule', body: 'Hi {{name}},\n\nPlease note that carrier space tightens before the holiday. If you have shipments planned for the next three weeks, I recommend booking early. I can check the latest availability for you.\n\nBest regards,\nLin Xiao' },
];

const teamMembers = [
  { userId: 'demo-user-zhouyi', displayName: '周翊', email: 'zhou.yi@yonghe-demo.cn', role: 'leader' as const, joinedAt: day(-120) },
  { userId: demoIdentity.userId, displayName: demoIdentity.displayName, email: demoIdentity.email, role: 'member' as const, joinedAt: day(-90) },
  { userId: 'demo-user-chenke', displayName: '陈可', email: 'chen.ke@yonghe-demo.cn', role: 'member' as const, joinedAt: day(-70) },
  { userId: 'demo-user-zhaomin', displayName: '赵敏', email: 'zhao.min@yonghe-demo.cn', role: 'member' as const, joinedAt: day(-40) },
];

export const demoTeamContext = {
  team: { teamId: 'team-east-01', name: '华东销售一组', unitType: 'sales_team', parentTeamId: 'team-ops', parentTeamName: '海外代理运营中心', leaderUserId: 'demo-user-zhouyi', leaderName: '周翊', version: 4, createdAt: day(-150), members: teamMembers, memberCount: 4, canDissolve: false },
  managedTeams: [], incomingInvitations: [], outgoingInvitations: [], canCreate: true, canAdmin: false, isSuperAdmin: false, adminTeams: [],
  organization: { company: { unitId: 'company-milogin', kind: 'company', parentUnitId: null, name: 'Milogin', version: 1 }, visibleUnits: [] },
};

export const demoTeamDetail = { team: demoTeamContext.team, outgoingInvitations: [], children: [] };

export const demoTeamDirectory = {
  items: teamMembers.map(member => ({ userId: member.userId, displayName: member.displayName, email: member.email, teamId: 'team-east-01', teamName: '华东销售一组', manager: member.role === 'leader', presence: member.userId === demoIdentity.userId ? 'online' as const : 'offline' as const, unreadCount: member.userId === demoIdentity.userId ? 0 : 1 })),
};

export const demoLeadPlan: LeadPlan = {
  generatedAt: iso(-10 * 60_000), total: 13,
  buckets: [
    { key: 'reply', title: '待回复', hint: '客户已经回信，优先处理', action: 'reply', count: 3, items: [
      { contactId: 1, customerId: demoContacts[0]!.customerId, name: 'Marta Vos', company: 'Atlas Foods B.V.', email: 'marta.vos@atlasfoods.nl', country: 'Netherlands', reason: '等待确认 40HQ 价格与免箱期', lastFollowupAt: iso(-2 * HOUR) },
      { contactId: 5, customerId: demoContacts[4]!.customerId, name: 'Sophie Martin', company: 'Hexa Retail France', email: 'sophie.martin@hexaretail.fr', country: 'France', reason: '希望锁定首航次 2 个 40HQ', lastFollowupAt: iso(-2.5 * DAY) },
      { contactId: 8, customerId: demoContacts[7]!.customerId, name: 'Carlos Mendes', company: 'Atlantico Foods Ltda', email: 'carlos.mendes@atlanticofoods.br', country: 'Brazil', reason: '等待冷箱报价', lastFollowupAt: iso(-3.5 * DAY) },
    ] },
    { key: 'overdue', title: '逾期跟进', hint: '已过计划跟进时间', action: 'createTasks', count: 2, items: [
      { contactId: 4, customerId: demoContacts[3]!.customerId, name: 'Daniel Fischer', company: 'RheinCargo GmbH', email: 'd.fischer@rheincargo.de', country: 'Germany', reason: '试单确认已超过 2 天', dueAt: iso(-2 * DAY), lastFollowupAt: iso(-7 * DAY) },
      { contactId: 12, customerId: demoContacts[11]!.customerId, name: 'Emma Wilson', company: 'Northstar Imports Ltd', email: 'emma.wilson@northstarimports.co.uk', country: 'United Kingdom', reason: '清关时效需回访', dueAt: iso(-DAY), lastFollowupAt: iso(-6 * DAY) },
    ] },
    { key: 'never', title: '从未触达', hint: '已分配但还没有联系', action: 'createCampaign', count: 2, items: [
      { contactId: 6, customerId: demoContacts[5]!.customerId, name: 'Michael Brown', company: 'Pacific Crest Trading', email: 'michael.brown@pacificcrest.com', country: 'United States', reason: '分配 18 天，尚未发送开发信' },
      { contactId: 9, customerId: demoContacts[8]!.customerId, name: 'Yuki Tanaka', company: 'Sakura Trading Co.', email: 'yuki.tanaka@sakuratrading.jp', country: 'Japan', reason: '分配 21 天，尚未发送开发信' },
    ] },
    { key: 'stalled', title: '停滞线索', hint: '超过 7 天没有新进展', action: 'createTasks', count: 3, items: [
      { contactId: 3, customerId: demoContacts[2]!.customerId, name: 'Elena Rossi', company: 'Bluewave Logistics SRL', email: 'elena.rossi@bluewave.it', country: 'Italy', reason: '报价后 4 天无回复', lastFollowupAt: iso(-4 * DAY) },
      { contactId: 7, customerId: demoContacts[6]!.customerId, name: 'Aisha Rahman', company: 'Gulf Cargo Line LLC', email: 'aisha.rahman@gulfcargoline.ae', country: 'United Arab Emirates', reason: '等待船期反馈 5 天', lastFollowupAt: iso(-5 * DAY) },
      { contactId: 10, customerId: demoContacts[9]!.customerId, name: 'Priya Nair', company: 'Chennai Freight Solutions', email: 'priya.nair@chennaifreight.in', country: 'India', reason: '代理询价后 9 天无进展', lastFollowupAt: iso(-9 * DAY) },
    ] },
    { key: 'active', title: '推进中', hint: '近期有往来，继续推进', action: 'open', count: 3, items: [
      { contactId: 2, customerId: demoContacts[1]!.customerId, name: 'Jonas Berg', company: 'Nordic Freight AS', email: 'jonas.berg@nordicfreight.no', country: 'Norway', reason: '等待奥斯陆报价', lastFollowupAt: iso(-5 * HOUR) },
      { contactId: 5, customerId: demoContacts[4]!.customerId, name: 'Sophie Martin', company: 'Hexa Retail France', email: 'sophie.martin@hexaretail.fr', country: 'France', reason: '已确认周班服务', lastFollowupAt: iso(-2.5 * DAY) },
      { contactId: 12, customerId: demoContacts[11]!.customerId, name: 'Emma Wilson', company: 'Northstar Imports Ltd', email: 'emma.wilson@northstarimports.co.uk', country: 'United Kingdom', reason: '试单执行中', lastFollowupAt: iso(-6 * DAY) },
    ] },
  ],
};

export const demoPoolRows: LeadSourcePoolRow[] = [
  { comId: 'a1000000000000000000000000000001', companyName: 'Baltic Bridge Forwarding', country: 'Sweden', role: 'buyer', segment: 'overseas-agent', emails: ['ops@balticbridge.se'], phones: ['+46 8 555 1200'], address: 'Stockholm', website: 'balticbridge.se', source: 'tradesparq', lane: 'eu', shipments: 46, lastTradeDate: date(-20), seenCount: 5, firstSeenAt: day(-40), lastSeenAt: day(-1), duplicateCount: 0, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000002', companyName: 'Iberia Import Partners', country: 'Spain', role: 'buyer', segment: 'buyer', emails: ['purchasing@iberiaimport.es'], phones: ['+34 91 555 9011'], address: 'Madrid', website: 'iberiaimport.es', source: 'tradesparq', lane: 'eu', shipments: 88, lastTradeDate: date(-12), seenCount: 8, firstSeenAt: day(-60), lastSeenAt: day(-2), duplicateCount: 1, inCrm: true, inCandidates: false },
  { comId: 'a1000000000000000000000000000003', companyName: 'Adriatic Cargo Solutions', country: 'Croatia', role: 'buyer', segment: 'overseas-agent', emails: ['info@adriaticcargo.hr'], phones: ['+385 1 555 220'], address: 'Rijeka', website: 'adriaticcargo.hr', source: 'freightnet', lane: 'eu', shipments: 21, lastTradeDate: date(-34), seenCount: 3, firstSeenAt: day(-28), lastSeenAt: day(-3), duplicateCount: 0, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000004', companyName: 'Maple Leaf Logistics', country: 'Canada', role: 'buyer', segment: 'overseas-agent', emails: ['ocean@mapleleaf.ca'], phones: ['+1 604 555 0188'], address: 'Vancouver', website: 'mapleleaf.ca', source: 'tradesparq', lane: 'na', shipments: 62, lastTradeDate: date(-9), seenCount: 6, firstSeenAt: day(-50), lastSeenAt: day(-1), duplicateCount: 0, inCrm: false, inCandidates: true },
  { comId: 'a1000000000000000000000000000005', companyName: 'Andes Trade SPA', country: 'Chile', role: 'buyer', segment: 'buyer', emails: ['compras@andestrade.cl'], phones: ['+56 2 555 7700'], address: 'Santiago', website: 'andestrade.cl', source: 'tradesparq', lane: 'latam', shipments: 37, lastTradeDate: date(-25), seenCount: 4, firstSeenAt: day(-35), lastSeenAt: day(-4), duplicateCount: 1, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000006', companyName: 'Nile Delta Imports', country: 'Egypt', role: 'buyer', segment: 'buyer', emails: ['import@niledelta.eg'], phones: ['+20 2 555 1188'], address: 'Cairo', website: 'niledelta.eg', source: 'fiata', lane: 'af', shipments: 19, lastTradeDate: date(-45), seenCount: 2, firstSeenAt: day(-30), lastSeenAt: day(-6), duplicateCount: 0, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000007', companyName: 'Sunda Pacific Lines', country: 'Singapore', role: 'buyer', segment: 'overseas-agent', emails: ['agency@sundapacific.sg'], phones: ['+65 6555 2100'], address: 'Singapore', website: 'sundapacific.sg', source: 'freightnet', lane: 'sea', shipments: 54, lastTradeDate: date(-7), seenCount: 7, firstSeenAt: day(-55), lastSeenAt: day(-1), duplicateCount: 0, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000008', companyName: 'Korea Global Freight', country: 'South Korea', role: 'buyer', segment: 'overseas-agent', emails: ['pricing@koreaglobal.kr'], phones: ['+82 2 555 8800'], address: 'Busan', website: 'koreaglobal.kr', source: 'tradesparq', lane: 'sea', shipments: 73, lastTradeDate: date(-5), seenCount: 9, firstSeenAt: day(-80), lastSeenAt: day(-1), duplicateCount: 1, inCrm: true, inCandidates: false },
  { comId: 'a1000000000000000000000000000009', companyName: 'Cape Route Logistics', country: 'South Africa', role: 'buyer', segment: 'overseas-agent', emails: ['ops@caperoute.za'], phones: ['+27 21 555 3300'], address: 'Cape Town', website: 'caperoute.za', source: 'directory', lane: 'af', shipments: 28, lastTradeDate: date(-16), seenCount: 3, firstSeenAt: day(-25), lastSeenAt: day(-2), duplicateCount: 0, inCrm: false, inCandidates: false },
  { comId: 'a1000000000000000000000000000010', companyName: 'Gulf Horizon Trading', country: 'Saudi Arabia', role: 'buyer', segment: 'buyer', emails: ['logistics@gulfhorizon.sa'], phones: ['+966 11 555 4400'], address: 'Riyadh', website: 'gulfhorizon.sa', source: 'tradesparq', lane: 'bsi', shipments: 41, lastTradeDate: date(-30), seenCount: 5, firstSeenAt: day(-42), lastSeenAt: day(-3), duplicateCount: 0, inCrm: false, inCandidates: false },
];

export const demoPoolStats = { total: 128, withEmail: 112, duplicates: 18, inCrm: 21, inCandidates: 14 };

export const demoCandidates = demoPoolRows.slice(0, 5).map((row, index) => ({
  id: `cand-${index + 1}`, comId: row.comId, companyName: row.companyName, country: row.country, role: row.role,
  segment: row.segment, emails: row.emails, phones: row.phones, address: row.address,
  tradeSummary: { shipments: row.shipments, lastImport: row.lastTradeDate, source: row.source },
  status: 'new', createdAt: day(-(index + 2)), updatedAt: day(-(index + 1)),
}));

const tradeHit = (name: string, country: string, count: number, id: string) => ({ comId: id, name, count });

export const demoTradeHits = [
  tradeHit('Baltic Bridge Forwarding', 'SE', 46, 'b1000000000000000000000000000001'),
  tradeHit('Iberia Import Partners', 'ES', 88, 'b1000000000000000000000000000002'),
  tradeHit('Adriatic Cargo Solutions', 'HR', 21, 'b1000000000000000000000000000003'),
  tradeHit('Maple Leaf Logistics', 'CA', 62, 'b1000000000000000000000000000004'),
  tradeHit('Andes Trade SPA', 'CL', 37, 'b1000000000000000000000000000005'),
  tradeHit('Nile Delta Imports', 'EG', 19, 'b1000000000000000000000000000006'),
  tradeHit('Sunda Pacific Lines', 'SG', 54, 'b1000000000000000000000000000007'),
  tradeHit('Cape Route Logistics', 'ZA', 28, 'b1000000000000000000000000000009'),
];

export const demoTradeCompanyInfo = (comId: string) => {
  const hit = demoTradeHits.find(item => item.comId === comId) ?? demoTradeHits[0]!;
  const country = hit.name.includes('Iberia') ? 'Spain' : hit.name.includes('Maple') ? 'Canada' : hit.name.includes('Andes') ? 'Chile' : hit.name.includes('Nile') ? 'Egypt' : hit.name.includes('Sunda') ? 'Singapore' : hit.name.includes('Cape') ? 'South Africa' : hit.name.includes('Adriatic') ? 'Croatia' : 'Sweden';
  const city = country === 'Spain' ? 'Madrid' : country === 'Canada' ? 'Vancouver' : country === 'Chile' ? 'Santiago' : country === 'Egypt' ? 'Cairo' : country === 'Singapore' ? 'Singapore' : country === 'South Africa' ? 'Cape Town' : country === 'Croatia' ? 'Rijeka' : 'Stockholm';
  return { comId, name: hit.name, emails: [`${hit.name.toLowerCase().replace(/[^a-z]+/g, '.')}@demo-mail.com`], phones: ['+1 555 0100'], address: '88 Harbor Road, Suite 12', country, city: [city], postalCode: ['111 22'] };
};

export const demoTradeRecords = demoTradeHits.slice(0, 5).map((hit, index) => ({ id: `record-${index}`, date: date(-(index + 3) * 7), buyer: hit.name, buyerId: hit.comId, buyerIsLog: true, buyerIsNvl: false, supplier: 'Shanghai Yuanhe International', supplierId: 'supplier-1', supplierIsLog: false, supplierIsNvl: false, origCountry: 'CN', origPort: 'Shanghai', destCountry: hit.name.includes('Iberia') ? 'ES' : 'SE', destPort: hit.name.includes('Iberia') ? 'Valencia' : 'Gothenburg', weight: 18500 + index * 1200, quantity: 720, quantityUnit: 'CTN', teu: 2, containerNo: 'MSKU1234567', carrier: index % 2 ? 'MAERSK' : 'CMA', vessel: 'DEMO VESSEL', voyage: '012E', transType: 'FCL', product: 'Household goods', dataSource: 'USIB' }));

export const demoAssignments = [
  { requestId: 'assign-1', groupId: 'assign-group-1', contactId: 1, customerId: demoContacts[0]!.customerId, version: 1, contactName: 'Marta Vos', email: 'marta.vos@atlasfoods.nl', companyName: 'Atlas Foods B.V.', targetUserId: demoIdentity.userId, targetName: demoIdentity.displayName, actorId: 'demo-user-zhouyi', actorName: '周翊', supervisorUserIds: ['demo-user-zhouyi'], sourceOrgUnitId: 'team-ops', sourceOrgUnitName: '海外代理运营中心', previousTargetUserId: null, transferActorId: null, transferRequestedAt: null, status: 'pending', createdAt: iso(-6 * HOUR), expiresAt: day(6), decidedAt: null, canAccept: true, canReject: true, canCancel: false, canTransfer: false },
  { requestId: 'assign-2', groupId: 'assign-group-1', contactId: 5, customerId: demoContacts[4]!.customerId, version: 1, contactName: 'Sophie Martin', email: 'sophie.martin@hexaretail.fr', companyName: 'Hexa Retail France', targetUserId: demoIdentity.userId, targetName: demoIdentity.displayName, actorId: 'demo-user-zhouyi', actorName: '周翊', supervisorUserIds: ['demo-user-zhouyi'], sourceOrgUnitId: 'team-ops', sourceOrgUnitName: '海外代理运营中心', previousTargetUserId: null, transferActorId: null, transferRequestedAt: null, status: 'pending', createdAt: iso(-6 * HOUR), expiresAt: day(6), decidedAt: null, canAccept: true, canReject: true, canCancel: false, canTransfer: false },
];

export const demoAssignmentGroups = [
  { groupId: 'assign-group-1', total: 2, pending: 2, accepted: 0, rejected: 0, cancelled: 0, expired: 0, pendingTransfer: 0, actorName: '周翊', targetName: demoIdentity.displayName, createdAt: iso(-6 * HOUR), contactNames: ['Marta Vos', 'Sophie Martin'], companyNames: ['Atlas Foods B.V.', 'Hexa Retail France'], canAcceptAll: true, canRejectAll: true, canCancelAll: false },
];

export const demoAccountProfile = { userId: demoIdentity.userId, displayName: demoIdentity.displayName, avatarId: 'avatar-04', bio: '专注欧洲与拉美航线的海外代理开发。', growth: null };

export const demoSettings = {
  general: { closeAction: 'tray', autoLaunch: false, onboarding: 'done' },
  sendQuota: { dailyLimit: 200, firstSendAt: iso(-4 * HOUR), sentToday: 37 },
  inbox: { retentionMaxMb: 512 },
  fromName: demoIdentity.displayName,
  rates: { url: 'http://127.0.0.1:8795' },
  send: { timeWindowEnabled: true, startHour: 9, endHour: 18, groupSize: 20, groupDelayMinSeconds: 30, groupDelayMaxSeconds: 90 },
};

export const demoSearchData = (query: string) => {
  const q = query.trim().toLowerCase();
  const contactHits = demoContacts.filter(contact => [contact.companyName, contact.firstName, contact.lastName, contact.email, contact.country].some(value => (value ?? '').toLowerCase().includes(q))).slice(0, 10).map(contact => ({ dataSource: 'center' as const, customerId: contact.customerId, kind: 'contact' as const, sourceId: contact.contactId, contactId: contact.contactId, title: `${contact.firstName ?? ''} ${contact.lastName ?? ''}`.trim() || contact.companyName, snippet: `${contact.companyName} · ${contact.email ?? ''} · ${contact.country ?? ''}` }));
  const emailHits = demoInboxItems.filter(item => [item.subject, item.fromName, item.fromEmail, item.bodyPreview].some(value => (value ?? '').toLowerCase().includes(q))).slice(0, 10).map(item => ({ kind: 'email' as const, sourceId: item.id, contactId: item.matchedContactId, title: item.subject ?? '(无主题)', snippet: `${item.fromName ?? item.fromEmail} · ${item.bodyPreview ?? ''}` }));
  return { success: true, data: { email: emailHits, note: [], contact: contactHits, truncated: false } };
};
