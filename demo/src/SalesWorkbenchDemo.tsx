import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  FileText,
  Files,
  Home,
  Inbox,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  PanelRightOpen,
  Search,
  Send,
  Settings,
  Sparkles,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import './SalesWorkbenchDemo.css';

type TaskKind = 'quote' | 'message' | 'followup' | 'risk' | 'rule';
type TaskStatus = 'open' | 'waiting' | 'done';
type FilterKey = 'all' | 'quote' | 'message' | 'followup' | 'rule' | 'done';

interface RateOption {
  id: string;
  carrier: string;
  etd: string;
  validity: string;
  transit: string;
  price: number;
  currency: string;
}

interface WorkTask {
  id: string;
  kind: TaskKind;
  channel: 'email' | 'dingtalk' | 'system';
  status: TaskStatus;
  title: string;
  customer: string;
  route: string;
  summary: string;
  reason: string;
  evidence: string;
  emailSubject: string;
  emailTime: string;
  draft: string;
  rates?: RateOption[];
}

interface ChatMessage {
  id: string;
  role: 'assistant' | 'user';
  text: string;
}

const TASKS: WorkTask[] = [
  {
    id: 'livorno-quote',
    kind: 'quote',
    channel: 'email',
    status: 'open',
    title: '回复 Livorno 40HQ 询价',
    customer: 'Mediterranea Logistics',
    route: '宁波 → Livorno',
    summary: '客户询问 40HQ 运价，货好日为 12 月 20 日。',
    reason: '邮件已明确起运港、目的港、柜型和货好时间，可以直接进入报价。',
    evidence: 'Please advise your best rate for 1x40HQ Ningbo to Livorno. Cargo ready around Dec 20. We need the sailing before Christmas.',
    emailSubject: 'Rate request / Ningbo - Livorno / 40HQ',
    emailTime: '8 分钟前',
    draft: 'Hi Marco,\n\nPlease find our best options for 1x40HQ Ningbo to Livorno:\n\n- Maersk: USD 2,180, ETD Dec 24, valid through Dec 23\n- CMA CGM: USD 2,050, ETD Dec 26, valid through Dec 24\n\nRates include ocean freight and standard surcharges. Please confirm cargo ready date so we can secure space.\n\nBest regards,\nJinying',
    rates: [
      { id: 'maersk', carrier: 'Maersk', etd: '12 月 24 日', validity: '至 12 月 23 日', transit: '29 天', price: 2180, currency: 'USD' },
      { id: 'cma', carrier: 'CMA CGM', etd: '12 月 26 日', validity: '至 12 月 24 日', transit: '31 天', price: 2050, currency: 'USD' },
    ],
  },
  {
    id: 'barcelona-quote',
    kind: 'quote',
    channel: 'email',
    status: 'open',
    title: '确认 Barcelona 改港报价',
    customer: 'Nova Trans Iberia',
    route: '上海 → Barcelona',
    summary: '客户把目的港从 Valencia 改为 Barcelona，需要重新确认价格。',
    reason: '原报价目的港已经变化，直接沿用会让报价失真。',
    evidence: 'Please requote the same 2x40HQ shipment but discharge at Barcelona instead of Valencia.',
    emailSubject: 'Re: Shanghai to Valencia booking',
    emailTime: '23 分钟前',
    draft: 'Hi Elena,\n\nWe have checked the revised destination. I will confirm the Barcelona rate and sailing options shortly.\n\nBest regards,\nJinying',
    rates: [
      { id: 'one', carrier: 'ONE', etd: '12 月 25 日', validity: '至 12 月 23 日', transit: '30 天', price: 2410, currency: 'USD' },
      { id: 'msc', carrier: 'MSC', etd: '12 月 28 日', validity: '至 12 月 24 日', transit: '32 天', price: 2320, currency: 'USD' },
    ],
  },
  {
    id: 'booking-confirm',
    kind: 'message',
    channel: 'email',
    status: 'open',
    title: '确认 Sea Lion 订舱日期',
    customer: 'Bluewater Trading',
    route: '青岛 → Antwerp',
    summary: '船司要求今天确认截关和装船日期。',
    reason: '客户尚未回复最终货好时间，继续等待会错过本水船。',
    evidence: 'The carrier needs our final confirmation today. If cargo is not ready by Dec 19, we should move to the next sailing.',
    emailSubject: 'Booking confirmation required today',
    emailTime: '41 分钟前',
    draft: 'Hi Daniel,\n\nCould you confirm whether cargo will be ready by December 19? The carrier needs our final booking confirmation today to keep the current sailing.\n\nBest regards,\nJinying',
  },
  {
    id: 'hamburg-followup',
    kind: 'followup',
    channel: 'email',
    status: 'open',
    title: '回访 Hamburg 客户',
    customer: 'Nordlicht Handel',
    route: '宁波 → Hamburg',
    summary: '客户上次询价后没有回复，今天适合补一次简短跟进。',
    reason: '上次报价仍在有效期内，且客户本周有相同航线出货记录。',
    evidence: 'Previous quotation was opened three times. The customer has another 40HQ shipment mentioned in the latest signature.',
    emailSubject: 'Following up on your Ningbo - Hamburg shipment',
    emailTime: '今天 09:15',
    draft: 'Hi Anna,\n\nJust following up on the Ningbo to Hamburg quotation shared earlier this week. We still have space available for the upcoming sailing. Would you like me to hold a slot?\n\nBest regards,\nJinying',
  },
  {
    id: 'lyon-risk',
    kind: 'risk',
    channel: 'email',
    status: 'open',
    title: 'Lyon 客户 7 天未回复',
    customer: 'Rhone Freight',
    route: '深圳 → Le Havre',
    summary: '报价发送后客户连续打开三次，但没有回复。',
    reason: '客户仍在关注邮件，建议改用更短的确认问题，而不是再次发送完整报价。',
    evidence: 'Email opened 3 times in the last 48 hours. No reply. Previous best contact time: Tuesday morning.',
    emailSubject: 'Quick check on Shenzhen - Le Havre',
    emailTime: '7 天前',
    draft: 'Hi Luc,\n\nWould the current sailing still work for your shipment? I can hold space until tomorrow if you are still reviewing the option.\n\nBest regards,\nJinying',
  },
  {
    id: 'dingtalk-leo',
    kind: 'message',
    channel: 'dingtalk',
    status: 'open',
    title: '回复 Leo 的钉钉询价',
    customer: '中欧客户群 · Leo',
    route: '上海 → Koper',
    summary: 'Leo 在客户群询问下周船期，并点名要你确认。',
    reason: '消息直接 @ 你，且包含起运港、目的港和 40HQ 柜型。',
    evidence: '@Jinying 上海到 Koper 下周还有 40HQ 吗？客户货已经备好了，最好周二前开船。',
    emailSubject: '钉钉群 · 中欧客户群',
    emailTime: '3 分钟前',
    draft: 'Leo，下周上海到 Koper 目前有 40HQ 舱位。我正在核对周二前开船的船期和价格，确认后马上发你。',
  },
  {
    id: 'dingtalk-rule',
    kind: 'rule',
    channel: 'system',
    status: 'open',
    title: '完善钉钉群黑名单规则',
    customer: '消息规则',
    route: '自动归档与免打扰',
    summary: '识别广告群和重复报价机器人，避免它们进入今日工作。',
    reason: '过去 7 天有 126 条营销消息生成了无效待办。',
    evidence: '条件：群名包含“推广/报价资源”，或同一发送人一天内重复发送相同广告 5 次。处理：不生成待办，自动归档 30 天。',
    emailSubject: '规则草案 · 营销消息自动归档',
    emailTime: '今天 09:30',
    draft: '规则草案',
  },
  {
    id: 'santos-done',
    kind: 'message',
    channel: 'email',
    status: 'done',
    title: 'Santos 报价已发送',
    customer: 'Atlantico Cargo',
    route: '上海 → Santos',
    summary: '回复已发送，等待客户确认货好时间。',
    reason: '报价与船期已经由用户确认并发送。',
    evidence: 'Reply sent at 10:42. Delivery confirmed.',
    emailSubject: 'Shanghai to Santos / 40HQ rate',
    emailTime: '今天 10:42',
    draft: 'Reply sent.',
  },
];

