import { invalidateDomain } from "../../lib/cacheDeps";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Drawer, Empty, Popconfirm, Progress, Table, Tag, Tooltip, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ResumeSendQueueRequest } from "../../../shared/send-queue";
import {
  PlusOutlined, RocketOutlined, EditOutlined, PauseCircleOutlined,
  PlayCircleOutlined, StopOutlined, ClockCircleOutlined, LoadingOutlined, DeleteOutlined, MailOutlined,
} from "@ant-design/icons";

/**
 * 开发任务（定时器式任务组营销的唯一操作页，用户定案 v5.9）：
 * · 任务组以卡片展示（标题/进行状态/进度/止损计数/队列组数）；
 * · 后台（发送队列与引擎状态）挂在卡片背后运行——点开卡片（抽屉）才看到运行情况；
 * · 不再有全局"待发送"状态条：队列组带 campaign_id 归属，各任务各看各的。
 */

interface CampaignRow {
  id: string; name: string; status: string; autoSend: boolean; planRounds: number;
  total: number; pending: number; queued: number; sent: number;
  replied: number; bounced: number; autoreply: number; unsubscribed: number; skipped: number;
  /** 封数口径进度：Σ已发轮次 / 计划封数（终态触点只计已发轮数，止损即收缩分母） */
  touchesSent: number; touchesPlanned: number;
  queuedGroups: number;
  nextTouchAt: string | null;
  nextRound: number | null;
  createdAt: string;
}

interface TargetRow {
  contactId: number; name: string; email: string;
  status: string; round: number; nextTouchAt: string | null; lastSentAt: string | null;
}

interface QueueGroupRow {
  id: string; companyName: string; recipientCount: number;
  status: string; error: string | null; sentAt: string | null; accountEmail: string | null;
}

interface DetailData {
  campaign: CampaignRow | null;
  targets: TargetRow[];
  queue: QueueGroupRow[];
  raw: { accountPolicy: "rotate" | "fixed" } | null;
}

interface EngineStatus {
  batchId: string | null; totalItems: number; sentCount: number; failedCount: number;
  isPaused: boolean; isRunning: boolean;
  currentItem: { id: string; companyName: string; recipients: unknown[]; accountEmail?: string } | null;
  delaySeconds: number; delayUntil: string | null;
  delayReason?: "group" | "window" | "rate" | null;
  pausedReason?: "user" | "sender_block" | null;
  campaigns?: Array<{
    campaignId: string; totalItems: number; sentCount: number; failedCount: number;
    isRunning: boolean; isPaused: boolean; currentCompany: string | null;
    delaySeconds: number; delayUntil: string | null;
    delayReason: "group" | "window" | "rate" | null;
  }>;
}

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  draft: { color: "default", label: "草稿" },
  running: { color: "processing", label: "进行中" },
  paused: { color: "default", label: "已暂停" },
  done: { color: "success", label: "已完成" },
  stopped: { color: "default", label: "已终止" },
};
const TARGET_STATUS: Record<string, { color: string; label: string }> = {
  pending: { color: "default", label: "待发" },
  queued: { color: "processing", label: "已入队" },
  sent: { color: "success", label: "已完成" },
  replied: { color: "green", label: "已收到" },
  bounced: { color: "red", label: "退信" },
  autoreply: { color: "orange", label: "自动回复" },
  unsubscribed: { color: "orange", label: "退订" },
  skipped: { color: "default", label: "已跳过" },
};
const GROUP_STATUS: Record<string, { color: string; label: string }> = {
  pending: { color: "default", label: "待发送" },
  sending: { color: "processing", label: "发送中" },
  sent: { color: "success", label: "已发出" },
  failed: { color: "red", label: "失败" },
};

const fmtTime = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
};
const fmtDelay = (s: number) => {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m > 0 ? `${m}分${sec}秒` : `${sec}秒`;
};
type CampaignInboxStatus = "sent" | "replied" | "bounced" | "autoreply";

function openCampaignInbox(campaignId: string, status?: CampaignInboxStatus): void {
  const params = new URLSearchParams({ campaign: campaignId });
  if (status) params.set("campaignStatus", status);
  window.location.hash = `#/inbox?${params.toString()}`;
}

