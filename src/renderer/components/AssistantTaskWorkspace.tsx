import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckOutlined, ClockCircleOutlined, DeleteOutlined, FileDoneOutlined, GlobalOutlined, InboxOutlined, MailOutlined, PartitionOutlined, ReloadOutlined, RightOutlined, RobotOutlined, RocketOutlined, SearchOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Input, Popconfirm, Tooltip } from 'antd';
import type { AssistantReminder, AssistantReminderFacts, AssistantReminderKind } from '../../shared/assistant';
import type { InboxQuoteCandidate, InboxQuoteCard } from '../../shared/inbox';
import { SEND_RATE_LIMITS } from '../../shared/send-rate';
import { CampaignTasks } from '../pages/campaigns/CampaignTasks';
import { buildMailBodyDocument } from '../lib/mail-body-document';
import { invalidateMailBody, loadMailBody, peekMailBody } from '../lib/mail-body-cache';
import './AssistantTaskWorkspace.css';

export type ReminderKind = AssistantReminderKind;

const KIND_META: Record<ReminderKind, { label: string; short: string; action: string; icon: typeof MailOutlined; iconClass: string }> = {
  mail: { label: '客户回复', short: '回复', action: '去回复', icon: MailOutlined, iconClass: 'text-teal-600' },
  quote: { label: '报价确认', short: '报价', action: '打开邮件', icon: FileDoneOutlined, iconClass: 'text-amber-600' },
  task: { label: '到期待办', short: '待办', action: '查看待办', icon: UnorderedListOutlined, iconClass: 'text-sky-600' },
  followup: { label: '发信建议', short: '建议', action: '配置发信', icon: ClockCircleOutlined, iconClass: 'text-slate-500' },
};

function displayMailExcerpt(value: string): string {
  return value
    .replace(/\[cid:[^\]]+\]/gi, ' ')
    .replace(/<\/?mailto:[^>]+>/gi, '')
    .replace(/<\/?https?:\/\/[^>]+>/gi, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function RateSourceImage({ name }: { name: string }) {
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setImage(null);
    setError(null);
    void window.api.invoke('rates:image', name).then((result: unknown) => {
      if (!active) return;
      const response = result as { ok?: boolean; data?: string; error?: string } | null;
      if (response?.ok && response.data) setImage(response.data);
      else setError(response?.error || '来源图片读取失败');
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : '来源图片读取失败');
    });
    return () => { active = false; };
  }, [name]);
  if (error) return <span className="assistant-quote-rate-source-missing">{error}</span>;
  if (!image) return <span className="assistant-quote-rate-source-loading">正在读取来源图片…</span>;
  return <img className="assistant-quote-rate-source-image" src={image} alt="运价来源图片" />;
}

function RateSourceDetails({ candidate }: { candidate: InboxQuoteCandidate }) {
  const [open, setOpen] = useState(false);
  return <details className="assistant-quote-rate-detail" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>来源详情</summary>
    <dl>
      <div><dt>来源</dt><dd>{candidate.sourceGroup || '群聊台账'}</dd></div>
      <div><dt>发送人</dt><dd>{candidate.sender || '—'}</dd></div>
      <div><dt>消息时间</dt><dd>{quoteDateLabel(candidate.msgTime || candidate.sourceUpdatedAt)}</dd></div>
      <div><dt>状态</dt><dd>{candidate.status || '当前生效'}</dd></div>
      <div className="is-wide"><dt>原文</dt><dd className="assistant-quote-rate-source-text">{candidate.messageText || '该运价未返回原文摘录'}</dd></div>
      <div className="is-wide"><dt>来源图片</dt><dd>
        {open && candidate.imageName ? <RateSourceImage name={candidate.imageName} /> : candidate.imageName ? <span className="assistant-quote-rate-source-loading">展开后读取来源图片</span> : <span className="assistant-quote-rate-source-missing">该运价未返回来源图片</span>}
      </dd></div>
      {candidate.note && <div className="is-wide"><dt>备注</dt><dd>{candidate.note}</dd></div>}
    </dl>
  </details>;
}

const QUOTE_STATE_LABEL: Record<InboxQuoteCard['state'], string> = {
  analyzing: '正在整理',
  fields_pending: '待补充运输信息',
  querying: '正在查询',
  ready: '候选运价',
  rate_missing: '暂无可用运价',
  failed: '查询失败',
  unmatched: '联系人未匹配',
  stale: '需要重新查询',
};

const QUOTE_FIELDS = [
  { key: 'pol', label: '起运港', placeholder: '例如 Shanghai' },
  { key: 'pod', label: '目的港', placeholder: '例如 Hamburg' },
  { key: 'containerTypes', label: '柜型', placeholder: '例如 40HQ' },
  { key: 'carrierPreference', label: '船司', placeholder: '例如 Maersk' },
  { key: 'commodity', label: '品名', placeholder: '货物名称' },
  { key: 'quantity', label: '数量', placeholder: '件数或票数' },
  { key: 'weight', label: '重量', placeholder: '例如 18 CBM' },
  { key: 'incoterm', label: '贸易条款', placeholder: '例如 FOB' },
  { key: 'targetPrice', label: '目标价', placeholder: '客户目标价' },
  { key: 'validity', label: '有效期', placeholder: '例如 本月内' },
] as const;

const QUOTE_PRIMARY_FIELD_COUNT = 4;
type QuoteFieldKey = typeof QUOTE_FIELDS[number]['key'];
type QuoteFieldValues = Record<QuoteFieldKey, string>;

const QUOTE_FIELD_BY_LABEL = new Map<string, QuoteFieldKey>([
  ['起运港', 'pol'], ['目的港', 'pod'], ['柜型', 'containerTypes'], ['数量', 'quantity'],
  ['船司', 'carrierPreference'], ['船司偏好', 'carrierPreference'],
  ['品名', 'commodity'], ['重量', 'weight'], ['贸易条款', 'incoterm'], ['目标价', 'targetPrice'],
  ['有效期', 'validity'],
]);

function quoteFieldRaw(card: InboxQuoteCard | null, key: QuoteFieldKey): string {
  const raw = card?.fields[key] as { value?: unknown } | undefined;
  if (typeof raw?.value === 'string') return raw.value;
  return Array.isArray(raw?.value) ? raw.value.map(String).join(', ') : '';
}