const KIND_LABEL: Record<TaskKind, string> = {
  quote: '询价',
  message: '消息',
  followup: '跟进',
  risk: '风险',
  rule: '规则',
};

const KIND_ICON: Record<TaskKind, LucideIcon> = {
  quote: FileText,
  message: Inbox,
  followup: Clock3,
  risk: CircleAlert,
  rule: Settings,
};

const STATUS_LABEL: Record<TaskStatus, string> = {
  open: '待处理',
  waiting: '等待回复',
  done: '已完成',
};

const NAV_ITEMS: Array<{ label: string; icon: LucideIcon }> = [
  { label: '今日工作', icon: Home },
  { label: '邮件', icon: Mail },
  { label: '客户', icon: Users },
  { label: '素材', icon: Files },
  { label: '发送', icon: Send },
];

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'quote', label: '询价' },
  { key: 'message', label: '消息' },
  { key: 'followup', label: '跟进' },
  { key: 'rule', label: '规则' },
  { key: 'done', label: '已完成' },
];

function taskMatchesFilter(task: WorkTask, filter: FilterKey): boolean {
  if (filter === 'all') return task.status !== 'done';
  if (filter === 'done') return task.status === 'done';
  return task.status !== 'done' && task.kind === filter;
}

function initialMessages(task: WorkTask): ChatMessage[] {
  if (task.kind === 'quote' && task.rates?.length) {
    return [
      { id: `${task.id}-a1`, role: 'assistant', text: `我已核对原邮件和 Navigator。${task.route} 40HQ 有两档可报价，较快的船期是 ${task.rates[0]!.carrier}。` },
      { id: `${task.id}-u1`, role: 'user', text: '优先用 12 月 24 日前能走的船，英文回复。' },
      { id: `${task.id}-a2`, role: 'assistant', text: `已选 ${task.rates[0]!.carrier}，${task.rates[0]!.currency} ${task.rates[0]!.price.toLocaleString('en-US')}，回复草稿已更新。` },
    ];
  }
  return [{ id: `${task.id}-a1`, role: 'assistant', text: task.summary }];
}