export function CampaignTasks({ onCreate, onEdit }: { onCreate: () => void; onEdit: (id: string) => void }) {
  const qc = useQueryClient();
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<{ campaignId: string; action: string } | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => window.api.invoke("send:campaigns") as Promise<{ success: boolean; data?: CampaignRow[] }>,
    // 轮询只是兜底：有任务在跑时收紧到 4s，空闲回落 15s（实时性靠 send:progress，见下）
    refetchInterval: q => ((q.state.data?.data ?? []).some(r => r.status === "running") ? 4_000 : 15_000),
  });
  const rows = data?.success ? (data.data ?? []) : [];
  const runningCount = rows.filter(r => r.status === "running").length;
  const totalQueuedGroups = rows.reduce((a, r) => a + r.queuedGroups, 0);
  const sendActivity = runningCount > 0 || totalQueuedGroups > 0;

  const { data: configData } = useQuery({
    queryKey: ["system", "config", "send-feedback"],
    queryFn: () => window.api.invoke("system:getConfig") as Promise<{ success: boolean; data?: { test?: { dryRun?: boolean } } }>,
    enabled: sendActivity,
    refetchInterval: 15_000,
    placeholderData: prev => prev,
  });
  const dryRun = configData?.success ? configData.data?.test?.dryRun === true : false;

  useEffect(() => {
    const refresh = () => {
      void invalidateDomain(qc, "send");
    };
    let again: ReturnType<typeof setTimeout> | null = null;
    const off = window.api.on("send:progress", () => {
      refresh();
      // 轮次推进是在发送回调里异步落库的：只对一次会读到旧数字，1.2s 后二次对账
      if (again) clearTimeout(again);
      again = setTimeout(refresh, 1200);
    });
    return () => { off?.(); if (again) clearTimeout(again); };
  }, [qc]);

  // 详情抽屉数据（打开时才拉；queue = 挂在卡片背后的运行情况）
  const { data: detailData, isLoading: detailLoading } = useQuery({
    queryKey: ["campaign", "detail", drawerId],
    queryFn: () => window.api.invoke("send:campaignDetail", drawerId) as Promise<{ success: boolean; data?: DetailData }>,
    enabled: !!drawerId,
    refetchInterval: 5000,
  });
  const detail = detailData?.success ? detailData.data ?? null : null;

  // 发送引擎状态（全局单引擎，只在抽屉打开时轮询展示——后台挂在卡片背后）
  const { data: statusData } = useQuery({
    queryKey: ["send", "status"],
    queryFn: () => window.api.invoke("send:status") as Promise<{ success: boolean; data?: EngineStatus }>,
    enabled: !!drawerId || sendActivity,
    refetchInterval: 2000,
    placeholderData: prev => prev,
  });
  const status = statusData?.success ? statusData.data ?? null : null;

  const [delayLeft, setDelayLeft] = useState(0);
  const [clockNow, setClockNow] = useState(Date.now());
  const delayUntil = status?.delayUntil ?? null;
  useEffect(() => {
    setDelayLeft(delayUntil ? Math.max(0, Math.ceil((new Date(delayUntil).getTime() - Date.now()) / 1000)) : 0);
  }, [delayUntil]);
  useVisiblePolling(() => {
    if (delayUntil) setDelayLeft(Math.max(0, Math.ceil((new Date(delayUntil).getTime() - Date.now()) / 1000)));
  }, 1000, !!delayUntil);
  useVisiblePolling(
    () => setClockNow(Date.now()),
    1000,
    rows.some(row => !!row.nextTouchAt) || Boolean(status?.campaigns?.some(item => item.delayUntil)),
  );

  const engine = async (action: "start" | "pause" | "resume" | "cancel", campaignId = "") => {
    const ch: Record<string, string> = { start: "send:resumeQueue", pause: "send:pause", resume: "send:resume", cancel: "send:cancel" };
    if (pendingAction) return;
    setPendingAction({ campaignId, action: `engine-${action}` });
    try {
      if (action === "start" && campaignId) {
        const resumed = await window.api.invoke("send:campaignControl", { campaignId, action: "resume" }) as { success: boolean; error?: string };
        if (!resumed?.success) { message.error(resumed?.error || "任务启动失败"); return; }
      }
      const input = action === "start" && campaignId ? { campaignId } satisfies ResumeSendQueueRequest : undefined;
      const r = await window.api.invoke(ch[action]!, input) as { success: boolean; error?: string };
      if (!r?.success) { message.error(r?.error || "操作失败"); return; }
      if (action === "start") message.success("已开始发送");
      void invalidateDomain(qc, "send");
    } catch (err) {
      message.error(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPendingAction(null);
    }
  };

  const control = async (id: string, action: "pause" | "resume" | "stop" | "restart", name: string) => {
    if (pendingAction) return;
    const verb = action === "pause" ? "暂停" : action === "resume" ? "启动" : action === "restart" ? "再启动" : "终止";
    setPendingAction({ campaignId: id, action });
    try {
      const r = await window.api.invoke("send:campaignControl", { campaignId: id, action }) as { success: boolean; error?: string };
      void invalidateDomain(qc, "send");
      if (!r?.success) { message.warning(r?.error || `${verb}失败`); return; }
      message.success(`已${verb}「${name}」`);
    } catch (err) {
      message.error(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPendingAction(null);
    }
  };

  /** 删除任务（触点账本一起删，发送历史保留）；running/paused 主进程会拒删并说明 */
  const remove = async (id: string, name: string) => {
    try {
      const r = await window.api.invoke("send:campaignDelete", id) as { success: boolean; error?: string };
      void invalidateDomain(qc, "send");
      if (!r?.success) { message.warning(r?.error || "删除失败"); return; }
      if (drawerId === id) setDrawerId(null);
      message.success(`已删除任务「${name}」，发送历史保留`);
    } catch (err) {
      message.error(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** 删除入口只在 draft/done/stopped 出现：运行中的任务要先终止（在途批次回调要靠 campaignId 找任务） */
  const deleteOp = (r: CampaignRow) => (
    <Popconfirm title={`删除任务「${r.name}」？`} description="名单与触点一并删除，发送历史保留"
      okText="删除" okType="danger" cancelText="取消"
      onConfirm={() => { void remove(r.id, r.name); }}>
      <Button size="small" danger disabled={!!pendingAction} style={{ fontSize: 12 }} icon={<DeleteOutlined />}
        onClick={e => { e.stopPropagation(); }}>删除</Button>
    </Popconfirm>
  );

  const cardOps = (r: CampaignRow) => {
    const busy = !!pendingAction;
    const cardAction = pendingAction?.campaignId === r.id ? pendingAction.action : null;
    if (r.status === "draft") {
      return (
        <>
          <Button size="small" type="primary" style={{ fontSize: 12 }} icon={<RocketOutlined />}
            loading={cardAction === "resume"} disabled={busy && cardAction !== "resume"}
            onClick={e => { e.stopPropagation(); void control(r.id, "resume", r.name); }}>启动</Button>
          <Button size="small" style={{ fontSize: 12 }} icon={<EditOutlined />} disabled={busy}
            onClick={e => { e.stopPropagation(); onEdit(r.id); }}>编辑</Button>
          <Tooltip title="终止后待发触点全部清空，不可恢复">
            <Button size="small" danger style={{ fontSize: 12 }} disabled={busy} loading={cardAction === "stop"}
              onClick={e => { e.stopPropagation(); void control(r.id, "stop", r.name); }}>终止</Button>
          </Tooltip>
          {deleteOp(r)}
        </>
      );
    }
    if (r.status === "running" || r.status === "paused") {
      const queuedWaiting = (r.status === "running" || r.status === "paused") && r.queuedGroups > 0 && !isRunning;
      const dueWaiting = r.status === "running" && r.queuedGroups === 0 && !!r.nextTouchAt && new Date(r.nextTouchAt).getTime() <= clockNow;
      return (
        <>
          {queuedWaiting && (
            <Button size="small" type="primary" icon={<PlayCircleOutlined />}
              loading={cardAction === "engine-start"} disabled={busy && cardAction !== "engine-start"}
              onClick={e => { e.stopPropagation(); void engine("start", r.id); }}>开始发送</Button>
          )}
          {dueWaiting && (
            <Button size="small" type="primary" icon={<ClockCircleOutlined />}
              loading={cardAction === "resume"} disabled={busy && cardAction !== "resume"}
              onClick={e => { e.stopPropagation(); void control(r.id, "resume", r.name); }}>立即准备本轮</Button>
          )}
          {r.status === "running" ? (
            !queuedWaiting && !dueWaiting && <Button size="small" style={{ fontSize: 12 }} disabled={busy} loading={cardAction === "pause"} icon={<PauseCircleOutlined />}
              onClick={e => { e.stopPropagation(); void control(r.id, "pause", r.name); }}>暂停</Button>
          ) : (
            !queuedWaiting && <Button size="small" style={{ fontSize: 12 }} disabled={busy && cardAction !== "resume"} loading={cardAction === "resume"} icon={<PlayCircleOutlined />}
              onClick={e => { e.stopPropagation(); void control(r.id, "resume", r.name); }}>恢复</Button>
          )}
          <Tooltip title="终止后待发触点全部清空，不可恢复">
            <Button size="small" danger style={{ fontSize: 12 }} disabled={busy} loading={cardAction === "stop"} icon={<StopOutlined />}
              onClick={e => { e.stopPropagation(); void control(r.id, "stop", r.name); }}>终止</Button>
          </Tooltip>
        </>
      );
    }
    if (r.status === "done") {
      return (
        <>
          <Tooltip title="开启新周期：退信/退订阅户保持终态，其余触点重置重发；上周期的固定内容已清空，需先编辑补好新内容">
            <Button size="small" style={{ fontSize: 12 }} icon={<RocketOutlined />}
              loading={cardAction === "restart"} disabled={busy && cardAction !== "restart"}
              onClick={e => { e.stopPropagation(); void control(r.id, "restart", r.name); }}>再启动新周期</Button>
          </Tooltip>
          {deleteOp(r)}
        </>
      );
    }
    // stopped（及任何未知终态）：只剩删除——不留删除入口这任务就永远删不掉
    return deleteOp(r);
  };

  const targetColumns: ColumnsType<TargetRow> = [
    { title: "联系人", dataIndex: "name", key: "name", width: 150, ellipsis: true,
      render: (v: string, r) => <span className="text-[11px]">{v || r.email}</span> },
    { title: "邮箱", dataIndex: "email", key: "email", ellipsis: true,
      render: (v: string) => <span className="text-[10px] font-mono text-gray-500">{v}</span> },
    { title: "状态", dataIndex: "status", key: "status", width: 86,
      render: (v: string) => { const m = TARGET_STATUS[v] ?? { color: "default", label: v }; return <Tag color={m.color} className="!my-0 !text-[10px]">{m.label}</Tag>; } },
    { title: "轮次", dataIndex: "round", key: "round", width: 52,
      render: (v: number) => <span className="text-[11px] font-mono">{v}</span> },
    { title: "下次触达", dataIndex: "nextTouchAt", key: "nextTouchAt", width: 110,
      render: (v: string | null) => <span className="text-[10px] font-mono text-gray-500">{fmtTime(v)}</span> },
    { title: "上次发出", dataIndex: "lastSentAt", key: "lastSentAt", width: 110,
      render: (v: string | null) => <span className="text-[10px] font-mono text-gray-500">{fmtTime(v)}</span> },
  ];

  const queueColumns: ColumnsType<QueueGroupRow> = [
    { title: "组（公司）", dataIndex: "companyName", key: "companyName", ellipsis: true,
      render: (v: string) => <span className="text-[11px]">{v || "—"}</span> },
    { title: "收件", dataIndex: "recipientCount", key: "recipientCount", width: 64,
      render: (v: number) => <span className="text-[11px] font-mono">{v} 封</span> },
    { title: "状态", dataIndex: "status", key: "status", width: 80,
      render: (v: string) => { const m = GROUP_STATUS[v] ?? { color: "default", label: v }; return <Tag color={m.color} className="!my-0 !text-[10px]">{m.label}</Tag>; } },
    { title: "发件账号", dataIndex: "accountEmail", key: "accountEmail", width: 170, ellipsis: true,
      render: (v: string | null) => <span className="text-[10px] font-mono text-gray-500">{v ?? "—"}</span> },
    { title: "发出时间", dataIndex: "sentAt", key: "sentAt", width: 105,
      render: (v: string | null) => <span className="text-[10px] font-mono text-gray-500">{fmtTime(v)}</span> },
    { title: "错误", dataIndex: "error", key: "error", ellipsis: true,
      render: (v: string | null) => v ? <Tooltip title={v}><span className="text-[10px] text-red-500 truncate">{v}</span></Tooltip> : <span className="text-[10px] text-gray-300">—</span> },
  ];

  // ── 抽屉里的引擎状态条（全局单引擎；从任务卡片点进来看到的就是它的运行情况） ──
  const isRunning = status?.isRunning ?? false;
  const isPaused = status?.isPaused ?? false;
  const engineBusy = isRunning || totalQueuedGroups > 0;

  return (
    <div className="pt-2 space-y-3">
      <div className="flex items-center justify-between border-b border-gray-100 pb-3">
        <div className="flex items-baseline gap-3 text-[12px] text-gray-500">
          <strong className="text-[15px] font-semibold text-gray-900">开发任务</strong>
          <span>{rows.length} 个任务</span>
          {dryRun && <Tooltip title="测试模式：内部闭环，不外发">
            <span className="inline-block h-2 w-2 rounded-full bg-amber-400" role="img" aria-label="测试模式：内部闭环，不外发" />
          </Tooltip>}
        </div>
        <Button type="primary" size="small" icon={<PlusOutlined />} onClick={onCreate}>创建任务</Button>
      </div>

      {/* 任务组卡片网格（整卡可点 → 查看详情抽屉） */}
      {rows.length === 0 && !isLoading ? (
        <Card>
          <Empty description="还没有开发任务 — 点右上角「创建任务」配置你的第一个任务组，或到 AI 助手说「给巴西的冷客户自动跟进」" />
        </Card>
      ) : (
        <div className={`grid gap-3 ${rows.length === 1 ? 'max-w-[820px] grid-cols-1' : 'grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3'}`}>
          {rows.map(r => {
            const runtime = status?.campaigns?.find(item => item.campaignId === r.id);
            const taskRunning = runtime?.isRunning ?? false;
            const activelySending = taskRunning && !runtime?.isPaused;
            const runtimeDelayLeft = runtime?.delayUntil
              ? Math.max(0, Math.ceil((new Date(runtime.delayUntil).getTime() - clockNow) / 1000))
              : 0;
            const sendingNow = activelySending && runtimeDelayLeft === 0;
            const waitingToSend = activelySending && runtimeDelayLeft > 0;
            const baseStatus = STATUS_TAG[r.status] ?? { color: "default", label: r.status };
            const st = sendingNow
              ? { color: "processing", label: "发送中" }
              : waitingToSend
                ? {
                    color: "processing",
                    label: runtime?.delayReason === "rate"
                      ? `安全冷却 ${fmtDelay(runtimeDelayLeft)}`
                      : runtime?.delayReason === "window"
                        ? `等待发送时段 ${fmtDelay(runtimeDelayLeft)}`
                        : `组间等待 ${fmtDelay(runtimeDelayLeft)}`,
                  }
              : r.status === "running" && r.queuedGroups > 0 && !isRunning
                ? { color: "default", label: "待开始" }
                : baseStatus;
            const planned = r.touchesPlanned;
            const remain = Math.max(0, planned - r.touchesSent);
            const roundNo = r.nextRound ?? Math.max(1, Math.ceil(r.touchesSent / Math.max(1, r.total)));
            const roundSent = Math.max(0, Math.min(r.total, r.touchesSent - (roundNo - 1) * r.total));
            const roundRemain = Math.max(0, r.total - roundSent);
            const pct = r.total > 0 ? Math.min(100, Math.round((roundSent / r.total) * 100)) : 0;
            const drained = planned > 0 && remain === 0;
            return (
              <article key={r.id}
                aria-busy={!!pendingAction}
                onClick={() => { if (!pendingAction) setDrawerId(r.id); }}
                className={`cursor-pointer rounded-lg border border-gray-200 bg-white p-3 transition-colors hover:bg-gray-50 ${pendingAction ? "cursor-wait" : ""}`}>
                <div className="flex items-start gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-[14px] font-semibold text-gray-900" title={r.name}>{r.name}</h3>
                      <span
                        className={`inline-flex flex-none items-center gap-1.5 text-[11px] ${sendingNow ? "text-teal-700" : waitingToSend ? "text-amber-700" : "text-gray-500"}`}
                        data-campaign-send-state={sendingNow ? "sending" : waitingToSend ? "waiting" : "idle"}
                        aria-live="polite">
                        {sendingNow
                          ? <LoadingOutlined spin className="text-teal-600" aria-label="正在发送" />
                          : waitingToSend
                            ? <ClockCircleOutlined className="text-amber-600" aria-label={st.label} />
                            : <span className="h-1.5 w-1.5 rounded-full bg-gray-300" aria-hidden="true" />}
                        {st.label}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-gray-400">{r.total} 人 · {r.planRounds} 轮 · 总进度 {r.touchesSent}/{planned}</div>
                  </div>
                  <div className="ml-auto flex flex-none items-center gap-3">
                    <time className="text-[10px] text-gray-400">{fmtTime(r.createdAt)}</time>
                    <div className="flex flex-wrap justify-end gap-1">{cardOps(r)}</div>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-3 text-[11px] text-gray-500">
                  <span className="flex-none tabular-nums">第 {roundNo} 轮 <b className="font-medium text-gray-700">{roundSent}/{r.total}</b></span>
                  <div className="min-w-[120px] flex-1">
                    <Progress percent={pct} size="small" showInfo={false}
                      status={r.status === "stopped" ? "normal" : drained ? "success" : activelySending ? "active" : "normal"} />
                  </div>
                  <span className="flex-none tabular-nums text-gray-400">{r.queuedGroups > 0 ? `队列 ${r.queuedGroups}` : drained ? '无待发' : `待发 ${roundRemain}`}</span>
                </div>

                {(r.replied > 0 || r.bounced > 0 || r.autoreply > 0 || r.unsubscribed > 0 || r.skipped > 0) && <div className="mt-2 flex flex-wrap gap-1">
                  {r.replied > 0 && <button type="button" className="border-0 bg-transparent p-0 cursor-pointer" title="查看任务已收到邮件" aria-label={`查看任务已收到邮件 ${r.replied} 封`} onClick={event => { event.stopPropagation(); openCampaignInbox(r.id, "replied"); }}><Tag color="green" className="!my-0 !text-[10px] !mr-0">已收到 {r.replied}</Tag></button>}
                  {r.bounced > 0 && <button type="button" className="border-0 bg-transparent p-0 cursor-pointer" title="查看任务退信" aria-label={`查看任务退信 ${r.bounced} 封`} onClick={event => { event.stopPropagation(); openCampaignInbox(r.id, "bounced"); }}><Tag color="orange" className="!my-0 !text-[10px] !mr-0">退信 {r.bounced}</Tag></button>}
                  {r.autoreply > 0 && <button type="button" className="border-0 bg-transparent p-0 cursor-pointer" title="查看任务自动回复" aria-label={`查看任务自动回复 ${r.autoreply} 封`} onClick={event => { event.stopPropagation(); openCampaignInbox(r.id, "autoreply"); }}><Tag color="orange" className="!my-0 !text-[10px] !mr-0">自动回复 {r.autoreply}</Tag></button>}
                  {r.unsubscribed > 0 && <Tag className="!my-0 !text-[10px]">退订 {r.unsubscribed}</Tag>}
                  {r.skipped > 0 && <Tag className="!my-0 !text-[10px]">跳过 {r.skipped}</Tag>}
                </div>}
              </article>
            );
          })}
        </div>
      )}

      {/* 卡片展开：运行情况（队列组 + 引擎）+ 触点明细 */}
      <Drawer
        rootClassName="app-drawer-below-titlebar"
        title={detail?.campaign ? `${detail.campaign.name} · 详情` : "任务详情"}
        placement="right"
        width={780}
        open={!!drawerId}
        onClose={() => setDrawerId(null)}
      >
        {detail?.campaign && (
          <div className="mb-3 flex items-center gap-2 flex-wrap text-[11px] text-gray-600">
            <Tag color={STATUS_TAG[detail.campaign.status]?.color} className="!my-0">
              {STATUS_TAG[detail.campaign.status]?.label ?? detail.campaign.status}
            </Tag>
            <span>{detail.campaign.planRounds} 轮计划</span>
            <span className="text-gray-300">·</span>
            <span>已发 {detail.campaign.touchesSent}/{detail.campaign.touchesPlanned} 封</span>
            <span className="text-gray-300">·</span>
            <span>{detail.campaign.autoSend ? "无人值守" : "每轮手动开始"}</span>
            {detail.raw?.accountPolicy === "fixed" && <Tag className="!my-0">指定账号</Tag>}
            <Button size="small" type="text" icon={<MailOutlined />} className="ml-auto" onClick={() => openCampaignInbox(detail.campaign!.id)}>查看任务邮件</Button>
          </div>
        )}

        {/* 引擎状态条（全局单引擎；从这里控制发送的开始/暂停/取消） */}
        {engineBusy ? (
          <div className="mb-3 flex items-center justify-between gap-3 border-b border-gray-100 pb-3">
            <div className="flex items-center gap-2 text-xs text-gray-600 min-w-0">
              {isRunning && !isPaused && (
                <>
                  {status?.delayReason === "window"
                    ? <><ClockCircleOutlined className="text-teal-500" /> 未到发送时段 — 到点自动开始</>
                    : status?.delayReason === "rate"
                      ? <><ClockCircleOutlined className="text-teal-500" /> 按安全发信节奏等待 {fmtDelay(delayLeft)}</>
                    : delayLeft > 0
                      ? <><ClockCircleOutlined className="text-teal-500" /> 组间等待 {fmtDelay(delayLeft)}</>
                      : <><LoadingOutlined className="text-blue-500" spin /> 正在发送</>}
                  <span className="text-gray-400">{status?.sentCount ?? 0}/{status?.totalItems ?? 0} 组</span>
                  {status?.currentItem && (
                    <span className="truncate text-gray-500">当前：{status.currentItem.companyName}</span>
                  )}
                </>
              )}
              {isRunning && isPaused && status?.pausedReason === "sender_block" && (
                <div className="min-w-0">
                  <div className="text-red-700 font-medium text-xs">发信被服务商反垃圾/限流拦截，整批已暂停（未发送的组都还在队列里）。</div>
                  <div className="text-[11px] text-red-600/80">被拦账号已摘出轮换，24 小时后自动放回；建议改内容/调长组间暂停再恢复。</div>
                </div>
              )}
              {isRunning && isPaused && status?.pausedReason !== "sender_block" && (
                <><PauseCircleOutlined className="text-gray-500" /> 已暂停 — {status?.sentCount ?? 0}/{status?.totalItems ?? 0} 组</>
              )}
              {!isRunning && totalQueuedGroups > 0 && (
                <>共 {totalQueuedGroups} 组待发送 — 到期触点已入队</>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {isRunning ? (
                <>
                  <Button size="small" icon={isPaused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                    disabled={!!pendingAction}
                    loading={pendingAction?.action === (isPaused ? "engine-resume" : "engine-pause")}
                    onClick={() => { void engine(isPaused ? "resume" : "pause"); }}>
                    {isPaused ? "恢复" : "暂停"}
                  </Button>
                  <Tooltip title="取消后已发保留，未发丢弃">
                    <Button size="small" danger icon={<StopOutlined />}
                      disabled={!!pendingAction} loading={pendingAction?.action === "engine-cancel"}
                      onClick={() => { void engine("cancel"); }}>取消发送</Button>
                  </Tooltip>
                </>
              ) : (
                <Button size="small" type="primary" icon={<PlayCircleOutlined />}
                  disabled={!!pendingAction} loading={pendingAction?.action === "engine-start"}
                  onClick={() => { void engine("start", detail?.campaign?.id); }}>开始发送</Button>
              )}
            </div>
          </div>
        ) : (
          <div className="mb-3 text-[11px] text-gray-400">发送引擎空闲 — 到期触点会自动准备本轮，也可以点卡片上的按钮立即准备。</div>
        )}

        {/* 本任务队列组（卡片背后的后台） */}
        <div className="mb-1 text-[12px] font-medium text-gray-700">发送队列 · 本任务 {detail?.queue.length ?? 0} 组</div>
        <Table<QueueGroupRow>
          dataSource={detail?.queue ?? []}
          rowKey="id"
          size="small"
          loading={detailLoading}
          pagination={{ pageSize: 10, size: "small", showSizeChanger: false }}
          columns={queueColumns}
        />

        {/* 触点明细 */}
        <div className="mt-4 mb-1 text-[12px] font-medium text-gray-700">触点名单 · {detail?.targets.length ?? 0} 人</div>
        <Table<TargetRow>
          dataSource={detail?.targets ?? []}
          rowKey="contactId"
          size="small"
          loading={detailLoading}
          pagination={{ pageSize: 50, size: "small", showSizeChanger: false }}
          columns={targetColumns}
        />
      </Drawer>
    </div>
  );
}
