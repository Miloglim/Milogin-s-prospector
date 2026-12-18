import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox, Modal, Segmented, Switch, Tooltip, message } from 'antd';
import { EyeOutlined, RightOutlined, SettingOutlined } from '@ant-design/icons';
import { DiamondLogo } from './DiamondLogo';
import { useAssistantPulse, useSharedAssistantPulse } from '../hooks/useAssistantPulse';
import { useVisiblePolling } from '../hooks/useVisiblePolling';
import { ASSISTANT_CHANNELS, ASSISTANT_INTERVAL_OPTIONS, ASSISTANT_QUEUE_CHANGED_EVENT, type AssistantChecks, type AssistantReminder } from '../../shared/assistant';
import type { CenterContactRef } from '../../shared/online-crm';
import { AssistantCardPreview } from './AssistantCardPreview';
import { AssistantActionCard, AssistantAttentionList } from './AssistantBriefingCards';
import { AssistantTaskWorkspace } from './AssistantTaskWorkspace';
import { SalesAgentTaskCards } from './SalesAgentTaskCards';
import { DevLetterModal } from '../pages/assistant/HomeCards';
import { LeadPlanPanel } from './LeadPlanPanel';
import { CampaignWizard, type CampaignWizardPreset } from '../pages/campaigns/CampaignWizard';
import { HistoryPage } from '../pages/history/HistoryPage';
import { TemplateList } from '../pages/templates/TemplateList';
import { assistantQueueItems } from '../lib/assistant-queue';
import { completeInboxTask, type InboxTaskRef } from '../pages/inbox/inbox-task-sync';
import { DEV_ASSISTANT_MOCK_EVENT, clearAssistantMock, readAssistantMock, saveAssistantMock } from '../lib/dev-assistant-mock';
import { useOptionalIdentity } from '../IdentityContext';
import { jumpToAssistantTarget } from '../lib/assistant-navigation';

const CHECK_LABELS: Array<[keyof AssistantChecks, string]> = [
  ['mail', '客户待回复'], ['task', '今天到期待办'], ['quoteReview', '待确认报价'], ['stalled', '停滞线索'],
];

export function developmentRefs(item: AssistantReminder): CenterContactRef[] {
  const refs: CenterContactRef[] = [];
  const seenCustomers = new Set<string>();
  for (const entry of item.facts?.items ?? []) {
    const [, customerId, contactIdText] = entry.target.split(':');
    const contactId = Number(contactIdText);
    if (!customerId || seenCustomers.has(customerId) || !Number.isSafeInteger(contactId) || contactId <= 0) continue;
    seenCustomers.add(customerId);
    refs.push({ customerId, contactId });
  }
  return refs;
}
const QUEUE_POLL_MS = 15_000;
type WorkspaceTab = 'tasks' | 'history' | 'templates';

