import { useState } from 'react';
import { App as AntApp, Button, Drawer, Empty, Input, Modal, Skeleton, Tag } from 'antd';
import { ArrowRightOutlined, MailOutlined, ReloadOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ONLINE_CHANNELS, type CenterContactDetail, type FollowupTask } from '../../shared/online-crm';
import { LEAD_PLAN_CHANNELS, type LeadPlan, type LeadPlanBucket, type LeadPlanDraft, type LeadPlanItem } from '../../shared/lead-plan';
import { stashDevLetterPreset, stashLeadPlanDraft } from '../lib/homeCards';

type PlanReply = { success: boolean; data?: LeadPlan; error?: string };
type CenterReply<T> = { ok?: boolean; data?: T; error?: { message?: string } };
const TASK_CREATE_LIMIT = 20;

function taskTitle(bucket: LeadPlanBucket): string {
  if (bucket.key === 'never') return '首次联系';
  if (bucket.key === 'stalled') return '重新跟进';
  if (bucket.key === 'overdue') return '补做跟进';
  return '推进跟进';
}

function nextMorning(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

function customerHref(contactId: number, customerId: string): string {
  return `#/customers?view=table&centerContact=${encodeURIComponent(String(contactId))}&centerCustomer=${encodeURIComponent(customerId)}`;
}

export function LeadPlanPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message, modal } = AntApp.useApp();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draft, setDraft] = useState<LeadPlanDraft | null>(null);
  const [draftRefs, setDraftRefs] = useState<LeadPlanItem[]>([]);
  const [draftSubject, setDraftSubject] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const query = useQuery({
    queryKey: ['lead-plan'],
    queryFn: () => window.api.invoke(LEAD_PLAN_CHANNELS.get) as Promise<PlanReply>,
    enabled: open,
    refetchInterval: open ? 30_000 : false,
  });
  const plan = query.data?.success ? query.data.data ?? null : null;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['lead-plan'] });
    void qc.invalidateQueries({ queryKey: ['team-open-tasks'] });
    void qc.invalidateQueries({ queryKey: ['center-contacts'] });
  };
  const createTasks = (bucket: LeadPlanBucket) => {
    if (!bucket.items.length || busy) return;
    const targets = bucket.items.slice(0, TASK_CREATE_LIMIT);
    modal.confirm({
      title: `为 ${targets.length} 条线索创建跟进任务？`,
      content: bucket.items.length > targets.length
        ? `本次先处理前 ${targets.length} 条（共 ${bucket.count} 条）。只创建中心跟进任务，不发送任何邮件。`
        : '只创建中心跟进任务，不发送任何邮件。同一天重复确认不会重复创建。',
      okText: '创建任务',
      cancelText: '取消',
      onOk: async () => {
        setBusy(true);
        const dueAt = nextMorning();
        const day = new Date().toISOString().slice(0, 10);
        let created = 0;
        let failed = 0;
        for (const item of targets) {
          const detail = await window.api.invoke(ONLINE_CHANNELS.CONTACT_DETAIL, { contactId: item.contactId, customerId: item.customerId }) as CenterReply<CenterContactDetail>;
          if (!detail?.ok || !detail.data) { failed += 1; continue; }
          const result = await window.api.invoke(ONLINE_CHANNELS.TASK_CREATE, {
            customerId: item.customerId,
            title: `${taskTitle(bucket)}：${item.company || item.name}`.slice(0, 500),
            dueAt,
            expectedCustomerVersion: detail.data.contact.customerVersion,
            idempotencyKey: `lead-plan:${bucket.key}:${item.contactId}:${day}`,
          }) as CenterReply<FollowupTask>;
          if (result?.ok) created += 1; else failed += 1;
        }
        setBusy(false);
        refresh();
        if (failed) message.warning(`已创建 ${created} 条跟进任务，${failed} 条未成功`);
        else message.success(`已创建 ${created} 条跟进任务`);
      },
    });
  };
  const createCampaign = (bucket: LeadPlanBucket) => {
    if (!bucket.items.length) return;
    stashDevLetterPreset(bucket.items.map(item => item.contactId), `待办·线索编排：从未触达 ${bucket.items.length} 位`, bucket.items.map(item => ({ contactId: item.contactId, customerId: item.customerId })));
    onClose();
    window.location.hash = '#/assistant?campaignCreate=1';
  };
  const generateDraft = async (bucket: LeadPlanBucket) => {
    if (!bucket.items.length || draftLoading) return;
    setDraftLoading(true);
    try {
      const result = await window.api.invoke(LEAD_PLAN_CHANNELS.draft, { refs: bucket.items.map(item => ({ contactId: item.contactId, customerId: item.customerId })) }) as { success?: boolean; data?: LeadPlanDraft; error?: string };
      if (!result?.success || !result.data) {
        message.error(result?.error || '生成开发信失败');
        return;
      }
      setDraft(result.data);
      setDraftRefs(bucket.items);
      setDraftSubject(result.data.subject);
      setDraftBody(result.data.body);
      setDraftOpen(true);
    } catch {
      message.error('生成开发信失败，请稍后重试');
    } finally {
      setDraftLoading(false);
    }
  };
  const adoptDraft = () => {
    if (!draft || !draftSubject.trim() || !draftBody.trim()) return;
    stashLeadPlanDraft({ subject: draftSubject.trim(), body: draftBody.trim(), note: `待办·线索编排 AI 开发信 · ${draft.sampleCount} 位` });
    stashDevLetterPreset(draftRefs.map(item => item.contactId), `待办·线索编排 AI 开发信 ${draftRefs.length} 位`, draftRefs.map(item => ({ contactId: item.contactId, customerId: item.customerId })));
    setDraftOpen(false);
    onClose();
    window.location.hash = '#/assistant?campaignCreate=1';
  };
  const rescheduleOverdue = (bucket: LeadPlanBucket) => {
    const targets = bucket.items.filter(item => !!item.taskId && Number.isSafeInteger(item.taskVersion)).slice(0, TASK_CREATE_LIMIT);
    if (!targets.length || busy) return;
    modal.confirm({
      title: `将 ${targets.length} 条逾期任务顺延到明天？`,
      content: '只修改原任务的到期时间，不新建任务、不发送邮件、不改客户状态。',
      okText: '顺延',
      cancelText: '取消',
      onOk: async () => {
        setBusy(true);
        const dueAt = nextMorning();
        const day = new Date().toISOString().slice(0, 10);
        let updated = 0;
        let failed = 0;
        for (const item of targets) {
          const result = await window.api.invoke(ONLINE_CHANNELS.TASK_RESCHEDULE, {
            taskId: item.taskId,
            expectedVersion: item.taskVersion,
            dueAt,
            idempotencyKey: `lead-plan-reschedule:${item.taskId}:${day}`,
          }) as CenterReply<FollowupTask>;
          if (result?.ok) updated += 1; else failed += 1;
        }
        setBusy(false);
        refresh();
        if (failed) message.warning(`已顺延 ${updated} 条逾期任务，${failed} 条未成功`);
        else message.success(`已顺延 ${updated} 条逾期任务`);
      },
    });
  };
  const overdueBucket = plan?.buckets.find(bucket => bucket.key === 'overdue');
  const stalledBucket = plan?.buckets.find(bucket => bucket.key === 'stalled');
  const neverBucket = plan?.buckets.find(bucket => bucket.key === 'never');
  const overdueTargets = (overdueBucket?.items ?? []).filter(item => !!item.taskId && Number.isSafeInteger(item.taskVersion)).slice(0, TASK_CREATE_LIMIT);
  const stalledTargets = (stalledBucket?.items ?? []).slice(0, TASK_CREATE_LIMIT);
  const neverTargets = (neverBucket?.items ?? []).slice(0, 50);
  const runSafePlan = () => {
    if (busy || (!overdueTargets.length && !stalledTargets.length && !neverTargets.length)) return;
    modal.confirm({
      title: `一键处理 ${overdueTargets.length} 条逾期、${stalledTargets.length} 位停滞、${neverTargets.length} 位未触达？`,
      content: '逾期任务顺延到明天 09:00；停滞线索创建中心跟进任务；未触达生成本地 AI 开发信草稿供你预览。不发送邮件、不改客户状态。',
      okText: '执行',
      cancelText: '取消',
      onOk: async () => {
        setBusy(true);
        const dueAt = nextMorning();
        const day = new Date().toISOString().slice(0, 10);
        let rescheduled = 0;
        let created = 0;
        let failed = 0;
        for (const item of overdueTargets) {
          const result = await window.api.invoke(ONLINE_CHANNELS.TASK_RESCHEDULE, {
            taskId: item.taskId,
            expectedVersion: item.taskVersion,
            dueAt,
            idempotencyKey: `lead-plan-reschedule:${item.taskId}:${day}`,
          }) as CenterReply<FollowupTask>;
          if (result?.ok) rescheduled += 1; else failed += 1;
        }
        if (stalledBucket) {
          for (const item of stalledTargets) {
            const detail = await window.api.invoke(ONLINE_CHANNELS.CONTACT_DETAIL, { contactId: item.contactId, customerId: item.customerId }) as CenterReply<CenterContactDetail>;
            if (!detail?.ok || !detail.data) { failed += 1; continue; }
            const result = await window.api.invoke(ONLINE_CHANNELS.TASK_CREATE, {
              customerId: item.customerId,
              title: `${taskTitle(stalledBucket)}：${item.company || item.name}`.slice(0, 500),
              dueAt,
              expectedCustomerVersion: detail.data.contact.customerVersion,
              idempotencyKey: `lead-plan:${stalledBucket.key}:${item.contactId}:${day}`,
            }) as CenterReply<FollowupTask>;
            if (result?.ok) created += 1; else failed += 1;
          }
        }
        setBusy(false);
        refresh();
        if (failed) message.warning(`已顺延 ${rescheduled} 条逾期任务、创建 ${created} 条跟进任务，${failed} 条未成功`);
        else message.success(`已顺延 ${rescheduled} 条逾期任务、创建 ${created} 条跟进任务`);
        if (neverTargets.length) await generateDraft(neverBucket!);
      },
    });
  };
  return <Drawer open={open} onClose={onClose} width="min(960px, 94vw)" title="线索编排" destroyOnHidden>
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] text-gray-500">范围：我的线索 + 分配线索，不包含公海、候选库或其他销售联系人。{plan?.scheduled ? `已安排跟进 ${plan.scheduled} 条，不重复列出。` : ''}</p>
        <div className="flex gap-2">
          {(overdueTargets.length > 0 || stalledTargets.length > 0 || neverTargets.length > 0) && <Button size="small" type="primary" loading={busy} onClick={runSafePlan}>一键处理建议</Button>}
          <Button size="small" icon={<ReloadOutlined />} loading={query.isFetching} onClick={refresh}>刷新</Button>
        </div>
      </div>
      {query.isLoading ? <Skeleton active paragraph={{ rows: 8 }} /> : !plan ? <Empty description={query.data?.error || '线索编排暂不可用'} /> : <>
        <section className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-label="线索编排概览">
          {plan.buckets.map(bucket => <div key={bucket.key} className="border-b border-gray-200 pb-2">
            <span className="block text-[12px] text-gray-500">{bucket.title}</span>
            <strong className="mt-1 block text-[24px] font-semibold tabular-nums text-gray-900">{bucket.count}</strong>
          </div>)}
        </section>
        {plan.total === 0 ? <Empty description="当前线索库没有需要编排的对象" /> : plan.buckets.map(bucket => <section key={bucket.key} aria-label={bucket.title} className="border-t border-gray-200 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-gray-900">{bucket.title}</h2>
            <Tag className="!mr-0">{bucket.count} 条</Tag>
            {bucket.count > bucket.items.length ? <span className="text-[11px] text-amber-700">当前显示前 {bucket.items.length} 条</span> : null}
            <span className="text-[12px] text-gray-500">{bucket.hint}</span>
            <div className="ml-auto flex gap-2">
              {bucket.key === 'reply' && bucket.items.length > 0 && <Button size="small" onClick={() => { onClose(); window.location.hash = '#/inbox'; }}>去邮箱处理</Button>}
              {bucket.key === 'never' && bucket.items.length > 0 && <Button size="small" type="primary" loading={draftLoading} onClick={() => void generateDraft(bucket)}>AI 起草开发信</Button>}
              {bucket.key === 'never' && bucket.items.length > 0 && <Button size="small" onClick={() => createCampaign(bucket)}>直接建任务</Button>}
              {bucket.key !== 'reply' && bucket.key !== 'never' && bucket.key !== 'overdue' && bucket.items.length > 0 && <Button size="small" loading={busy} onClick={() => createTasks(bucket)}>创建跟进任务</Button>}
              {bucket.key === 'overdue' && bucket.items.some(item => item.taskId) && <Button size="small" loading={busy} onClick={() => rescheduleOverdue(bucket)}>批量顺延到明天</Button>}
            </div>
          </div>
          {bucket.items.length === 0 ? <div className="py-4 text-[12px] text-gray-400">暂无</div> : <div className="mt-2 divide-y divide-gray-100">
            {bucket.items.map(item => <div key={`${item.contactId}:${item.customerId}`} className="flex min-w-0 items-center gap-3 py-2.5">
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-teal-50 text-[11px] font-medium text-teal-700">{item.name.slice(0, 1).toUpperCase()}</span>
              <span className="min-w-0 flex-1"><strong className="block truncate text-[13px] text-gray-800">{item.name}</strong><small className="mt-0.5 block truncate text-[11px] text-gray-500">{item.company || '未填写公司'} · {item.email || '无邮箱'}{item.country ? ` · ${item.country}` : ''}</small></span>
              <span className="hidden max-w-[260px] truncate text-[12px] text-gray-500 md:block">{item.reason}</span>
              {bucket.key === 'reply' && item.messageId
                ? <a className="flex flex-none items-center gap-1 text-[12px] text-teal-700 hover:text-teal-800" href={`#/inbox?detail=${item.messageId}`} onClick={onClose}>去回复 <ArrowRightOutlined className="text-[10px]" /></a>
                : <a className="flex flex-none items-center gap-1 text-[12px] text-teal-700 hover:text-teal-800" href={customerHref(item.contactId, item.customerId)} onClick={onClose}>打开客户 <ArrowRightOutlined className="text-[10px]" /></a>}
            </div>)}
          </div>}
        </section>)}
        <div className="flex items-center gap-2 pt-2 text-[11px] text-gray-400"><MailOutlined />开发任务只创建草稿并带名单进入发送中心，发送前仍需人工确认。</div>
      </>}
    </div>
    <Modal open={draftOpen} onCancel={() => setDraftOpen(false)} width="min(760px, 94vw)" title="AI 开发信草稿"
      footer={[
        <Button key="cancel" onClick={() => setDraftOpen(false)}>取消</Button>,
        <Button key="ok" type="primary" disabled={!draftSubject.trim() || !draftBody.trim()} onClick={adoptDraft}>采用并去发送中心</Button>,
      ]}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-gray-500">
          <Tag className="!mr-0">{draft?.language ?? 'EN'}</Tag>
          <span>覆盖 {draft?.sampleCount ?? draftRefs.length} 位客户，保留 {'{{company}}'} / {'{{firstName}}'} / {'{{country}}'} 变量。</span>
        </div>
        <Input value={draftSubject} onChange={event => setDraftSubject(event.target.value)} addonBefore="主题" maxLength={200} />
        <Input.TextArea value={draftBody} onChange={event => setDraftBody(event.target.value)} rows={12} maxLength={12000} />
        <p className="text-[11px] text-gray-400">这里只生成草稿；采用后进入发送中心，仍需人工确认名单、轮次和发送。</p>
      </div>
    </Modal>
  </Drawer>;
}