export function SalesWorkbenchDemo() {
  const [tasks, setTasks] = useState(TASKS);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [activeId, setActiveId] = useState(TASKS[0]!.id);
  const [chat, setChat] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialMessages(TASKS[0]!));
  const [selectedRateId, setSelectedRateId] = useState(TASKS[0]!.rates?.[0]?.id ?? null);
  const [draft, setDraft] = useState(TASKS[0]!.draft);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(() => window.matchMedia('(min-width: 1321px)').matches);
  const [toast, setToast] = useState<string | null>(null);
  const chatEnd = useRef<HTMLDivElement | null>(null);

  const activeTask = tasks.find(item => item.id === activeId) ?? tasks[0]!;
  const visibleTasks = useMemo(() => tasks.filter(item => taskMatchesFilter(item, filter)), [filter, tasks]);
  const openCount = tasks.filter(item => item.status !== 'done').length;
  const selectedRate = activeTask.rates?.find(item => item.id === selectedRateId) ?? activeTask.rates?.[0] ?? null;
  const isRuleTask = activeTask.kind === 'rule';
  const SourceIcon = activeTask.channel === 'dingtalk' ? MessageSquare : activeTask.channel === 'system' ? Settings : Mail;
  const sourceLabel = activeTask.channel === 'dingtalk' ? '钉钉消息' : activeTask.channel === 'system' ? '规则依据' : '客户来信';
  const suggestions = isRuleTask
    ? ['调整匹配条件', '预览受影响消息', '启用规则']
    : activeTask.channel === 'dingtalk'
      ? ['生成智能回复', '查看群内历史', '加入黑名单规则']
      : ['为什么这样推荐？', '换一档价格', '调整英文语气'];

  useEffect(() => {
    setMessages(initialMessages(activeTask));
    setSelectedRateId(activeTask.rates?.[0]?.id ?? null);
    setDraft(activeTask.draft);
    setSent(activeTask.status === 'done');
  }, [activeTask.id]);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [messages, chatBusy]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function changeFilter(next: FilterKey) {
    setFilter(next);
    const items = tasks.filter(item => taskMatchesFilter(item, next));
    if (items.length && !items.some(item => item.id === activeId)) setActiveId(items[0]!.id);
  }

  function sendAssistantMessage(text: string, options: { userVisible?: boolean } = {}) {
    const trimmed = text.trim();
    if (!trimmed || chatBusy) return;
    const userVisible = options.userVisible ?? true;
    if (userVisible) {
      setMessages(current => [...current, { id: `u-${Date.now()}`, role: 'user', text: trimmed }]);
    }
    setChat('');
    setChatBusy(true);
    window.setTimeout(() => {
      let response = '我已记录这条要求，并同步到当前任务。';
      if (/第二|CMA|2,?050/i.test(trimmed) && activeTask.rates?.[1]) {
        const rate = activeTask.rates[1];
        setSelectedRateId(rate.id);
        response = `已改用 ${rate.carrier}，${rate.currency} ${rate.price.toLocaleString('en-US')}，ETD ${rate.etd}。回复草稿已同步更新。`;
      } else if (/黑名单|屏蔽|免打扰|规则/.test(trimmed)) {
        response = '已生成黑名单规则草案：营销群或重复机器人消息不进入今日工作，自动归档 30 天。';
      } else if (/智能回复|草稿|回复/.test(trimmed) && activeTask.channel === 'dingtalk') {
        response = '已生成一条简短的钉钉智能回复，确认船期后可直接发送到当前群聊。';
      } else if (/历史|群内/.test(trimmed)) {
        response = '已读取当前群最近 30 条消息：同一个客户昨天询问过上海到 Koper，但没有确认柜型。';
      } else if (/受影响|预览/.test(trimmed)) {
        response = '按这条规则回放近 7 天消息，预计自动归档 126 条营销消息，保留 9 条真实询价。';
      } else if (/价格|查价|船期|运价/.test(trimmed)) {
        response = activeTask.rates?.length
          ? `当前有 ${activeTask.rates.length} 档可用报价。我已把较快的 ${activeTask.rates[0]!.carrier} 保留为第一选择，你可以继续切换。`
          : '当前任务没有运价信息。我会先从 Navigator 查询，再把结果放回这张任务卡。';
      } else if (/英文|语气|改写/.test(trimmed)) {
        response = '英文回复已调整为更简短、直接的商务语气，客户信息没有变化。';
      } else if (/为什么|依据/.test(trimmed)) {
        response = activeTask.reason;
      }
      setMessages(current => [...current, { id: `a-${Date.now()}`, role: 'assistant', text: response }]);
      setChatBusy(false);
    }, 650);
  }

  function confirmSend() {
    setConfirmOpen(false);
    setSent(true);
    setTasks(current => current.map(item => item.id === activeTask.id ? { ...item, status: 'done' } : item));
    setMessages(current => [...current, { id: `a-${Date.now()}`, role: 'assistant', text: isRuleTask ? '规则已启用。后续命中消息会直接归档，不再进入今日工作。' : '回复已发送。后续跟进任务会在待办中自动生成。' }]);
    setToast(isRuleTask ? '规则已启用' : '回复已发送');
  }

  return <div className={`sw-root ${assistantOpen ? 'has-assistant' : ''}`}>
    <aside className="sw-rail" aria-label="主导航">
      <div className="sw-brand" aria-label="Prospector">P</div>
      <nav className="sw-nav">
        {NAV_ITEMS.map((item, index) => {
          const Icon = item.icon;
          return <button key={item.label} type="button" className={index === 0 ? 'is-active' : ''} title={item.label} aria-label={item.label}>
            <Icon size={18} strokeWidth={1.8} />
          </button>;
        })}
      </nav>
      <div className="sw-rail-bottom">
        <button type="button" title="通知" aria-label="通知"><Bell size={18} strokeWidth={1.8} /><span className="sw-notice-dot" /></button>
        <button type="button" title="设置" aria-label="设置"><Settings size={18} strokeWidth={1.8} /></button>
        <div className="sw-avatar">JZ</div>
      </div>
    </aside>

    <main className="sw-main">
      <header className="sw-page-head">
        <div>
          <h1>今日工作</h1>
          <p>{openCount} 件事已整理好，按截止时间和客户等待时间排列。</p>
        </div>
        <div className="sw-head-actions">
          <button type="button" className="sw-icon-button" title="搜索" aria-label="搜索"><Search size={17} /></button>
          <button type="button" className={`sw-icon-button ${assistantOpen ? 'is-active' : ''}`} title="销售助手" aria-label="销售助手" onClick={() => setAssistantOpen(value => !value)}>
            <PanelRightOpen size={17} />
          </button>
        </div>
      </header>

      <div className="sw-filter-row">
        <div className="sw-segmented" role="tablist" aria-label="任务筛选">
          {FILTERS.map(item => {
            const count = item.key === 'all'
              ? tasks.filter(task => task.status !== 'done').length
              : item.key === 'done'
                ? tasks.filter(task => task.status === 'done').length
                : tasks.filter(task => task.status !== 'done' && task.kind === item.key).length;
            return <button key={item.key} type="button" role="tab" aria-selected={filter === item.key}
              className={filter === item.key ? 'is-active' : ''} onClick={() => changeFilter(item.key)}>
              {item.label}<span>{count}</span>
            </button>;
          })}
        </div>
        <button type="button" className="sw-sort"><Clock3 size={14} /> 最近更新</button>
      </div>

      <div className="sw-columns">
        <section className="sw-panel sw-queue" aria-label="今日任务">
          <header className="sw-panel-head">
            <div><strong>{filter === 'done' ? '已完成' : '待处理'}</strong><span>{visibleTasks.length}</span></div>
            <button type="button" title="更多" aria-label="更多"><MoreHorizontal size={17} /></button>
          </header>
          <div className="sw-task-list">
            {visibleTasks.length ? visibleTasks.map(task => {
              const Icon = KIND_ICON[task.kind];
              return <button key={task.id} type="button" className={`sw-task ${task.id === activeId ? 'is-active' : ''}`} onClick={() => setActiveId(task.id)}>
                <span className={`sw-task-icon is-${task.kind}`}><Icon size={16} strokeWidth={1.8} /></span>
                <span className="sw-task-copy">
                  <span className="sw-task-title">{task.title}</span>
                  <span className="sw-task-meta">{task.customer} · {task.route}</span>
                  <span className="sw-task-foot"><span className={`sw-kind-dot is-${task.kind}`} />{KIND_LABEL[task.kind]}<span>·</span>{task.emailTime}</span>
                </span>
                <ChevronRight className="sw-task-chevron" size={15} />
              </button>;
            }) : <div className="sw-empty"><CircleCheck size={22} /><strong>没有待处理事项</strong><span>切换筛选查看其他任务。</span></div>}
          </div>
        </section>

        <section className="sw-panel sw-detail" aria-label="当前任务">
          <header className="sw-detail-head">
            <div className="sw-detail-kicker"><span className={`sw-kind-dot is-${activeTask.kind}`} />{KIND_LABEL[activeTask.kind]}<span className="sw-status">{STATUS_LABEL[activeTask.status]}</span></div>
            <div className="sw-detail-title-row">
              <div><h2>{activeTask.title}</h2><p>{activeTask.customer} · {activeTask.route}</p></div>
              <button type="button" className="sw-icon-button" title="更多操作" aria-label="更多操作"><MoreHorizontal size={17} /></button>
            </div>
          </header>

          <div className="sw-detail-scroll">
            <section className="sw-section sw-reason">
              <div className="sw-section-label">为什么现在处理</div>
              <p>{activeTask.reason}</p>
            </section>

            <section className="sw-section">
              <div className="sw-section-title"><span>{sourceLabel}</span><time>{activeTask.emailTime}</time></div>
              <button type="button" className={`sw-mail-source ${activeTask.channel === 'dingtalk' ? 'is-dingtalk' : ''}`}>
                <span className="sw-mail-icon"><SourceIcon size={15} /></span>
                <span><strong>{activeTask.emailSubject}</strong><small>{activeTask.evidence}</small></span>
                <ArrowRight size={15} />
              </button>
            </section>

            {activeTask.rates?.length ? <section className="sw-section">
              <div className="sw-section-title"><span>Navigator 运价</span><small>{activeTask.route} · 40HQ</small></div>
              <div className="sw-rate-list">
                {activeTask.rates.map(rate => <button key={rate.id} type="button" className={`sw-rate ${selectedRateId === rate.id ? 'is-selected' : ''}`} onClick={() => setSelectedRateId(rate.id)}>
                  <span className="sw-rate-check">{selectedRateId === rate.id && <Check size={12} strokeWidth={2.4} />}</span>
                  <span className="sw-rate-carrier"><strong>{rate.carrier}</strong><small>ETD {rate.etd} · {rate.transit}</small></span>
                  <span className="sw-rate-valid">有效期 {rate.validity}</span>
                  <span className="sw-rate-price"><strong>{rate.currency} {rate.price.toLocaleString('en-US')}</strong><small>含海运及常规附加费</small></span>
                </button>)}
              </div>
            </section> : null}

            {isRuleTask ? <section className="sw-section sw-rule-section">
              <div className="sw-section-title"><span>规则预览</span><button type="button" onClick={() => sendAssistantMessage('调整匹配条件')}>调整条件</button></div>
              <div className="sw-rule-preview">
                <div><span>匹配</span><strong>群名包含“推广 / 报价资源”，或同一发送人重复发送相同广告</strong></div>
                <div><span>处理</span><strong>不生成待办，自动归档 30 天</strong></div>
                <div><span>保护</span><strong>包含 @我、询价关键词或已成交客户的消息始终保留</strong></div>
              </div>
            </section> : <section className="sw-section sw-draft-section">
              <div className="sw-section-title"><span>回复草稿</span><button type="button" onClick={() => sendAssistantMessage('把语气改得更简短、更直接', { userVisible: false })}>优化语气</button></div>
              <textarea value={draft} onChange={event => setDraft(event.target.value)} aria-label="回复草稿" spellCheck={false} />
            </section>}
          </div>

          <footer className="sw-detail-actions">
            <button type="button" className="sw-button secondary" onClick={() => setToast('已移到稍后处理')}><Clock3 size={15} />稍后</button>
            <button type="button" className="sw-button secondary" onClick={() => setAssistantOpen(true)}><MessageSquare size={15} />问助手</button>
            <button type="button" className="sw-button primary" disabled={sent || activeTask.status === 'done'} onClick={() => setConfirmOpen(true)}>
              {sent || activeTask.status === 'done'
                ? <><Check size={15} />{isRuleTask ? '已启用' : '已发送'}</>
                : isRuleTask ? <><Check size={15} />启用规则</> : <><Send size={15} />发送回复</>}
            </button>
          </footer>
        </section>

        <aside className={`sw-panel sw-assistant ${assistantOpen ? 'is-open' : ''}`} aria-label="销售助手">
          <header className="sw-assistant-head">
            <div><span className="sw-assistant-mark"><Sparkles size={15} /></span><span><strong>销售助手</strong><small>正在处理当前任务</small></span></div>
            <button type="button" className="sw-icon-button" title="关闭助手" aria-label="关闭助手" onClick={() => setAssistantOpen(false)}><X size={16} /></button>
          </header>

          <div className="sw-chat-scroll">
            <div className="sw-context-chip"><FileText size={13} /><span>{activeTask.title}</span></div>
            {messages.map(message => <div key={message.id} className={`sw-message is-${message.role}`}>
              {message.role === 'assistant' && <span className="sw-message-avatar"><Sparkles size={13} /></span>}
              <p>{message.text}</p>
            </div>)}
            {chatBusy && <div className="sw-message is-assistant"><span className="sw-message-avatar"><Sparkles size={13} /></span><div className="sw-typing"><i /><i /><i /></div></div>}
            <div ref={chatEnd} />
          </div>

          <div className="sw-suggestions">
            {suggestions.map(suggestion => <button key={suggestion} type="button" onClick={() => sendAssistantMessage(suggestion)}>{suggestion}</button>)}
          </div>

          <div className="sw-chat-compose">
            <button type="button" className="sw-attach" title="添加附件" aria-label="添加附件"><Paperclip size={16} /></button>
            <textarea value={chat} onChange={event => setChat(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendAssistantMessage(chat); }
            }} placeholder="继续补充要求" aria-label="继续补充要求" rows={1} />
            <button type="button" className="sw-send-message" disabled={chatBusy || !chat.trim()} onClick={() => sendAssistantMessage(chat)} aria-label="发送"><ArrowRight size={16} /></button>
          </div>
        </aside>
      </div>
    </main>

    {confirmOpen && <div className="sw-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setConfirmOpen(false); }}>
      <div className="sw-modal" role="dialog" aria-modal="true" aria-labelledby="send-title">
        <header><div><span className="sw-modal-icon">{isRuleTask ? <Check size={17} /> : <Send size={17} />}</span><div><h2 id="send-title">{isRuleTask ? '确认启用规则' : '确认发送回复'}</h2><p>{activeTask.customer} · {activeTask.route}</p></div></div><button type="button" onClick={() => setConfirmOpen(false)} aria-label="关闭"><X size={17} /></button></header>
        <div className="sw-modal-summary">
          {isRuleTask ? <>
            <span>匹配范围</span><strong>营销群与重复机器人消息</strong>
            <span>自动处理</span><strong>不生成待办，归档 30 天</strong>
            <span>保护条件</span><strong>@我、询价和已成交客户消息保留</strong>
          </> : <>
            <span>{activeTask.channel === 'dingtalk' ? '发送到' : '收件人'}</span><strong>{activeTask.channel === 'dingtalk' ? activeTask.customer : 'marco@mediterranea.example'}</strong>
            {selectedRate && <><span>所选报价</span><strong>{selectedRate.carrier} · {selectedRate.currency} {selectedRate.price.toLocaleString('en-US')}</strong></>}
            <span>有效期</span><strong>{selectedRate?.validity ?? '按当前草稿'}</strong>
          </>}
        </div>
        <div className="sw-modal-actions">
          <button type="button" className="sw-button secondary" onClick={() => setConfirmOpen(false)}>返回检查</button>
          <button type="button" className="sw-button primary" onClick={confirmSend}>{isRuleTask ? <><Check size={15} />启用规则</> : <><Send size={15} />确认发送</>}</button>
        </div>
      </div>
    </div>}

    {toast && <div className="sw-toast" role="status"><Check size={15} />{toast}</div>}
  </div>;
}
