import type { CenterContactRef } from "../../../shared/online-crm";
import { invalidateDomain } from "../../lib/cacheDeps";
import { useEffect, useRef, useState } from "react";
import { Button, Card, Input, InputNumber, Modal, Segmented, Select, Steps, Switch, Tag, message } from "antd";
import { PlusOutlined, DeleteOutlined } from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ContactPicker } from "./ContactPicker";
import { takeDevLetterPreset, takeLeadPlanDraft } from "../../lib/homeCards";
import { nextCampaignName } from "../../../shared/campaign-name";
import { hasPersonalizationVariables } from "../../../shared/template-variables";
import { RichTextEditor, type RichTextEditorHandle, type TemplateVariable } from "../../components/RichTextEditor";

/**
 * 开发任务创建向导（定时器式任务组营销）：子窗口内完成 5 步 —— 选人 → 发送模式 → 触点计划 → 定时与账号 → 确认。
 * 「添加任务」= 创建草稿（不排触点），启动由用户在任务卡片上手动点；提交走 send:campaignCreate（startNow=false），
 * 编辑草稿走 send:campaignUpdateDraft。引擎不动：任务只是"策源"，启动后到期触点由常驻调度器喂进既有队列。
 */

const STAGE_OPTIONS = [
  { value: "initial", label: "初次接触" },
  { value: "followup1", label: "跟进 1" },
  { value: "followup2", label: "跟进 2" },
  { value: "closing", label: "促单" },
  { value: "reactivate", label: "激活" },
];
const STAGE_LABELS: Record<string, string> = Object.fromEntries(STAGE_OPTIONS.map(o => [o.value, o.label]));
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${String(h).padStart(2, "0")}:00` }));
const TEMPLATE_VARIABLES: TemplateVariable[] = [
  { key: "firstName", label: "名字" },
  { key: "lastName", label: "姓氏" },
  { key: "company", label: "公司" },
];

type TouchMode = "fixed" | "userTpl" | "adaptive" | "system";
const MODE_CARDS: Array<{ key: TouchMode; title: string; desc: string }> = [
  { key: "fixed", title: "固定内容", desc: "自己粘贴主题与正文；单独发送支持变量，BCC 使用共享内容" },
  { key: "userTpl", title: "用户模板", desc: "用素材库模板，按阶段/语言自动匹配（模板可随时改，每轮入队取最新）" },
  { key: "adaptive", title: "自适应", desc: "同一匹配范围内随机取一条用户模板发信——多轮触达内容轮换，模板增删即时生效" },
  { key: "system", title: "系统句库", desc: "程序内置多语言句库（EN/ES/PT），按联系人类型+阶段自动组装" },
];

interface RoundDraft {
  stage: string;
  delayDays: number;
  mode: TouchMode;
  subject: string;
  body: string;
  cc?: string;                     // 固定内容的抄送（每轮可不同；发信时 CC 对客户可见）
  templateId?: number;
}

interface Template {
  id: number; name: string; language: string; subject: string; body: string;
  category: string | null; stage: string | null; version: number;
}

interface PreviewData {
  total: number; eligible: number; excluded: number; reachedReplied: number;
  sample: Array<{ id: number; name: string; email: string }>;
}

interface DetailResult {
  success: boolean; error?: string;
  data?: {
    campaign: { id: string; name: string; status: string; autoSend: boolean } | null;
    targets: Array<{ contactId: number; centerReference?: CenterContactRef }>;
    raw: {
      touches: Array<{ stage: string; delayDays: number; mode?: TouchMode; templateId?: number; content?: { subject: string; body: string; cc?: string } }>;
      accountPolicy: "rotate" | "fixed";
      accountIds: number[];
      schedule: { windowStartHour?: number; windowEndHour?: number };
      autoSend: boolean;
      sendMode?: "individual" | "bcc";
    } | null;
  };
}

const newRound = (stage: string, delayDays: number, mode: TouchMode): RoundDraft =>
  ({ stage, delayDays, mode, subject: "", body: "" });

export interface CampaignWizardPreset {
  contactIds: number[];
  centerRefs: CenterContactRef[];
  note: string;
}

export function CampaignWizard({ open, draftId, initialPreset, onClose, onDone }: {
  open: boolean; draftId: string | null; initialPreset?: CampaignWizardPreset | null;
  onClose: () => void; onDone: () => void;
}) {
  const [step, setStep] = useState(0);
  const [presetNote, setPresetNote] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [centerRefs, setCenterRefs] = useState<CenterContactRef[]>([]);
  const [mode, setMode] = useState<TouchMode>("system");
  const [name, setName] = useState("");
  const [rounds, setRounds] = useState<RoundDraft[]>([newRound("initial", 0, "system"), newRound("followup1", 5, "system")]);
  const [autoSend, setAutoSend] = useState(true);
  const [acctMode, setAcctMode] = useState<"rotate" | "fixed">("rotate");
  // 投递方式（用户拍板）：individual=每人单独一封（收件人走 To，像人工手发）；bcc=合并一封（互不可见）
  const [sendMode, setSendMode] = useState<"individual" | "bcc">("individual");
  const [acctIds, setAcctIds] = useState<number[]>([]);
  const [winEnabled, setWinEnabled] = useState(false);
  const [winStart, setWinStart] = useState(9);
  const [winEnd, setWinEnd] = useState(18);
  const [submitting, setSubmitting] = useState(false);
  const subjectInputs = useRef(new Map<number, HTMLInputElement>());
  const bodyEditors = useRef(new Map<number, RichTextEditorHandle>());
  const activeTextTarget = useRef<{ roundIndex: number; field: "subject" | "body"; start: number; end: number } | null>(null);
  const qc = useQueryClient();

  const { data: templateData } = useQuery({
    queryKey: ["templates"],
    queryFn: () => window.api.invoke("templates:list") as Promise<{ success: boolean; data?: Template[] }>,
  });
  const { data: accountsData } = useQuery({
    queryKey: ["accounts"],
    queryFn: () => window.api.invoke("accounts:list") as Promise<{ success: boolean; data?: Array<{ id: number; email: string; isActive?: boolean }> }>,
  });
  const templates = templateData?.success ? templateData.data || [] : [];
  const accounts = accountsData?.success ? accountsData.data || [] : [];
  const activeAccounts = accounts.filter(account => account.isActive !== false);
  const activeAccountIds = new Set(activeAccounts.map(account => account.id));
  const accountReady = activeAccounts.length > 0 && (acctMode === "rotate" || acctIds.some(id => activeAccountIds.has(id)));
  const { data: campaignsData } = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => window.api.invoke("send:campaigns") as Promise<{ success: boolean; data?: Array<{ name: string }> }>,
  });
  const automaticName = nextCampaignName(campaignsData?.success ? (campaignsData.data || []).map(row => row.name) : []);
  const effectiveName = name.trim() || automaticName;
  const roundHasPersonalization = (round: RoundDraft): boolean => {
    if (round.mode === "fixed") return hasPersonalizationVariables(round.subject, round.body);
    if (round.mode === "userTpl") {
      const template = templates.find(item => item.id === round.templateId);
      return hasPersonalizationVariables(template?.subject, template?.body);
    }
    if (round.mode === "adaptive") {
      return templates.some(template => (template.stage ?? "") === round.stage
        && hasPersonalizationVariables(template.subject, template.body));
    }
    return false;
  };
  const bccVariableRounds = sendMode === "bcc"
    ? rounds.flatMap((round, index) => roundHasPersonalization(round) ? [index + 1] : [])
    : [];

  // 草稿编辑：拉详情预填（名单/计划/账号/调度全量回填，保存时全量替换）
  useEffect(() => {
    if (!open || !draftId) return;
    void (async () => {
      const r = await window.api.invoke("send:campaignDetail", draftId) as DetailResult;
      if (!r?.success || !r.data?.raw) { message.error(r?.error || "草稿读取失败"); return; }
      const { raw, campaign, targets } = r.data;
      setName(campaign?.name ?? "");
      setSelectedIds(targets.map(t => t.contactId));
      setCenterRefs(targets.flatMap(t => t.centerReference ? [t.centerReference] : []));
      setRounds(raw.touches.map(t => ({
        stage: t.stage, delayDays: t.delayDays ?? 0,
        mode: t.mode ?? "system",
        subject: t.content?.subject ?? "", body: t.content?.body ?? "",
        cc: t.content?.cc ?? "", templateId: t.templateId,
      })));
      setAutoSend(raw.autoSend);
      setAcctMode(raw.accountPolicy);
      setAcctIds(raw.accountIds);
      const s = raw.schedule;
      if (s?.windowStartHour !== undefined && s?.windowEndHour !== undefined) {
        setWinEnabled(true);
        setWinStart(s.windowStartHour);
        setWinEnd(s.windowEndHour);
      }
      if (raw.touches[0]?.mode) setMode(raw.touches[0].mode);
      if (raw.sendMode) setSendMode(raw.sendMode);
    })();
  }, [open, draftId]);

  // 首页「自动开发信」推荐名单接住（一次性交接，读走即删；仅在新建时）
  useEffect(() => {
    if (!open || draftId) return;
    const p = takeDevLetterPreset();
    if (p?.ids.length) {
      setSelectedIds(p.ids);
      if (p.centerRefs.length === p.ids.length) setCenterRefs(p.centerRefs);
      setPresetNote(p.note);
    }
    const ai = takeLeadPlanDraft();
    if (ai) {
      setMode("fixed");
      setRounds(prev => {
        const first = prev[0] ?? newRound("cold", 0, "fixed");
        return [{ ...first, mode: "fixed", subject: ai.subject, body: ai.body }, ...prev.slice(1)];
      });
      setPresetNote(ai.note);
    }
  }, [open, draftId]);

  useEffect(() => {
    if (!open || draftId || !initialPreset?.contactIds.length) return;
    setSelectedIds([...initialPreset.contactIds]);
    setCenterRefs(initialPreset.centerRefs.length === initialPreset.contactIds.length ? [...initialPreset.centerRefs] : []);
    setPresetNote(initialPreset.note);
    setStep(1);
  }, [open, draftId, initialPreset]);

  const setRound = (i: number, patch: Partial<RoundDraft>) =>
    setRounds(prev => prev.map((r, idx) => idx === i ? { ...r, ...patch } : r));

  const rememberSubjectCaret = (roundIndex: number, input: HTMLInputElement) => {
    activeTextTarget.current = {
      roundIndex,
      field: "subject",
      start: input.selectionStart ?? input.value.length,
      end: input.selectionEnd ?? input.selectionStart ?? input.value.length,
    };
  };

  const insertVariable = (roundIndex: number, variable: TemplateVariable) => {
    const active = activeTextTarget.current;
    if (active?.roundIndex === roundIndex && active.field === "subject") {
      const input = subjectInputs.current.get(roundIndex);
      if (input) {
        const start = Math.min(active.start, input.value.length);
        const end = Math.min(active.end, input.value.length);
        const token = `{{${variable.key}}}`;
        setRound(roundIndex, { subject: `${input.value.slice(0, start)}${token}${input.value.slice(end)}` });
        requestAnimationFrame(() => {
          const caret = start + token.length;
          input.focus();
          input.setSelectionRange(caret, caret);
          rememberSubjectCaret(roundIndex, input);
        });
        return;
      }
    }
    bodyEditors.current.get(roundIndex)?.insertVariable(variable, active?.roundIndex === roundIndex && active.field === "body");
  };

  /** 全局模式切换：所有轮次一起改（用户在向导第 2 步做的是全局决策） */
  const applyMode = (m: TouchMode) => {
    setMode(m);
    setRounds(prev => prev.map(r => ({ ...r, mode: m })));
  };

  // ── 步骤守卫 ──
  const canNext = [
    selectedIds.length > 0,                                          // 1 选人
    true,                                                            // 2 模式
    rounds.length > 0 && rounds.every(r => r.stage),                 // 3 计划
    accountReady && bccVariableRounds.length === 0,                    // 4 定时账号
    true,                                                            // 5 确认
  ][step] ?? false;

  /** 各步必填是否配齐（步骤条向前跳步用；向后回看永不拦） */
  const stepReady = (i: number): boolean => {
    if (i <= 0) return true;
    if (i === 1) return selectedIds.length > 0;
    if (i === 2) return true;
    if (i === 3) return rounds.length > 0 && rounds.every(r => !!r.stage && !roundInvalid(r));
    return accountReady && bccVariableRounds.length === 0
      && rounds.length > 0 && rounds.every(r => !!r.stage && !roundInvalid(r));
  };
  const goStep = (i: number) => {
    if (i === step) return;
    if (i < step) { setStep(i); return; }
    if (!stepReady(i)) {
      message.warning(bccVariableRounds.length
        ? "BCC 使用共享内容，请先删除个性化变量或改用单独发送"
        : rounds.some(roundInvalid) ? "有轮次的内容/模板没填完（第 3 步）" : "还有必填项没配齐");
      return;
    }
    setStep(i);
  };

  const roundInvalid = (r: RoundDraft): boolean =>
    r.mode === "fixed" ? !r.subject.trim() || !r.body.trim() : r.mode === "userTpl" && !r.templateId;

  const buildTouches = () => rounds.map(r => ({
    // fixed 内容完全用户自定，阶段不参与内容生成（后端 resolveTouchContent 在 fixed 分支直接取内容快照）——
    // 向导里也不再让用户选阶段，这里兜底 cold 满足后端「stage 非空字符串」的入参校验
    stage: r.mode === "fixed" ? "cold" : r.stage,
    delayDays: r.delayDays,
    mode: r.mode,
    ...(r.mode === "fixed" ? { content: { subject: r.subject, body: r.body, ...(r.cc?.trim() ? { cc: r.cc.trim() } : {}) } } : {}),
    ...(r.mode === "userTpl" && r.templateId ? { templateId: r.templateId } : {}),
  }));

  // step5 资格预览（资格闸已解除：已触达/已回复照常入队，只报计数提示发不发由用户定）
  const { data: previewData } = useQuery({
    queryKey: ["campaign", "preview", draftId ?? "new", selectedIds, centerRefs],
    queryFn: () => window.api.invoke("send:campaignPreview", { contactIds: selectedIds, ...(!draftId || centerRefs.length ? { centerContactRefs: centerRefs } : {}) }) as Promise<{ success: boolean; data?: PreviewData }>,
    enabled: step === 4 && selectedIds.length > 0,
  });
  const preview = previewData?.success ? previewData.data : null;

  /** 添加任务 = 创建草稿（不排触点）；启动由用户在任务卡片上手动点（startNow 恒 false） */
  const submit = async () => {
    if (!accountReady) { message.warning("没有可用发信账号，请先在设置中启用邮箱账号"); return; }
    if (rounds.some(roundInvalid)) { message.warning("有轮次的内容/模板未填完（第 3 步）"); setStep(2); return; }
    if (bccVariableRounds.length) {
      message.warning(`BCC 使用共享内容，第 ${bccVariableRounds.join("、")} 轮含个性化变量；请删除变量或改用单独发送`);
      setStep(2);
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        contactIds: selectedIds,
        ...(!draftId || centerRefs.length ? { centerContactRefs: centerRefs } : {}),
        touches: buildTouches(),
        autoSend, sendMode,
        accountPolicy: { mode: acctMode, ...(acctMode === "fixed" ? { accountIds: acctIds } : {}) },
        schedule: winEnabled && winStart !== winEnd ? { windowStartHour: winStart, windowEndHour: winEnd } : {},
        ...(draftId ? { campaignId: draftId } : {}),
      };
      // 只添加不启动：任何 IPC 异常必须显形（曾被静默吞掉 → 按钮"点不动"无任何反馈）
      const ch = draftId ? "send:campaignUpdateDraft" : "send:campaignCreate";
      const r = await window.api.invoke(ch, { ...payload, startNow: false }) as
        { success: boolean; error?: string; data?: { name: string; eligible: number; excluded: number } };
      if (!r?.success) { message.error(r?.error || "保存失败"); return; }
      const eligible = r.data?.eligible ?? selectedIds.length;
      const finalName = r.data?.name || effectiveName;
      message.success(`已添加任务「${finalName}」：${eligible} 人 × ${rounds.length} 轮——到任务卡片点「启动」开始执行`);
      // 名单已归属任务 → 首页推荐与选人器灰显一起重算（漏一条就会"还在推荐同一批人"，规范 §5）
      void invalidateDomain(qc, "send");
      onDone();
    } catch (err) {
      message.error(`提交失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const modeLabel = MODE_CARDS.find(m => m.key === mode)?.title ?? mode;
  /** 该阶段可用模板条数（templates:list 只回启用中的模板）——自适应模式的每轮提示 */
  const stageTplCount = (stage: string) => templates.filter(t => (t.stage ?? "") === stage).length;

  return (
    <Modal
      open={open}
      onCancel={() => { if (!submitting) onClose(); }}
      width="min(1000px, calc(100vw - 48px))"
      style={{ top: 24 }}
      title={
        <span className="text-[15px] font-semibold text-gray-800">{draftId ? "编辑任务草稿" : "创建开发任务"}</span>
      }
      footer={null}
      destroyOnHidden
      styles={{ body: { maxHeight: "calc(100vh - 96px)", overflowY: "auto", paddingTop: 12 } }}
    >
    <div className="space-y-4">
      {/* 步骤条本身即导航：hover 有反馈，向前跳步要先把必填项配齐（不再放「上一步」按钮） */}
      <Steps size="small" current={step} className="!max-w-2xl wizard-steps"
        onChange={goStep} items={[{ title: "选择联系人" }, { title: "发送模式" }, { title: "触点计划" }, { title: "定时与账号" }, { title: "确认" }]} />

      {step === 0 && (
        <>
          {presetNote && (
            <div className="flex items-center gap-2 text-[12px] text-gray-500 bg-teal-50/60 border border-teal-100 rounded px-3 py-1.5">
              <span>{presetNote}——已为你预选，模式与计划在后面几步确认。</span>
              <Button size="small" type="text" className="!text-[11px] !px-1"
                onClick={() => { setSelectedIds([]); setCenterRefs([]); setPresetNote(null); }}>清空重选</Button>
            </div>
          )}
          <ContactPicker resolvePreset={!draftId || centerRefs.length > 0} value={selectedIds} onChange={(ids, refs) => { setSelectedIds(ids); setCenterRefs(refs); }} onNext={() => setStep(1)} />
        </>
      )}

      {step === 1 && (
        <Card size="small" title={<span className="text-xs font-semibold text-gray-600">发送模式</span>}>
          <div className="flex flex-col gap-2">
            {presetNote && <div className="rounded-md bg-teal-50 px-3 py-2 text-[11px] text-teal-800">{presetNote}</div>}
            {MODE_CARDS.map(m => (
              <div key={m.key}
                className={`cursor-pointer rounded-lg border p-3 transition-colors ${mode === m.key ? "border-teal-400 bg-teal-50/50" : "border-gray-200 bg-white hover:border-gray-300"}`}
                onClick={() => applyMode(m.key)}>
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${mode === m.key ? "bg-teal-500" : "bg-gray-300"}`} />
                  <span className="text-xs font-medium text-gray-800">{m.title}</span>
                </div>
                <div className="text-[11px] text-gray-500 mt-1 pl-4">{m.desc}</div>
              </div>
            ))}
            <div className="flex justify-end pt-2">
              <Button type="primary" size="small" onClick={() => setStep(2)}>下一步</Button>
            </div>
          </div>
        </Card>
      )}

      {step === 2 && (
        <div className="space-y-3">
          {mode === "system" && (
            <div className="text-[11px] text-gray-400">内容由系统句库按联系人语言和阶段自动生成。</div>
          )}
          {mode === "adaptive" && (
            <div className="text-[11px] text-gray-400">每轮从该阶段模板中随机选择；没有模板时使用系统句库。</div>
          )}
          {rounds.map((r, i) => (
            <div key={i} className="rounded-lg border border-gray-200 bg-white p-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-gray-700">第 {i + 1} 轮</span>
                {mode !== "fixed" && (
                  <Select size="small" style={{ width: 120 }} value={r.stage}
                    options={STAGE_OPTIONS} onChange={v => setRound(i, { stage: v })} />
                )}
                {i === 0 ? (
                  <span className="text-[11px] text-gray-400">立即发送</span>
                ) : (
                  <span className="flex items-center gap-1 text-[11px] text-gray-500">
                    上一封后
                    <InputNumber size="small" min={1} max={60} value={r.delayDays}
                      onChange={v => setRound(i, { delayDays: Math.floor(Number(v) || 0) })} />
                    天
                  </span>
                )}
                <span className="flex-1" />
                {rounds.length > 1 && (
                  <Button size="small" type="text" danger icon={<DeleteOutlined />}
                    onClick={() => setRounds(prev => prev.filter((_, idx) => idx !== i))} />
                )}
              </div>
              {mode === "adaptive" && (
                <div className="text-[10px] text-gray-400 mt-1.5">
                  {stageTplCount(r.stage) > 0
                    ? `可用模板 ${stageTplCount(r.stage)} 条，每次随机选择`
                    : "暂无模板，将使用系统句库"}
                </div>
              )}
              {mode === "fixed" && (
                <div className="mt-2 space-y-2">
                  {sendMode === "individual" ? (
                    <div className="flex flex-wrap items-center gap-1" aria-label="插入变量">
                      {TEMPLATE_VARIABLES.map(variable => (
                        <Tag key={variable.key} title={`{{${variable.key}}}`}
                          className="!m-0 cursor-pointer select-none !border-teal-100 !bg-teal-50 !px-2 !py-0.5 !text-[10px] !text-teal-700"
                          onMouseDown={event => event.preventDefault()}
                          onClick={() => insertVariable(i, variable)}>
                          {variable.label}
                        </Tag>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[10px] text-amber-600" role="status">BCC 使用共享内容，不支持个性化变量</div>
                  )}
                  <Input size="small" placeholder="邮件主题"
                    value={r.subject}
                    onFocus={event => { subjectInputs.current.set(i, event.currentTarget); rememberSubjectCaret(i, event.currentTarget); }}
                    onSelect={event => rememberSubjectCaret(i, event.currentTarget)}
                    onKeyUp={event => rememberSubjectCaret(i, event.currentTarget)}
                    onMouseUp={event => rememberSubjectCaret(i, event.currentTarget)}
                    onChange={e => setRound(i, { subject: e.target.value })} />
                  <RichTextEditor
                    ref={handle => {
                      if (handle) bodyEditors.current.set(i, handle);
                      else bodyEditors.current.delete(i);
                    }}
                    variables={sendMode === "individual" ? TEMPLATE_VARIABLES : []}
                    onFocus={() => { activeTextTarget.current = { roundIndex: i, field: "body", start: 0, end: 0 }; }}
                    placeholder="粘贴正文、HTML 或图片"
                    value={r.body}
                    onChange={body => setRound(i, { body })}
                    style={{ minHeight: 96, maxHeight: 260, overflowY: "auto", border: "1px solid #d9d9d9", borderRadius: 6, padding: 8 }}
                  />
                  <Input size="small" placeholder="抄送（可选）" title="多个邮箱用逗号分隔，抄送方对客户可见"
                    value={r.cc ?? ""} onChange={e => setRound(i, { cc: e.target.value })} />
                </div>
              )}
              {mode === "userTpl" && (
                <div className="mt-2">
                  <Select size="small" style={{ width: "100%" }} allowClear placeholder="选择模板"
                    value={r.templateId}
                    options={templates.map(t => ({
                      value: t.id,
                      label: `${t.name}（${t.language}${t.stage ? ` · ${STAGE_LABELS[t.stage] ?? t.stage}` : ""}）`,
                    }))}
                    onChange={v => setRound(i, { templateId: v })} />
                  <div className="text-[10px] text-gray-400 mt-1">不选则按阶段和联系人语言自动匹配。</div>
                </div>
              )}
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <Button size="small" icon={<PlusOutlined />} disabled={rounds.length >= 6}
                onClick={() => setRounds(prev => [...prev, newRound("followup2", 5, mode)])}>
                添加一轮
              </Button>
              {rounds.some(roundInvalid) && <span className="truncate text-[11px] text-amber-600">内容未填完</span>}
            </div>
            <Button type="primary" size="small" disabled={!canNext || rounds.some(roundInvalid)}
              onClick={() => setStep(3)}>下一步</Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <Card size="small" title={<span className="text-xs font-semibold text-gray-600">定时器与发信账号</span>}
>
          <div className="space-y-4">
            <div>
              <div className="text-[11px] text-gray-500 mb-1">任务名</div>
              <Input size="small" style={{ width: 320 }} placeholder={`留空自动生成：${automaticName}`}
                value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <div className="text-[11px] text-gray-500 mb-1">发信账号</div>
              <div className="flex items-center gap-2 flex-wrap">
                <Select size="small" style={{ width: 160 }} value={acctMode}
                  onChange={v => setAcctMode(v)} options={[
                    { value: "rotate", label: "智能轮换" },
                    { value: "fixed", label: "仅用指定账号" },
                  ]} />
                {acctMode === "fixed" && (
                  <Select mode="multiple" size="small" style={{ minWidth: 280 }} allowClear
                    placeholder="选择发信账号（可多选）" value={acctIds} onChange={setAcctIds}
                    options={activeAccounts.map(a => ({ value: a.id, label: a.email }))} />
                )}
              </div>
              <div className="text-[10px] text-gray-400 mt-1">
                {acctMode === "rotate"
                  ? "健康账号自动轮换；熔断账号（反垃圾拦截）自动避让"
                  : "只用勾选的账号；指定账号全部熔断/停用时整批顺延次日，不静默换号"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-gray-500 mb-1">投递方式</div>
              <div className="flex items-center gap-2">
                <Segmented size="small" value={sendMode} onChange={v => setSendMode(v as "individual" | "bcc")}
                  options={[{ value: "individual", label: "单独发送（每人一封）" }, { value: "bcc", label: "合并一封（BCC）" }]} />
              </div>
              <div className="text-[10px] text-gray-400 mt-1">
                {sendMode === "individual"
                  ? "收件人走 To，像人工一封封发出去的邮件；同一公司多人也不会互相出现在一封里"
                  : "同组共用一封，收件人走 BCC 互不可见；使用共享内容，不支持个性化变量"}
              </div>
              {bccVariableRounds.length > 0 && (
                <div className="mt-1 text-[10px] text-amber-600" role="alert">
                  第 {bccVariableRounds.join("、")} 轮含个性化变量，请返回触点计划删除变量或改用单独发送。
                </div>
              )}
            </div>
            <div>
              <div className="text-[11px] text-gray-500 mb-1">发送时段（仅本任务，不勾选 = 不限时段）</div>
              <div className="flex items-center gap-2">
                <Switch size="small" checked={winEnabled} onChange={setWinEnabled} />
                {winEnabled && (
                  <>
                    <Select size="small" style={{ width: 96 }} value={winStart} onChange={setWinStart} options={HOUR_OPTIONS} />
                    <span className="text-[11px] text-gray-400">至</span>
                    <Select size="small" style={{ width: 96 }} value={winEnd} onChange={setWinEnd} options={HOUR_OPTIONS} />
                    {winStart === winEnd && <span className="text-[11px] text-amber-600">起止相同 = 不生效</span>}
                  </>
                )}
              </div>
              <div className="text-[10px] text-gray-400 mt-1">时段外只入队等待，到点自动发送（本机时区）</div>
            </div>
            <div>
              <div className="text-[11px] text-gray-500 mb-1">无人值守</div>
              <div className="flex items-center gap-2">
                <Switch size="small" checked={autoSend} onChange={setAutoSend} />
                <span className="text-[11px] text-gray-500">{autoSend ? "计划内触点自动发送" : "每轮入队后，在本页顶部状态条手动开始"}</span>
              </div>
            </div>
            <div className="flex justify-end pt-1">
              {!accountReady && <div className="mr-auto text-[11px] text-red-500">没有可用发信账号，请先在设置中启用邮箱账号</div>}
              <Button type="primary" size="small" disabled={!canNext} onClick={() => setStep(4)}>下一步</Button>
            </div>
          </div>
        </Card>
      )}

      {step === 4 && (
        <Card size="small" title={<span className="text-xs font-semibold text-gray-600">确认任务</span>}
>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12px]">
              <div className="flex justify-between"><span className="text-gray-500">任务名</span><span className="font-medium text-gray-800">{effectiveName}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">发送模式</span><span className="text-gray-800">{modeLabel}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">投递方式</span><span className="text-gray-800">{sendMode === "individual" ? "单独发送（每人一封）" : "合并一封（BCC）"}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">触点计划</span><span className="text-gray-800">{rounds.length} 轮</span></div>
              <div className="flex justify-between"><span className="text-gray-500">名单</span><span className="text-gray-800">{selectedIds.length} 人</span></div>
              <div className="flex justify-between"><span className="text-gray-500">发信账号</span>
                <span className="text-gray-800">{acctMode === "rotate" ? "智能轮换" : `指定 ${acctIds.length} 个账号`}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">发送时段</span>
                <span className="text-gray-800">{winEnabled && winStart !== winEnd ? `${String(winStart).padStart(2, "0")}:00–${String(winEnd).padStart(2, "0")}:00` : "不限时段"}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">无人值守</span>
                <span className="text-gray-800">{autoSend ? "自动发送" : "每轮手动开始"}</span></div>
            </div>

            <div className="border border-gray-100 rounded-lg p-3 bg-gray-50/50">
              <div className="text-[12px] text-gray-700 mb-1">
                资格预览：命中 <strong className="text-teal-600">{preview?.eligible ?? "…"}</strong> 人
                {preview && preview.reachedReplied > 0 && <span className="text-amber-600">（含 {preview.reachedReplied} 位已触达/已收到）</span>}
                {preview && preview.excluded > 0 && <span className="text-gray-400">（{preview.excluded} 人不在库，已剔除）</span>}
              </div>
              {preview?.sample?.length ? (
                <div className="text-[11px] text-gray-400">
                  样本：{preview.sample.map(s => s.name || s.email).join("、")}{preview.eligible > preview.sample.length ? " …" : ""}
                </div>
              ) : null}
              <div className="text-[10px] text-gray-400 mt-1">
                名单创建时定格（所见即所发）；添加后到任务卡片点「启动」开始执行，客户回复/退订/退信自动止损
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="primary" size="small" icon={<PlusOutlined />} loading={submitting} disabled={!canNext}
                onClick={() => void submit()}>
                {draftId ? "保存修改" : "添加任务"}
              </Button>
            </div>
          </div>
        </Card>
      )}
    </div>
    </Modal>
  );
}