function quoteFieldValues(facts: AssistantReminderFacts | undefined, card: InboxQuoteCard | null = null): QuoteFieldValues {
  const values = Object.fromEntries(QUOTE_FIELDS.map(field => [field.key, ''])) as QuoteFieldValues;
  for (const field of QUOTE_FIELDS) {
    const fromCard = quoteFieldRaw(card, field.key);
    if (fromCard) { values[field.key] = fromCard; continue; }
    const fromSummary = facts?.fieldSummary?.find(item => QUOTE_FIELD_BY_LABEL.get(item.label) === field.key)?.value;
    if (fromSummary) values[field.key] = fromSummary;
  }
  values.pol ||= facts?.pol || '';
  values.pod ||= facts?.pod || '';
  values.containerTypes ||= facts?.containerType || '';
  values.carrierPreference ||= facts?.carrier || '';
  return values;
}

function quoteCandidateFromFact(candidate: NonNullable<AssistantReminderFacts['candidates']>[number]): InboxQuoteCandidate {
  return {
    ...candidate,
    etd: null,
    validFrom: null,
    sourceUpdatedAt: null,
    evidence: [],
  };
}

function quoteCandidatePrice(candidate: InboxQuoteCandidate): string {
  return candidate.price == null ? '议价' : `${candidate.currency || 'USD'} ${candidate.price.toLocaleString('en-US')}`;
}

function quoteDateLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : value;
}

export function reminderKind(item: AssistantReminder): ReminderKind {
  if (item.kind) return item.kind;
  if (item.target.startsWith('inbox:')) return 'mail';
  if (item.target === 'team_review') return 'quote';
  if (item.title.startsWith('跟进停了') || item.title.startsWith('开发任务')) return 'followup';
  return 'task';
}

function money(price?: number | null, currency?: string | null): string {
  return price == null ? '' : `${currency || 'USD'} ${price}`;
}

const MINUTES_PER_HOUR = 60;

function durationLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  const total = Math.max(1, Math.ceil(minutes));
  const hours = Math.floor(total / MINUTES_PER_HOUR);
  const rest = total % MINUTES_PER_HOUR;
  if (!hours) return `${rest}分钟`;
  return rest ? `${hours}小时${rest}分` : `${hours}小时`;
}

function followupTiming(plan?: AssistantReminderFacts['plan']) {
  const recipients = Math.max(0, plan?.recipients ?? 0);
  const pacing = {
    jitterMinSeconds: plan?.pacing?.jitterMinSeconds ?? SEND_RATE_LIMITS.jitterMinSeconds,
    jitterMaxSeconds: plan?.pacing?.jitterMaxSeconds ?? SEND_RATE_LIMITS.jitterMaxSeconds,
    minimumAverageIntervalSeconds: plan?.pacing?.minimumAverageIntervalSeconds ?? SEND_RATE_LIMITS.minimumAverageIntervalSeconds,
    globalHourlyHard: plan?.pacing?.globalHourlyHard ?? SEND_RATE_LIMITS.globalHourlyHard,
    accountHourly: plan?.pacing?.accountHourly ?? SEND_RATE_LIMITS.accountHourly,
    domainHourly: plan?.pacing?.domainHourly ?? SEND_RATE_LIMITS.domainHourly,
  };
  if (!recipients) return { pacing, global: '—', account: '—' };
  const intervalMinutes = recipients * pacing.minimumAverageIntervalSeconds / MINUTES_PER_HOUR;
  const globalMinutes = Math.max(intervalMinutes, recipients / pacing.globalHourlyHard * MINUTES_PER_HOUR);
  const accountMinutes = Math.max(globalMinutes, recipients / pacing.accountHourly * MINUTES_PER_HOUR);
  return { pacing, global: durationLabel(globalMinutes), account: durationLabel(accountMinutes) };
}

function lane(facts?: AssistantReminderFacts): string {
  return [facts?.pol, facts?.pod].filter(Boolean).join(' -> ');
}

function startOfToday(now = Date.now()): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 事项在真实时间上属于哪天：到期已过或隔天才收到的都算逾期，其余算今天。 */
function overdueOf(item: AssistantReminder, now = Date.now()): boolean {
  if (reminderKind(item) === 'followup') return true;
  const due = item.facts?.dueAt ? Date.parse(item.facts.dueAt) : NaN;
  if (Number.isFinite(due)) return due < now;
  const received = item.facts?.receivedAt ? Date.parse(item.facts.receivedAt) : NaN;
  if (Number.isFinite(received)) return received < startOfToday(now);
  return item.priority === 1;
}

function dayLabel(now = Date.now()): string {
  return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }).format(now);
}

function timeKey(item: AssistantReminder): number {
  const value = Date.parse(item.facts?.dueAt || item.facts?.receivedAt || '');
  return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
}

/** 中心待办、停滞客户是一次进入多条记录的汇总入口，不是单条事项。 */
function isBundle(item: AssistantReminder): boolean {
  const kind = reminderKind(item);
  return item.facts?.messageId == null && (kind === 'task' || kind === 'followup');
}

const FILTERS: Array<{ value: 'all' | ReminderKind; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'mail', label: '回复' },
  { value: 'quote', label: '报价' },
  { value: 'task', label: '待办' },
  { value: 'followup', label: '开发' },
];

function queueTitle(item: AssistantReminder, kind: ReminderKind): string {
  const facts = item.facts;
  if (kind === 'mail') return facts?.subject || item.title.replace(/^客户在等回复：/, '');
  if (kind === 'quote') return lane(facts) || item.title;
  return item.title;
}

function queueSummary(item: AssistantReminder, kind: ReminderKind): string {
  const facts = item.facts;
  if (kind === 'mail') return [facts?.customerName, facts?.senderEmail].filter(Boolean).join(' · ') || item.detail;
  if (kind === 'quote') {
    return [facts?.customerName, money(facts?.price, facts?.currency)].filter(Boolean).join(' · ') || item.detail;
  }
  return item.detail;
}

function queueMeta(item: AssistantReminder, kind: ReminderKind): string {
  const facts = item.facts;
  if (kind === 'mail' || kind === 'quote') {
    if (kind === 'quote' && facts?.validTo) return `有效期 ${facts.validTo}`;
    if (facts?.waitedHours == null) return '';
    return facts.waitedHours < 24 ? `等 ${facts.waitedHours} 小时` : `等 ${Math.floor(facts.waitedHours / 24)} 天`;
  }
  if (kind === 'task') {
    const due = facts?.dueAt ? Date.parse(facts.dueAt) : NaN;
    if (Number.isFinite(due) && due < Date.now()) return '已逾期';
    if (Number.isFinite(due)) return `今天 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(due)} 到期`;
    return `${facts?.total ?? facts?.items?.length ?? 0} 项`;
  }
  return facts?.maxDays != null ? `停了 ${facts.maxDays} 天` : `${facts?.total ?? 0} 个联系人`;
}