function timeLabel(value: string | null): string {
  if (!value) return '尚未整理';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? `上次模型整理 ${parsed.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '尚未整理';
}

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 11 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
}

function assistantPrompt(item: AssistantReminder): string {
  return `帮我处理这件事：${item.title}。${item.detail}\n先告诉我你准备怎么做；涉及发信、改客户或入队之前先让我确认。`;
}

/** 引导对话不按功能菜单排，而是跟着当前事项走；用户直接说一句就能开始。 */
function guidedPrompts(reminders: readonly AssistantReminder[]): string[] {
  const prompts: string[] = [];
  const has = (prefix: string) => reminders.some(item => item.title.startsWith(prefix));
  if (has('客户在等回复')) prompts.push('先把等我回复的客户按紧急程度排一下，并起草最急的一封');
  if (has('待办')) prompts.push('把今天到期的跟进整理成一份行动清单');
  if (has('报价待你确认')) prompts.push('帮我逐条核对这几条待确认报价');
  if (has('跟进停了') || has('开发任务')) prompts.push('整理当前可开发的线索，准备一个开发任务');
  prompts.push('总结今天的邮箱，告诉我最该先回谁');
  prompts.push('查一条运价：上海 → 汉堡，40HQ');
  prompts.push('按联系人库推荐今天适合发开发信的一组客户');
  return [...new Set(prompts)].slice(0, 3);
}

/** 任务工作台；cards 变体保留给旧对话页和卡片预览。 */
export function AssistantReminders({ onSend, variant = 'cards' }: { onSend?: (text: string) => void; variant?: 'cards' | 'workspace' }) {
  const qc = useQueryClient();
  const identity = useOptionalIdentity()?.identity ?? null;
  const userId = identity?.userId ?? null;
  const sharedAssistant = useSharedAssistantPulse();
  const localAssistant = useAssistantPulse(!sharedAssistant);
  const assistant = sharedAssistant ?? localAssistant;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [devLetterOpen, setDevLetterOpen] = useState(false);
  const [leadPlanOpen, setLeadPlanOpen] = useState(false);
  const [campaignWizardOpen, setCampaignWizardOpen] = useState(false);
  const [campaignEditingId, setCampaignEditingId] = useState<string | null>(null);
  const [developmentPreset, setDevelopmentPreset] = useState<CampaignWizardPreset | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [queue, setQueue] = useState<AssistantReminder[] | null>(null);
  const [queueSettled, setQueueSettled] = useState(false);
  const queueSeq = useRef(0);
  const [mock, setMock] = useState<AssistantReminder[] | null>(() => import.meta.env.DEV ? readAssistantMock(userId) : null);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const openPreview = () => setPreviewOpen(true);
    const syncMock = () => setMock(readAssistantMock(userId));
    setMock(readAssistantMock(userId));
    window.addEventListener('dev:assistant-preview', openPreview);
    window.addEventListener(DEV_ASSISTANT_MOCK_EVENT, syncMock);
    return () => {
      window.removeEventListener('dev:assistant-preview', openPreview);
      window.removeEventListener(DEV_ASSISTANT_MOCK_EVENT, syncMock);
    };
  }, [userId]);
  const reminders = [...(mock ?? assistant.snapshot?.reminders ?? [])].sort((left, right) => left.priority - right.priority);
  const urgent = reminders.filter(item => item.priority === 1);
  const actions = urgent.length ? urgent : reminders.slice(0, 1);
  const attention = reminders.filter(item => !actions.includes(item));
  const prompts = guidedPrompts(reminders);
  const settings = assistant.snapshot?.settings ?? { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true };
  const loading = !mock && !assistant.snapshot && assistant.busy;
  const workspace = variant === 'workspace';
  const readWorkspaceQuery = (): { task: string | null; tab: WorkspaceTab; createCampaign: boolean } => {
    const query = window.location.hash.split('?')[1] ?? '';
    const params = new URLSearchParams(query);
    const tab = params.get('tab');
    return {
      task: params.get('task')?.trim() || null,
      tab: tab === 'history' || tab === 'templates' ? tab : 'tasks',
      createCampaign: params.get('campaignCreate') === '1' || params.get('create') === '1',
    };
  };
  const initialWorkspaceQuery = readWorkspaceQuery();
  const [requestedTask, setRequestedTask] = useState<string | null>(initialWorkspaceQuery.task);
  const [currentWorkspaceItem, setCurrentWorkspaceItem] = useState<AssistantReminder | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(initialWorkspaceQuery.tab);
  useEffect(() => {
    const sync = () => {
      const next = readWorkspaceQuery();
      setRequestedTask(next.task);
      setWorkspaceTab(next.tab);
      if (next.createCampaign) setCampaignWizardOpen(true);
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  const loadQueue = useCallback(async () => {
    const seq = ++queueSeq.current;
    try {
      const items = assistantQueueItems(await window.api.invoke(ASSISTANT_CHANNELS.QUEUE));
      if (seq === queueSeq.current) {
        if (items) setQueue(items);
        setQueueSettled(true);
      }
      return items;
    } catch {
      if (seq === queueSeq.current) setQueueSettled(true);
      return null; // fall back to curated reminders after the first queue attempt
    }
  }, []);
  useEffect(() => {
    if (!workspace || mock) return;
    void loadQueue();
  }, [workspace, mock, loadQueue, assistant.snapshot?.lastCheckedAt, assistant.snapshot?.reminders?.length ?? 0]);
  useEffect(() => {
    if (!workspace || mock) return;
    const refresh = () => { void loadQueue(); };
    window.addEventListener(ASSISTANT_QUEUE_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ASSISTANT_QUEUE_CHANGED_EVENT, refresh);
  }, [workspace, mock, loadQueue]);
  useVisiblePolling(async () => { await loadQueue(); }, QUEUE_POLL_MS, workspace && !mock);
  const queueLoading = workspace && !mock && !queueSettled;
  const workspaceItems = workspace && mock ? mock : queue ?? reminders;
  const title = loading ? '正在整理今天的事项'
    : workspace ? '待处理'
      : reminders.length ? `${greeting()}，${reminders.length} 件事等你处理`
        : `${greeting()}，今天暂时没有紧急事项`;
  const summary = loading ? '稍等一下。'
    : workspace
      ? (workspaceItems.length ? '按优先级整理今天要处理的事项' : '今天没有待处理事项')
      : reminders.length ? `我先按优先级整理好了${attention.length ? `，另外 ${attention.length} 件在下面` : ''}。你也可以直接告诉我想做什么。`
        : '需要查客户、看运价或处理待办，直接告诉我。';
  const dismiss = (item: AssistantReminder) => {
    if (item.reminderId.startsWith('queue:')) return;
    if (mock) { saveAssistantMock(mock.filter(entry => entry.reminderId !== item.reminderId), userId); return; }
    void assistant.dismiss(item);
  };
  const selectQuoteCandidate = async (item: AssistantReminder, candidateId: string): Promise<boolean> => {
    const messageId = item.facts?.messageId;
    if (!messageId) return false;
    if (mock) {
      const candidate = item.facts?.candidates?.find(value => value.id === candidateId) ?? null;
      if (!candidate) return false;
      saveAssistantMock(mock.map(entry => entry.reminderId === item.reminderId && candidate
        ? { ...entry, facts: { ...entry.facts, selectedCandidateId: candidate.id, carrier: candidate.carrier, pol: candidate.pol, pod: candidate.pod, containerType: candidate.containerType, price: candidate.price, currency: candidate.currency, validTo: candidate.validTo } }
        : entry), userId);
      return true;
    }
    const result = await window.api.invoke('inbox:quoteSelect', { messageId, candidateId }) as { success?: boolean } | null;
    if (!result?.success) return false;
    return true;
  };
  const completeInboxItem = async (item: AssistantReminder) => {
    if (mock) { saveAssistantMock(mock.filter(entry => entry.reminderId !== item.reminderId), userId); return; }
    const messageId = item.facts?.messageId;
    const followupId = item.facts?.followupId;
    if (!messageId && !followupId) return;
    try {
      const result = followupId
        ? await window.api.invoke(ASSISTANT_CHANNELS.COMPLETE, { followupId }) as { success?: boolean } | null
        : await window.api.invoke('inbox:todoState', {
          messageId, state: 'done', idempotencyKey: `assistant-done-${messageId}-${Date.now()}`,
        }) as { success?: boolean } | null;
      if (!result?.success) { void loadQueue(); return; }
      if (messageId) await completeLinkedCenterTask(messageId);
      await loadQueue();
      void qc.invalidateQueries({ queryKey: ['inbox'] });
      void qc.invalidateQueries({ queryKey: ['inbox-analysis'] });
    } catch { void loadQueue(); }
  };
  const configureDevelopmentTask = (item: AssistantReminder): void => {
    const refs = developmentRefs(item);
    if (!refs.length) { message.error('没有可配置发信任务的联系人'); return; }
    setCampaignEditingId(null);
    setDevelopmentPreset({
      contactIds: refs.map(ref => ref.contactId),
      centerRefs: refs,
      note: `发信建议预选了 ${refs.length} 位可联系客户`,
    });
    setCampaignWizardOpen(true);
  };
  const campaignQuery = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => window.api.invoke('send:campaigns') as Promise<{ success: boolean; data?: Array<{ id: string; name: string; status: string; total: number; planRounds: number }> }>,
    enabled: workspace,
    refetchInterval: workspace ? 10_000 : false,
  });
  const activeDevelopmentTask = campaignQuery.data?.success
    ? (campaignQuery.data.data ?? []).find(item => ['draft', 'running', 'paused'].includes(item.status)) ?? null
    : null;
  const centerTaskRef = async (messageId: number): Promise<InboxTaskRef | null> => {
    try {
      const result = await window.api.invoke('inbox:taskRef', messageId) as { success?: boolean; data?: InboxTaskRef } | null;
      return result?.success && result.data ? result.data : null;
    } catch { return null; }
  };
  const completeLinkedCenterTask = async (messageId: number): Promise<void> => {
    const ref = await centerTaskRef(messageId);
    if (!ref) return;
    const outcome = await completeInboxTask(ref, (channel, ...args) => window.api.invoke(channel, ...args));
    if (outcome === 'failed') message.warning({ key: 'assistant-center-task', content: '邮件待办已处理，但中心跟进任务同步失败' });
  };
  const deleteQueueItem = async (item: AssistantReminder) => {
    if (mock) { saveAssistantMock(mock.filter(entry => entry.reminderId !== item.reminderId), userId); return; }
    const messageId = item.facts?.messageId;
    const followupId = item.facts?.followupId;
    try {
      const result = await window.api.invoke(ASSISTANT_CHANNELS.DELETE, {
        messageId,
        followupId,
        signature: item.reminderId.startsWith('queue:') ? item.reminderId.slice('queue:'.length) : item.reminderId,
      }) as { success?: boolean; data?: AssistantReminder[] } | null;
      if (result?.success && Array.isArray(result.data)) { queueSeq.current += 1; setQueue(result.data); }
      else void loadQueue();
      if (result?.success && messageId) await completeLinkedCenterTask(messageId);
      void qc.invalidateQueries({ queryKey: ['inbox'] });
      void qc.invalidateQueries({ queryKey: ['inbox-analysis'] });
    } catch { void loadQueue(); }
  };
  return <>
    <section className={workspace ? 'assistant-workspace' : 'w-full flex flex-col gap-4'} aria-label={workspace ? '任务工作台' : '助手建议'}>
      {!workspace && <header className="flex items-start gap-3">
        <span className="mt-0.5 flex-none"><DiamondLogo size={26} state={assistant.busy ? 'running' : 'idle'} /></span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold leading-6 text-gray-800">{title}</h2>
          <p className="mt-0.5 text-[12px] leading-5 text-gray-400">{summary}</p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 text-gray-400">
          {import.meta.env.DEV && mock && <button type="button" onClick={() => clearAssistantMock(userId)} title="清除 Mock，回到真实提醒" className="mr-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700 hover:bg-amber-100">Mock {mock.length} 条 ×</button>}
          {import.meta.env.DEV && <Tooltip title="卡片预览"><button type="button" aria-label="卡片预览" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-gray-100 hover:text-teal-700" onClick={() => setPreviewOpen(true)}><EyeOutlined /></button></Tooltip>}
          <Tooltip title="提醒设置"><button type="button" aria-label="提醒设置" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-gray-100 hover:text-teal-700" onClick={() => setSettingsOpen(true)}><SettingOutlined /></button></Tooltip>
        </div>
      </header>}

      {workspace ? <>
        <header className="assistant-workspace-head">
          <div className="assistant-workspace-title"><h1>今日工作</h1><p>{summary}</p></div>
          <nav className="assistant-workspace-tabs" role="tablist" aria-label="工作台视图">
          {([['tasks', '\u5f85\u5904\u7406'], ['history', '\u53d1\u9001\u5386\u53f2'], ['templates', '\u7d20\u6750\u5e93']] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={workspaceTab === key} onClick={() => setWorkspaceTab(key)}
              className={workspaceTab === key ? 'is-active' : ''}>{label}</button>
          ))}
          </nav>
        </header>
        {workspaceTab === 'history' ? <div className="min-h-0 flex-1 overflow-auto p-4"><HistoryPage /></div>
          : workspaceTab === 'templates' ? <div className="min-h-0 flex-1 overflow-auto p-4"><TemplateList /></div>
          : loading || queueLoading ? <div className="assistant-loading">
            <div className="assistant-loading-pane">
              {[0, 1, 2, 3, 4].map(row => <div key={row} className="assistant-loading-row" />)}
            </div>
            <div className="assistant-loading-detail"><div className="h-4 w-1/3 animate-pulse rounded bg-gray-100" /><div className="mt-3 h-3 w-2/3 animate-pulse rounded bg-gray-50" /><div className="mt-6 h-24 animate-pulse rounded bg-gray-50" /></div>
          </div> : <>
            <AssistantTaskWorkspace items={workspaceItems} busy={assistant.busy} initialSelection={requestedTask} activeDevelopmentTask={activeDevelopmentTask}
        agentPanel={<SalesAgentTaskCards currentTask={currentWorkspaceItem} onOpenTarget={target => jumpToAssistantTarget(target)} />}
        onCampaignCreate={() => { setCampaignEditingId(null); setDevelopmentPreset(null); setCampaignWizardOpen(true); }}
        onCampaignEdit={id => { setCampaignEditingId(id); setDevelopmentPreset(null); setCampaignWizardOpen(true); }}
        onConfigureDevelopmentTask={configureDevelopmentTask}
        onLeadPlan={() => setLeadPlanOpen(true)}
        onAutoDev={() => setDevLetterOpen(true)}
        onOpen={item => jumpToAssistantTarget(item.target, item.reminderId)}
        onDismiss={dismiss}
        onOpenTarget={(target, item) => jumpToAssistantTarget(target, item?.reminderId)}
        onComplete={item => { void completeInboxItem(item); }}
        onDelete={item => { void deleteQueueItem(item); }}
        onSelectCandidate={selectQuoteCandidate}
        onSelectionChange={setCurrentWorkspaceItem} />
          </>}
      </>
        : <>
          {actions.map(action => <AssistantActionCard key={action.reminderId} item={action}
            onOpen={() => jumpToAssistantTarget(action.target, action.reminderId)}
            onAsk={onSend ? () => onSend(assistantPrompt(action)) : undefined}
            onDismiss={() => dismiss(action)}
            onOpenTarget={target => jumpToAssistantTarget(target, action.reminderId)}
            onSelectCandidate={(candidateId) => { void selectQuoteCandidate(action, candidateId); }} />)}

          {attention.length > 0 && <AssistantAttentionList items={attention} onOpen={item => jumpToAssistantTarget(item.target, item.reminderId)} />}

          {onSend && <section aria-label="可以这样问">
            <div className="px-1 text-[11px] text-gray-400">可以这样问</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {prompts.map(prompt => <button key={prompt} type="button" onClick={() => onSend(prompt)}
                className="group inline-flex max-w-full items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-[12px] text-gray-600 transition-colors hover:border-teal-300 hover:bg-teal-50/60 hover:text-teal-700">
                <span className="truncate">{prompt}</span>
                <RightOutlined className="!text-[10px] text-gray-300 group-hover:text-teal-500" />
              </button>)}
            </div>
          </section>}
        </>}
    </section>
    <Modal open={settingsOpen} title="提醒设置" footer={null} width={380} onCancel={() => setSettingsOpen(false)}>
      <div className="flex flex-col gap-3.5">
        <label className="flex items-center justify-between text-[12px] text-gray-700"><span>自动整理</span><Switch checked={settings.enabled} onChange={enabled => void assistant.updateSettings({ enabled })} /></label>
        <div className="flex flex-col gap-1.5 text-[12px] text-gray-700"><span>模型整理间隔</span>
          <Segmented size="small" value={settings.intervalMinutes} options={ASSISTANT_INTERVAL_OPTIONS.map(value => ({ value, label: value < 60 ? `${value} 分钟` : `${value / 60} 小时` }))} onChange={value => void assistant.updateSettings({ intervalMinutes: Number(value) })} />
        </div>
        <div className="flex flex-col gap-1.5 text-[12px] text-gray-700"><span>提醒来源</span>
          {CHECK_LABELS.map(([key, label]) => <Checkbox key={key} checked={settings.checks[key]} onChange={event => void assistant.updateSettings({ checks: { ...settings.checks, [key]: event.target.checked } })}>{label}</Checkbox>)}
        </div>
        <label className="flex items-center justify-between text-[12px] text-gray-700"><span>系统通知</span><Switch checked={settings.systemNotifications} onChange={systemNotifications => void assistant.updateSettings({ systemNotifications })} /></label>
        <div className="border-t border-gray-100 pt-3 text-[11px] text-gray-400">{timeLabel(assistant.snapshot?.lastCheckedAt ?? null)} · 状态变化会即时更新</div>
      </div>
    </Modal>
    <DevLetterModal open={devLetterOpen} onClose={() => setDevLetterOpen(false)} />
    <LeadPlanPanel open={leadPlanOpen} onClose={() => setLeadPlanOpen(false)} />
    <CampaignWizard key={`${campaignEditingId ?? 'new'}-${campaignWizardOpen}`} open={campaignWizardOpen} draftId={campaignEditingId} initialPreset={developmentPreset}
      onClose={() => { setCampaignWizardOpen(false); setDevelopmentPreset(null); }}
      onDone={() => { setCampaignWizardOpen(false); setCampaignEditingId(null); setDevelopmentPreset(null); void loadQueue(); void qc.invalidateQueries({ queryKey: ['campaigns'] }); void qc.invalidateQueries({ queryKey: ['send'] }); }} />
    {import.meta.env.DEV && <AssistantCardPreview open={previewOpen} onClose={() => setPreviewOpen(false)} />}
  </>;
}