function QueueRow({ item, selected, done, onSelect, onComplete, onDelete }: {
  item: AssistantReminder; selected: boolean; done: boolean; onSelect: () => void; onComplete: () => void; onDelete: () => void;
}) {
  const kind = reminderKind(item);
  const meta = KIND_META[kind];
  const Icon = meta.icon;
  const completable = item.facts?.followupId != null || (item.facts?.messageId != null && (kind === 'mail' || kind === 'task'));
  const time = queueMeta(item, kind);
  return <div data-task-row className={`assistant-row group ${selected ? 'is-selected' : ''} ${done ? 'is-done' : ''}`}>
    {completable
      ? <button type="button" role="checkbox" aria-checked={done} aria-label={`完成 ${queueTitle(item, kind)}`}
        title="标记为已处理"
        onClick={event => { event.stopPropagation(); onComplete(); }}
        className={`assistant-row-check ${done ? 'is-checked' : ''}`}>
        <CheckOutlined className="text-[9px]" />
      </button>
      : <span className={`assistant-row-icon tone-${kind}`}><Icon className="text-[12px]" /></span>}
    <button type="button" onClick={onSelect} aria-current={selected ? 'true' : undefined} className="assistant-row-main">
      <span className="assistant-row-title-line">
        <strong title={queueTitle(item, kind)}>{queueTitle(item, kind)}</strong>
        <span className={`assistant-kind-tag tone-${kind}`}>{meta.short}</span>
        {time && <span className="assistant-row-time">{time}</span>}
      </span>
      <span className="assistant-row-sub">{item.facts?.lastAction || queueSummary(item, kind)}</span>
    </button>
    <button type="button" aria-label={`删除 ${queueTitle(item, kind)}`} title="删除，不再跟进"
      onClick={event => { event.stopPropagation(); onDelete(); }}
      className="assistant-row-delete">
      <DeleteOutlined className="text-[12px]" />
    </button>
  </div>;
}

function BundleRow({ item, selected, onSelect, onDelete }: { item: AssistantReminder; selected: boolean; onSelect: () => void; onDelete: () => void }) {
  const kind = reminderKind(item);
  const meta = KIND_META[kind];
  const Icon = meta.icon;
  const total = item.facts?.total ?? item.facts?.items?.length ?? 0;
  return <div className={`assistant-bundle group ${selected ? 'is-selected' : ''}`}>
    <button type="button" onClick={onSelect} aria-current={selected ? 'true' : undefined} className="assistant-bundle-main">
    <span className={`assistant-row-icon tone-${kind}`}><Icon className="text-[12px]" /></span>
    <span className="assistant-bundle-copy">
      <strong>{kind === 'followup' ? '发信建议' : '待办到期'}</strong>
      <small>{item.detail}</small>
    </span>
    <span className="assistant-count">{total} {kind === 'followup' ? '个联系人' : '项'}</span>
    <RightOutlined className="flex-none text-[10px] text-gray-300" />
    </button>
    <button type="button" aria-label={`删除 ${item.title}`} title="删除，不再跟进"
      onClick={event => { event.stopPropagation(); onDelete(); }}
      className="assistant-row-delete">
      <DeleteOutlined className="text-[12px]" />
    </button>
  </div>;
}

function DetailField({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return <div className="min-w-0">
    <div className="text-[12px] text-gray-400">{label}</div>
    <div className="mt-0.5 truncate text-[13px] text-gray-700">{value}</div>
  </div>;
}

function MailDetail({ item }: { item: AssistantReminder }) {
  const facts = item.facts;
  return <div className="flex flex-col gap-4">
    <div className="grid grid-cols-3 gap-3 border-b border-gray-100 pb-4">
      <DetailField label="客户邮箱" value={facts?.senderEmail || '未识别'} />
      <DetailField label="已等待" value={facts?.waitedHours != null ? (facts.waitedHours < 24 ? `${facts.waitedHours} 小时` : `${Math.floor(facts.waitedHours / 24)} 天`) : '未知'} />
      <DetailField label="最后动作" value={facts?.lastAction} />
    </div>
    <section>
      <h3 className="text-[12px] text-gray-400">要点</h3>
      <p className="mt-1.5 whitespace-pre-line text-[13px] leading-6 text-gray-700">{facts?.analysis || item.detail}</p>
    </section>
    {facts?.mailExcerpt && <section className="border-t border-gray-100 pt-4">
      <h3 className="text-[12px] text-gray-400">邮件</h3>
      <p className="assistant-detail-mail-excerpt mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-6 text-gray-700">{displayMailExcerpt(facts.mailExcerpt)}</p>
    </section>}
  </div>;
}

function QuoteDetail({ item, onSelectCandidate, onOpenMail }: {
  item: AssistantReminder;
  onSelectCandidate?: (candidateId: string) => void | Promise<boolean> | boolean;
  onOpenMail?: () => void;
}) {
  const facts = item.facts;
  const messageId = facts?.messageId ?? null;
  const [fieldValues, setFieldValues] = useState<QuoteFieldValues>(() => quoteFieldValues(facts));
  const [quoteCard, setQuoteCard] = useState<InboxQuoteCard | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(facts?.selectedCandidateId ?? null);
  const [body, setBody] = useState<string | null>(null);
  const [bodyLoading, setBodyLoading] = useState(false);
  const [bodyError, setBodyError] = useState<string | null>(null);
  const [bodyRetry, setBodyRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const bodyRequestId = useRef(0);
  const missingCoreFields = !fieldValues.pol || !fieldValues.pod || !fieldValues.containerTypes;

  useEffect(() => {
    const requestId = ++bodyRequestId.current;
    let active = true;
    setBodyError(null);
    if (!messageId) {
      setBody(null);
      setBodyLoading(false);
      return () => { active = false; };
    }
    const cached = peekMailBody(messageId);
    if (cached.hit) {
      setBody(null);
      setBody(cached.data ?? null);
      setBodyError(cached.error ?? null);
      setBodyLoading(false);
      return () => { active = false; };
    }
    setBody(null);
    setBodyLoading(true);
    void loadMailBody(messageId).then(result => {
      if (!active || requestId !== bodyRequestId.current) return;
      if (!result.ok) {
        setBodyError(result.error);
        return;
      }
      setBody(result.data);
    }).finally(() => {
      if (active && requestId === bodyRequestId.current) setBodyLoading(false);
    });
    return () => { active = false; };
  }, [messageId, bodyRetry]);

  useEffect(() => {
    if (!messageId) return;
    let active = true;
    setActionError(null);
    if (missingCoreFields) setRepairing(true);
    void window.api.invoke('inbox:quoteAnalyze', messageId).then((result: unknown) => {
      if (!active) return;
      const response = result as { success?: boolean; data?: InboxQuoteCard; error?: string } | null;
      if (!response?.success || !response.data) {
        if (response?.error) setActionError(`报价信息更新失败：${response.error}`);
        return;
      }
      setQuoteCard(response.data);
      setFieldValues(quoteFieldValues(facts, response.data));
      setSelectedCandidateId(response.data.selectedCandidate?.id ?? null);
    }).catch((error: unknown) => {
      if (active) setActionError(`报价读取失败：${error instanceof Error ? error.message : '请稍后重试'}`);
    }).finally(() => {
      if (!active) return;
      setRepairing(false);
    });
    return () => { active = false; };
  }, [messageId]);

  const bodyDocument = useMemo(() => buildMailBodyDocument(body), [body]);
  const candidates = useMemo(
    () => quoteCard?.candidates ?? (facts?.candidates ?? []).map(quoteCandidateFromFact),
    [facts?.candidates, quoteCard?.candidates],
  );
  const selectedCandidate = candidates.find(candidate => candidate.id === selectedCandidateId) ?? null;
  const state = quoteCard?.state ?? ((fieldValues.pol && fieldValues.pod) ? 'ready' : 'fields_pending');
  const stateLabel = QUOTE_STATE_LABEL[state];
  const sourceCount = (kind: string, pattern: RegExp) => candidates.filter(candidate =>
    candidate.sourceKind ? candidate.sourceKind === kind : pattern.test(candidate.sourceGroup || ''),
  ).length;
  const companyCount = sourceCount('company', /公司|内询/i);
  const realtimeCount = sourceCount('realtime', /船司|实时|线上/i);
  const spotCount = sourceCount('spot', /现舱|spot/i);
  const ledgerCount = candidates.filter(candidate => !candidate.sourceKind || ['rates', 'space'].includes(candidate.sourceKind)).length;
  const statusByKey = new Map((quoteCard?.sourceStatus ?? []).map(status => [status.key, status]));
  const sourceState = (keys: string[], fallbackCount: number) => {
    const statuses = keys.map(key => statusByKey.get(key)).filter((status): status is NonNullable<typeof status> => !!status);
    if (!statuses.length) return { checked: fallbackCount > 0, text: fallbackCount > 0 ? `已查 ${fallbackCount}` : '未接入', tone: fallbackCount > 0 ? 'is-checked' : '' };
    const ok = statuses.filter(status => status.status === 'ok');
    const count = ok.reduce((total, status) => total + (status.count || 0), 0);
    if (ok.length) return { checked: true, text: `已查 ${count}`, tone: 'is-checked' };
    const status = statuses.find(item => item.status !== 'skipped') ?? statuses[0]!;
    const skipped = status.message?.includes('完整查价能力') ? '未接入' : '条件不足';
    const text = status.status === 'pending' ? '查询中' : status.status === 'skipped' ? skipped : status.status === 'timeout' ? '超时' : '失败';
    return { checked: false, text, tone: `is-${status.status}` };
  };
  const ledgerState = sourceState(['rates', 'space'], ledgerCount);
  const companyState = sourceState(['company'], companyCount);
  const realtimeState = sourceState(['realtime'], realtimeCount);
  const spotState = sourceState(['spot'], spotCount);
  const sourceMessage = (key: string) => {
    const keys = key === 'ledger' ? ['rates', 'space'] : [key];
    return keys.map(value => statusByKey.get(value)?.message).filter((value): value is string => !!value).join('；') || undefined;
  };
  const rateSources = [
    { key: 'ledger', label: '群聊台账', count: ledgerCount, ...ledgerState },
    { key: 'company', label: '公司内询', count: companyCount, ...companyState },
    { key: 'realtime', label: '船司线上', count: realtimeCount, ...realtimeState },
    { key: 'spot', label: '现舱', count: spotCount, ...spotState },
  ] as const;

  const invokeQuote = async <T,>(channel: string, input: unknown): Promise<T | null> => {
    setBusy(true);
    setActionError(null);
    try {
      const result = await window.api.invoke(channel, input) as { success?: boolean; data?: T; error?: string } | null;
      if (!result?.success) {
        setActionError(result?.error || '操作暂不可用');
        return null;
      }
      return result.data ?? null;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '操作暂不可用');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const requery = async () => {
    if (!messageId) return;
    const fields: Record<string, string | string[]> = {};
    for (const field of QUOTE_FIELDS) {
      fields[field.key] = field.key === 'containerTypes'
        ? (fieldValues[field.key].trim() ? [fieldValues[field.key].trim()] : [])
        : fieldValues[field.key].trim();
    }
    const updated = await invokeQuote<InboxQuoteCard>('inbox:quoteRequery', { messageId, fields });
    if (!updated) return;
    setQuoteCard(updated);
    setFieldValues(quoteFieldValues(facts, updated));
    setSelectedCandidateId(updated.selectedCandidate?.id ?? null);
  };

  const selectCandidate = async (candidate: InboxQuoteCandidate) => {
    if (!onSelectCandidate || busy || repairing) return;
    setBusy(true);
    setActionError(null);
    try {
      const selected = await Promise.resolve(onSelectCandidate(candidate.id));
      if (!selected) {
        setActionError('报价选择失败，请重试');
        return;
      }
      setSelectedCandidateId(candidate.id);
      setFieldValues(current => ({
        ...current,
        pol: candidate.pol || current.pol,
        pod: candidate.pod || current.pod,
        containerTypes: candidate.containerType || current.containerTypes,
      }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '报价选择失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return <div className="assistant-quote-workspace">
    <section className="assistant-quote-source" aria-label="询价原文与分析">
      <form className="assistant-quote-fields" onSubmit={event => { event.preventDefault(); void requery(); }}>
        <div className="assistant-quote-section-head">
          <strong>运输信息</strong>
          <span>{repairing ? '重新识别中' : stateLabel}</span>
          {facts?.analysis && <p title={facts.analysis}>{facts.analysis}</p>}
        </div>
        <div className="assistant-quote-field-grid assistant-quote-field-grid--primary">
          {QUOTE_FIELDS.slice(0, QUOTE_PRIMARY_FIELD_COUNT).map(field => <label key={field.key}>
            <span>{field.label}</span>
            <Input size="small" value={fieldValues[field.key]} placeholder={field.placeholder}
              onChange={event => setFieldValues(current => ({ ...current, [field.key]: event.target.value }))} />
          </label>)}
        </div>
        <details className="assistant-quote-extra-fields">
          <summary>更多运输信息 <span>{QUOTE_FIELDS.length - QUOTE_PRIMARY_FIELD_COUNT} 项</span></summary>
          <div className="assistant-quote-field-grid">
            {QUOTE_FIELDS.slice(QUOTE_PRIMARY_FIELD_COUNT).map(field => <label key={field.key}>
              <span>{field.label}</span>
              <Input size="small" value={fieldValues[field.key]} placeholder={field.placeholder}
                onChange={event => setFieldValues(current => ({ ...current, [field.key]: event.target.value }))} />
            </label>)}
          </div>
        </details>
        <div className="assistant-quote-field-actions">
          {actionError
            ? <span role="alert">{actionError}</span>
            : quoteCard?.followUp
              ? <span className="assistant-quote-followup-note">跟进已安排 · {quoteDateLabel(quoteCard.followUp.dueAt)}</span>
              : quoteCard?.error
                ? <span role="status" title={quoteCard.error}>{quoteCard.error}</span>
                : null}
          <button type="submit" className="assistant-btn primary" disabled={busy || repairing || !messageId || !fieldValues.pol.trim() || !fieldValues.pod.trim()}
            title="先用 Agent 解析运输要求，再调用 Navigator 标准查价接口">
            <ReloadOutlined className={busy ? 'is-spinning' : ''} /> {busy ? '解析并查价中…' : 'Agent 解析并查价'}
          </button>
        </div>
      </form>

      <section className="assistant-quote-mail" aria-label="邮件原文">
        <header className="assistant-quote-mail-head">
          <div>
            <strong>{facts?.subject || item.title}</strong>
            <span>{[facts?.customerName, facts?.customerEmail || facts?.senderEmail].filter(Boolean).join(' · ') || '客户来信'}</span>
          </div>
          <time>{quoteDateLabel(facts?.receivedAt)}</time>
          {onOpenMail && <button type="button" className="assistant-quote-open-mail" onClick={onOpenMail}>打开原邮件</button>}
        </header>
        <div className="assistant-quote-mail-body">
          {bodyDocument ? <iframe className="assistant-quote-mail-frame" title={`邮件原文：${facts?.subject || item.title}`}
            sandbox="allow-scripts" srcDoc={bodyDocument} />
            : <div className="assistant-quote-mail-fallback">
                <p className="whitespace-pre-wrap break-words">{facts?.mailExcerpt ? displayMailExcerpt(facts.mailExcerpt) : (bodyLoading ? '正在读取完整正文…' : '暂无已缓存的邮件正文')}</p>
                {bodyLoading && facts?.mailExcerpt && <div className="assistant-quote-mail-status">正在读取完整正文…</div>}
                {bodyError && <div className="assistant-quote-mail-error">
                  <span>{bodyError}</span>
                  <button type="button" onClick={() => {
                    if (messageId) invalidateMailBody(messageId);
                    setBodyRetry(value => value + 1);
                  }}>重试</button>
                </div>}
              </div>}
        </div>
      </section>
    </section>

    <section className="assistant-quote-navigator" aria-label="Navigator 运价候选">
      <header className="assistant-quote-nav-head">
        <div>
          <GlobalOutlined />
          <strong>公司运价</strong>
          <span>{candidates.length} 条</span>
        </div>
        <span className="assistant-quote-nav-source">Navigator</span>
      </header>
      <div className="assistant-quote-source-status" aria-label="运价来源查询状态">
        {rateSources.map(source => <Tooltip key={source.key} title={sourceMessage(source.key)} placement="top">
          <span className={source.tone} aria-label={`${source.label}：${sourceMessage(source.key) || source.text}`}>
            <i aria-hidden="true" />
            <b>{source.label}</b>
            <em>{source.text}</em>
          </span>
        </Tooltip>)}
      </div>
      <div className="assistant-quote-rate-head" aria-hidden="true">
        <span /><span>承运人</span><span>起运 / 目的</span><span>柜型</span><span>ETD</span><span>有效期</span><span>海运价</span>
      </div>
      <div className="assistant-quote-rate-list">
        {candidates.map(candidate => {
          const selected = candidate.id === selectedCandidateId;
          return <article key={candidate.id} className={`assistant-quote-rate-card${selected ? ' is-selected' : ''}`}>
            <button type="button" aria-pressed={selected}
              aria-label={`${candidate.carrier || '未标船司'} ${quoteCandidatePrice(candidate)} ${candidate.pol || ''} 到 ${candidate.pod || ''}`}
              className={`assistant-quote-rate-row${selected ? ' is-selected' : ''}`}
              disabled={busy || repairing || selected} onClick={() => void selectCandidate(candidate)}>
              <span className="assistant-quote-rate-choice">{selected ? <CheckOutlined /> : null}</span>
              <strong>{candidate.carrier || '待确认'}</strong>
              <span className="assistant-quote-rate-lane">
                <b>{candidate.pol || '起运港待确认'}</b>
                <b>{candidate.pod || '目的港待确认'}</b>
              </span>
              <span className="assistant-quote-rate-container" data-label="柜型">{candidate.containerType || '—'}</span>
              <span className="assistant-quote-rate-etd" data-label="ETD">{quoteDateLabel(candidate.etd)}</span>
              <span className="assistant-quote-rate-validity" data-label="有效期">{quoteDateLabel(candidate.validTo)}</span>
              <b className="assistant-quote-rate-price">{quoteCandidatePrice(candidate)}</b>
            </button>
            <RateSourceDetails candidate={candidate} />
          </article>;
        })}
        {!candidates.length && <div className="assistant-quote-rate-empty">
          {state === 'querying' || busy ? '正在查找匹配运价…' : '核对左侧运输信息后查价'}
        </div>}
      </div>
    </section>
  </div>;
}

function BatchDetail({ item, onOpenTarget, onConfigureDevelopmentTask }: {
  item: AssistantReminder;
  onOpenTarget?: (target: string) => void;
  onConfigureDevelopmentTask?: (item: AssistantReminder) => void;
}) {
  const items = item.facts?.items ?? [];
  if (!items.length) return <p className="text-[12px] text-gray-400">{item.detail}</p>;
  if (reminderKind(item) === 'followup') {
    const facts = item.facts;
    const plan = facts?.plan;
    const distribution = facts?.distribution;
    const samples = items.slice(0, 6);
    const timing = followupTiming(plan);
    const distributionLine = (label: string, values?: Array<{ label: string; count: number }>) => values?.length
      ? <div className="assistant-followup-distribution-row">
          <span>{label}</span>
          <p>{values.slice(0, 5).map(value => `${value.label} ${value.count}`).join(' · ')}</p>
        </div>
      : null;
    return <div className="assistant-followup">
      <section className="assistant-followup-overview">
        <div className="assistant-followup-volume">
          <span>可发送</span>
          <strong>{plan?.recipients ?? 0}<small>个客户</small></strong>
        </div>
        <div className="assistant-followup-overview-copy">
          <p><strong>{facts?.total ?? items.length} 个联系人</strong><span>最久 {facts?.maxDays ?? 0} 天未推进</span></p>
          <div className="assistant-followup-policy" aria-label="发送策略">
            <span>{plan?.channel || '邮件'}</span>
            <span>{plan?.language ? `语言 ${plan.language}` : '按客户语言'}</span>
            <span>{plan?.stage || '重启跟进'}</span>
          </div>
        </div>
      </section>

      <section className="assistant-followup-pacing" aria-label="发送节奏">
        <div className="assistant-followup-section-head">
          <h3>发送节奏</h3>
          <span>首轮 {plan?.recipients ?? 0} 个客户</span>
        </div>
        <dl className="assistant-followup-pacing-grid">
          <div>
            <dt>发送抖动</dt>
            <dd>{timing.pacing.jitterMinSeconds}–{timing.pacing.jitterMaxSeconds} 秒</dd>
            <p>逐封随机</p>
          </div>
          <div>
            <dt>间隔时间</dt>
            <dd>平均 {timing.pacing.minimumAverageIntervalSeconds} 秒</dd>
            <p>模拟人工节奏</p>
          </div>
          <div>
            <dt>速率上限</dt>
            <dd>{timing.pacing.globalHourlyHard} 封/小时</dd>
            <p>全局硬限制</p>
          </div>
          <div>
            <dt>首轮耗时</dt>
            <dd>{timing.account}</dd>
            <p>按单账号</p>
          </div>
        </dl>
        <p className="assistant-followup-pacing-note">
          全局最快 {timing.global}；单账号 {timing.pacing.accountHourly} 封/小时、单域名 {timing.pacing.domainHourly} 封/小时后自动顺延。
        </p>
      </section>

      <section className="assistant-followup-reason">
        <h3>{item.source === 'ai' ? 'AI 判断依据' : '判断依据'}</h3>
        <ul>
          {(facts?.decisionBasis ?? [item.detail]).slice(0, 3).map(text => <li key={text}><span />{text}</li>)}
        </ul>
      </section>

      <details className="assistant-followup-samples group">
        <summary>
          <span>分布与客户样本</span>
          <RightOutlined />
        </summary>
        <div className="assistant-followup-distribution">
          {distributionLine('国家', distribution?.countries)}
          {distributionLine('语言', distribution?.languages)}
          {distributionLine('开发方式', distribution?.methods)}
        </div>
        <div className="assistant-followup-sample-list">
          {samples.map(entry => <button key={entry.id} type="button" onClick={() => onOpenTarget?.(entry.target)}
            className="assistant-followup-sample-row">
            <span>
              <strong>{entry.title}</strong>
              <small>{entry.detail}</small>
            </span>
            {entry.meta && <em>{entry.meta}</em>}
            <RightOutlined />
          </button>)}
        </div>
      </details>
    </div>;
  }
  return <div className="divide-y divide-gray-100 border-y border-gray-100">
    {items.map(entry => <button key={entry.id} type="button" onClick={() => onOpenTarget?.(entry.target)}
      className="group flex w-full items-center gap-3 py-3 text-left">
      <span className="min-w-0 flex-1">
        <strong className="block truncate text-[12.5px] font-medium text-gray-700">{entry.title}</strong>
        <small className="mt-0.5 block truncate text-[12px] text-gray-400">{entry.detail}</small>
      </span>
      {entry.meta && <span className="flex-none text-[12px] text-amber-600">{entry.meta}</span>}
      <RightOutlined className="flex-none text-[10px] text-gray-300 group-hover:text-teal-600" />
    </button>)}
  </div>;
}

function EmptyDetail() {
  return <div className="assistant-empty">
    <InboxOutlined />
    <span className="text-[12px]">选择一条任务查看详情</span>
  </div>;
}

export function AssistantTaskWorkspace({ items, busy, initialSelection, activeDevelopmentTask, agentPanel, onAutoDev, onLeadPlan, onCampaignCreate, onCampaignEdit, onConfigureDevelopmentTask, onOpen, onDismiss, onOpenTarget, onSelectCandidate, onComplete, onDelete, onSelectionChange }: {
  items: readonly AssistantReminder[];
  busy?: boolean;
  initialSelection?: string | null;
  activeDevelopmentTask?: { id: string; name: string; status: string; total: number; planRounds: number } | null;
  agentPanel?: ReactNode;
  onAutoDev?: () => void;
  onLeadPlan?: () => void;
  onCampaignCreate?: () => void;
  onCampaignEdit?: (id: string) => void;
  onConfigureDevelopmentTask?: (item: AssistantReminder) => void;
  onOpen: (item: AssistantReminder) => void;
  onDismiss: (item: AssistantReminder) => void;
  onOpenTarget: (target: string, item?: AssistantReminder) => void;
  onSelectCandidate: (item: AssistantReminder, candidateId: string) => void | Promise<boolean> | boolean;
  onComplete: (item: AssistantReminder) => void;
  onDelete: (item: AssistantReminder) => void;
  onSelectionChange?: (item: AssistantReminder | null) => void;
}) {
  const [filter, setFilter] = useState<'all' | ReminderKind>('all');
  const [keyword, setKeyword] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(() =>
    typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1381px)').matches,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const selectedMessageIdRef = useRef<number | null>(null);
  const appliedInitialSelection = useRef<string | null>(null);
  const selectReminder = (item: AssistantReminder | null) => {
    selectedIdRef.current = item?.reminderId ?? null;
    selectedMessageIdRef.current = item?.facts?.messageId ?? null;
    setSelectedId(item?.reminderId ?? null);
    setSelectedMessageId(item?.facts?.messageId ?? null);
    onSelectionChange?.(item);
  };
  const [doneIds, setDoneIds] = useState<string[]>([]);
  const [developmentView, setDevelopmentView] = useState(false);
  const allRows = useMemo(() => {
    const seen = new Set<string>();
    return items.filter(item => {
      const key = item.facts?.messageId != null ? `message:${item.facts.messageId}` : `reminder:${item.reminderId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [items]);
  useEffect(() => {
    if (!initialSelection || appliedInitialSelection.current === initialSelection) return;
    const target = allRows.find(item => item.reminderId === initialSelection
      || (initialSelection === 'followup' && reminderKind(item) === 'followup')
      || (initialSelection === 'task' && reminderKind(item) === 'task'));
    if (target) {
      appliedInitialSelection.current = initialSelection;
      selectReminder(target);
    }
  }, [allRows, initialSelection]);
  const counts = useMemo(() => {
    const base = { all: allRows.length, mail: 0, quote: 0, task: 0, followup: 0 };
    for (const item of allRows) base[reminderKind(item)] += 1;
    if (activeDevelopmentTask) { base.all += 1; base.followup += 1; }
    return base;
  }, [activeDevelopmentTask, allRows]);
  const visible = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    const scope = filter === 'all' ? allRows : allRows.filter(item => reminderKind(item) === filter);
    return scope.filter(item => {
      if (!text) return true;
      return `${item.title} ${item.detail} ${item.facts?.customerName ?? ''} ${item.facts?.subject ?? ''} ${item.facts?.senderEmail ?? ''}`.toLowerCase().includes(text);
    });
  }, [allRows, filter, keyword]);
  const groups = useMemo(() => {
    const order = (left: AssistantReminder, right: AssistantReminder) =>
      left.priority - right.priority || timeKey(left) - timeKey(right);
    const singles = visible.filter(item => !isBundle(item));
    const overdue = singles.filter(item => overdueOf(item)).sort(order);
    const today = singles.filter(item => !overdueOf(item)).sort(order);
    return [
      { key: 'overdue', label: '逾期未处理', items: overdue },
      { key: 'today', label: '今天', items: today },
    ].filter(group => group.items.length > 0);
  }, [visible]);
  const developmentFocus = useMemo(() => allRows.find(item => reminderKind(item) === 'followup' && item.target === 'assistant:followup') ?? null, [allRows]);
  const bundles = useMemo(() => visible.filter(isBundle).sort((left, right) => Number(right === developmentFocus) - Number(left === developmentFocus)), [developmentFocus, visible]);
  const overdueTotal = useMemo(() => allRows.filter(item => overdueOf(item)).length, [allRows]);
  const ordered = [...bundles, ...groups.flatMap(group => group.items)];
  const firstReminderId = ordered[0]?.reminderId ?? null;
  useEffect(() => {
    const currentId = selectedIdRef.current;
    const currentMessageId = selectedMessageIdRef.current;
    const byId = currentId ? ordered.find(item => item.reminderId === currentId) : null;
    if (byId) return;
    if (currentMessageId != null) {
      const byMessage = ordered.find(item => item.facts?.messageId === currentMessageId);
      if (byMessage) {
        selectReminder(byMessage);
        return;
      }
    }
    if (firstReminderId) selectReminder(ordered[0] ?? null);
  }, [firstReminderId, ordered]);
  const showActiveDevelopment = (filter === 'all' || filter === 'followup')
    && (!keyword.trim() || `${activeDevelopmentTask?.name ?? ''} 开发任务`.toLowerCase().includes(keyword.trim().toLowerCase()));
  useEffect(() => {
    if (activeDevelopmentTask && allRows.length === 0 && filter !== 'followup') setDevelopmentView(true);
  }, [activeDevelopmentTask, allRows.length, filter]);
  const selected = ordered.find(item => item.reminderId === selectedId)
    ?? (selectedMessageId != null ? ordered.find(item => item.facts?.messageId === selectedMessageId) : null)
    ?? ordered[0] ?? null;
  const kind = selected ? reminderKind(selected) : null;
  const meta = kind ? KIND_META[kind] : null;
  const Icon = meta?.icon;
  const canFinish = selected?.facts?.followupId != null || (selected?.facts?.messageId != null && (kind === 'mail' || kind === 'task'));
  const complete = (item: AssistantReminder) => {
    if (doneIds.includes(item.reminderId)) return;
    setDoneIds(current => [...current, item.reminderId]);
    onComplete(item);
  };
  const detailTitle = selected ? (kind === 'mail' ? selected.facts?.subject || selected.title
    : kind === 'quote' ? [lane(selected.facts), selected.facts?.containerType].filter(Boolean).join(' · ') || selected.title
      : selected.title) : '';
  const detailSubtitle = selected ? (kind === 'mail'
    ? selected.facts?.customerName || selected.detail
    : kind === 'quote'
      ? [selected.facts?.customerName, selected.facts?.carrier, money(selected.facts?.price, selected.facts?.currency)].filter(Boolean).join(' · ') || selected.detail
      : selected.detail) : '';

  return <div className="assistant-workbench">
    <div className="assistant-workspace-filter-row">
      <div className="assistant-filter-bar" role="tablist" aria-label="任务分类">
        {FILTERS.map(option => {
          const active = filter === option.value;
          return <button key={option.value} type="button" role="tab" aria-selected={active}
            onClick={() => { setFilter(option.value); setDevelopmentView(false); }}
            className={active ? 'is-active' : ''}>
            {option.label}
            <span className="ml-1 tabular-nums">{counts[option.value]}</span>
          </button>;
        })}
      </div>
      <span className="assistant-workspace-date">{dayLabel()}</span>
      {agentPanel && <button type="button" className={`assistant-agent-toggle ${agentOpen ? 'is-active' : ''}`}
        aria-expanded={agentOpen} title="销售助手" onClick={() => setAgentOpen(open => !open)}>
        <RobotOutlined /><span>助手</span>
      </button>}
    </div>
    <div className={`assistant-split${agentPanel ? ` has-agent${agentOpen ? ' agent-open' : ''}` : ''}`}>
    <aside className="assistant-pane" aria-label="任务队列">
      <div className="assistant-queue-head">
        <div className="assistant-queue-heading">
          <h2>待处理 {counts.all}</h2>
          <span className="assistant-queue-date">{dayLabel()}</span>
          {onLeadPlan && <button type="button" aria-label="线索编排" title="线索编排"
            onClick={onLeadPlan}
            className="assistant-icon-button">
            <PartitionOutlined className="text-[12px]" />
          </button>}
          {onAutoDev && <button type="button" aria-label="自动开发信" title="自动开发信"
            onClick={onAutoDev}
            className="assistant-icon-button">
            <MailOutlined className="text-[12px]" />
          </button>}
          <button type="button" aria-label="搜索事项" aria-pressed={searchOpen} onClick={() => setSearchOpen(open => !open)}
            className={`assistant-icon-button ${searchOpen ? 'is-active' : ''}`}>
            <SearchOutlined className="text-[12px]" />
          </button>
        </div>
      </div>
      {searchOpen && <div className="assistant-search">
        <Input size="small" autoFocus allowClear prefix={<SearchOutlined className="text-gray-300" />} placeholder="搜索事项" value={keyword} onChange={event => setKeyword(event.target.value)} />
      </div>}
      <div className="assistant-queue-scroll">
        {visible.length === 0 && !showActiveDevelopment ? <div className="px-4 py-10 text-center text-[12px] text-gray-400">{items.length ? '没有匹配的事项' : '今天没有待处理事项'}</div>
          : <>
          {showActiveDevelopment && <section className="assistant-development-section" aria-label="开发任务">
            <button type="button" onClick={() => { setDevelopmentView(true); selectReminder(null); }}
              aria-label={`开发任务 ${activeDevelopmentTask?.name ?? ''}`}
              className={`assistant-development-entry ${developmentView ? 'is-selected' : ''} ${activeDevelopmentTask?.status === 'running' ? 'is-active' : ''}`}>
              <span className="assistant-development-icon"><RocketOutlined /></span>
              <span className="assistant-development-copy">
                <strong>{activeDevelopmentTask?.name ?? '开发任务'}</strong>
                <small>{activeDevelopmentTask ? `${activeDevelopmentTask.total} 位联系人 · ${activeDevelopmentTask.planRounds} 轮` : '暂无进行中的任务'}</small>
              </span>
              <span className="assistant-development-state">
                <i />
                {activeDevelopmentTask?.status === 'running' ? '发送中' : activeDevelopmentTask?.status === 'paused' ? '已暂停' : activeDevelopmentTask ? '待开始' : '空闲'}
              </span>
              <RightOutlined className="assistant-development-arrow" />
            </button>
          </section>}
          {bundles.length > 0 && <section aria-label="待办与跟进">
            <div className="assistant-section-label">
              <span>待办与跟进</span>
            </div>
            <div>
              {bundles.map(item => <BundleRow key={item.reminderId} item={item}
                selected={selected?.reminderId === item.reminderId}
                onSelect={() => { setDevelopmentView(false); selectReminder(item); }}
                onDelete={() => onDelete(item)} />)}
            </div>
          </section>}
          {groups.map(group => <section key={group.key} aria-label={group.label}>
            <div className="assistant-section-label">
              {group.key === 'overdue' && <span className="dot" />}
              <span className={group.key === 'overdue' ? 'text-red-700' : ''}>{group.label}</span>
              <b>{group.items.length}</b>
            </div>
            <div>
              {group.items.map(item => <QueueRow key={item.reminderId} item={item}
                selected={selected?.reminderId === item.reminderId}
                done={doneIds.includes(item.reminderId)}
                onSelect={() => { setDevelopmentView(false); selectReminder(item); }}
                onComplete={() => complete(item)}
                onDelete={() => onDelete(item)} />)}
            </div>
          </section>)}
          </>}
      </div>
    </aside>
    <section className="assistant-pane assistant-pane--detail" aria-label="任务详情">
      {developmentView && onCampaignCreate && onCampaignEdit
        ? <div className="assistant-detail-body"><CampaignTasks onCreate={onCampaignCreate} onEdit={onCampaignEdit} /></div>
        : !selected || !meta || !Icon ? <EmptyDetail /> : <>
        {kind !== 'quote' && <header className="assistant-detail-head">
          <div className="assistant-detail-title">
            <div className="assistant-detail-eyebrow">
              <span className={`assistant-kind-tag tone-${kind}`}>{meta.label}</span>
              {queueMeta(selected, reminderKind(selected)) && <><span className="text-gray-300">·</span><span className="tabular-nums">{queueMeta(selected, reminderKind(selected))}</span></>}
              {busy && <span className="text-teal-600">整理中</span>}
            </div>
            <h2>{detailTitle}</h2>
            <p>{detailSubtitle}</p>
          </div>
          <div className="assistant-detail-actions">
            <Popconfirm
              title={selected.facts?.followupId != null ? '删除后完成这条跟进，不再显示' : selected.facts?.messageId != null ? '删除后不再跟进这封邮件，并清除它的标签' : '不再显示这条待办'}
              okText="删除" cancelText="取消" onConfirm={() => onDelete(selected)}>
              <button type="button" className="assistant-btn ghost">
                删除
              </button>
            </Popconfirm>
            {canFinish && <button type="button" onClick={() => complete(selected)} disabled={doneIds.includes(selected.reminderId)}
              className="assistant-btn ghost">
              {doneIds.includes(selected.reminderId) ? '已标记完成' : '标记完成'}
            </button>}
            {kind === 'followup' && (onConfigureDevelopmentTask || onLeadPlan) && <button type="button" onClick={() => onConfigureDevelopmentTask ? onConfigureDevelopmentTask(selected) : onLeadPlan?.()}
              className="assistant-btn primary">
              配置发信任务
            </button>}
            {kind !== 'followup' && <button type="button" onClick={() => kind === 'task' ? onOpenTarget(selected.target, selected) : onOpen(selected)}
              className="assistant-btn primary">
              {meta.action}
            </button>}
          </div>
        </header>}
        <div className={`assistant-detail-body${kind === 'quote' ? ' assistant-detail-body--quote' : kind === 'followup' ? ' assistant-detail-body--batch' : ''}`}>
          {kind === 'mail' ? <MailDetail item={selected} />
            : kind === 'quote' ? <QuoteDetail key={selected.reminderId} item={selected} onSelectCandidate={candidateId => onSelectCandidate(selected, candidateId)} onOpenMail={() => onOpen(selected)} />
              : <BatchDetail item={selected} onOpenTarget={onOpenTarget} onConfigureDevelopmentTask={onConfigureDevelopmentTask} />}
        </div>
        {(kind === 'quote' || !selected.reminderId.startsWith('queue:')) && <div className={`assistant-detail-foot${kind === 'quote' ? ' assistant-detail-foot--quote' : ''}`}>
          {!selected.reminderId.startsWith('queue:') && <button type="button" onClick={() => onDismiss(selected)} className="assistant-btn ghost">稍后</button>}
          {kind === 'quote' && <div className="assistant-detail-foot-actions">
            <Popconfirm
              title={selected.facts?.messageId != null ? '删除后不再跟进这封邮件，并清除它的标签' : '不再显示这条待办'}
              okText="删除" cancelText="取消" onConfirm={() => onDelete(selected)}>
              <Tooltip title="删除">
                <button type="button" className="assistant-icon-action" aria-label="删除">
                  <DeleteOutlined />
                </button>
              </Tooltip>
            </Popconfirm>
            <Tooltip title="打开邮件">
              <button type="button" className="assistant-icon-action" aria-label="打开邮件" onClick={() => onOpen(selected)}>
                <MailOutlined />
              </button>
            </Tooltip>
          </div>}
        </div>}
      </>}
    </section>
    {agentPanel && <aside className="assistant-pane assistant-pane--agent" aria-label="销售助手">{agentPanel}</aside>}
    </div>
  </div>;
}
