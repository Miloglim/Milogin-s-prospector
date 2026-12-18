import { useEffect, useRef, useState } from 'react';
import { Button, Input, Modal, message } from 'antd';
import { RobotOutlined, SendOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import type { AssistantReminder } from '../../shared/assistant';
import { ONLINE_CHANNELS } from '../../shared/online-crm';
import {
  SALES_AGENT_CHANNELS,
  SALES_AGENT_LIMITS,
  type SalesAgentGuideInput,
  type SalesAgentGuideResponse,
  type SalesAgentGuideResult,
  type SalesQuoteOption,
  type SalesTaskAction,
  type SalesTaskActionType,
  type SalesTaskCard,
  type SalesTaskPriority,
} from '../../shared/sales-agent';
import './SalesAgentTaskCards.css';

const GUIDE_WAIT_TIMEOUT_MS = 90_000;
const PRIORITY_LABELS: Record<SalesTaskPriority, string> = {
  low: '低',
  normal: '普通',
  high: '高',
  urgent: '紧急',
};

const ACTION_LABELS: Record<SalesTaskActionType, string> = {
  open_customer: '打开客户',
  open_mail: '打开邮件',
  draft_reply: '起草回复',
  create_followup: '创建跟进',
  request_quote: '查价',
  complete_task: '完成任务',
  snooze_task: '稍后处理',
};

type OnlineResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
const AUTH_EXPIRED_PATTERN = /YQN OS 登录已失效|会话已被顶号|已登出|KB_AUTH_REQUIRED|知识库登录已失效/i;

function authExpired(value: string): boolean {
  return AUTH_EXPIRED_PATTERN.test(value);
}

function compactText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function taskQuestion(item: AssistantReminder): string {
  return `根据当前任务生成下一步销售任务卡：${item.title}。${item.detail}`.slice(0, SALES_AGENT_LIMITS.questionChars);
}

function taskContext(item: AssistantReminder): Record<string, unknown> {
  const facts = item.facts;
  return {
    currentTask: {
      reminderId: item.reminderId.slice(0, 120),
      title: compactText(item.title, 120),
      detail: compactText(item.detail, 180),
      kind: item.kind ?? null,
      target: compactText(item.target, 200),
      priority: item.priority,
      customerName: compactText(facts?.customerName, 80) || null,
      senderEmail: compactText(facts?.customerEmail || facts?.senderEmail, 120) || null,
      subject: compactText(facts?.subject, 120) || null,
      messageId: facts?.messageId ?? null,
      dueAt: facts?.dueAt ?? null,
      pol: compactText(facts?.pol, 80) || null,
      pod: compactText(facts?.pod, 80) || null,
      carrier: compactText(facts?.carrier, 80) || null,
      containerType: compactText(facts?.containerType, 60) || null,
      price: typeof facts?.price === 'number' ? facts.price : null,
      currency: compactText(facts?.currency, 20) || null,
      analysis: compactText(facts?.analysis, 120) || null,
    },
  };
}

function quoteSummary(option: SalesQuoteOption): string {
  const lane = [option.pol, option.pod].filter(Boolean).join(' → ');
  const price = option.price == null ? '' : `${option.currency || 'USD'} ${option.price.toLocaleString('en-US')}`;
  const validity = option.validFrom || option.validTo
    ? `有效期 ${option.validFrom || '?'}–${option.validTo || '?'}`
    : '';
  return [option.carrier, lane, option.containerType, price, option.etd ? `ETD ${option.etd}` : '', option.space ? `舱位 ${option.space}` : '', validity]
    .filter(Boolean)
    .join(' · ');
}

function actionTarget(action: SalesTaskAction, card: SalesTaskCard): string | null {
  if (action.target) return action.target;
  if (action.type === 'open_mail' && card.messageId) return `inbox:${card.messageId}`;
  if (action.type === 'open_customer' && card.customerId) return `customers:${card.customerId}:${card.contactId || '0'}`;
  return null;
}

export function SalesAgentTaskCards({ currentTask, onOpenTarget }: {
  currentTask: AssistantReminder | null;
  onOpenTarget: (target: string) => void;
}) {
  const qc = useQueryClient();
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guide, setGuide] = useState<SalesAgentGuideResult | null>(null);
  const [lastQuestion, setLastQuestion] = useState<string | null>(null);
  const [renewOpen, setRenewOpen] = useState(false);
  const [bindState, setBindState] = useState<string | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const pendingGuide = useRef<SalesAgentGuideInput | null>(null);
  const mounted = useRef(true);
  const requestSeq = useRef(0);
  const executeRef = useRef<((input: SalesAgentGuideInput, displayQuestion?: string) => Promise<void>) | null>(null);

  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    if (!bindState) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      const result = await window.api.invoke(ONLINE_CHANNELS.QYN_OS_BIND_STATUS, bindState) as OnlineResult<{ status: 'pending' | 'connected' }>;
      if (stopped || !mounted.current) return;
      if (!result.ok) {
        setRenewError('连接状态读取失败，请稍后重试');
        timer = setTimeout(() => void poll(), 2_000);
        return;
      }
      if (result.data.status === 'connected') {
        setBindState(null);
        setRenewOpen(false);
        setRenewError(null);
        message.success('YQN OS 已重新连接');
        void qc.invalidateQueries({ queryKey: ['qyn-os', 'status'] });
        const pending = pendingGuide.current;
        pendingGuide.current = null;
        if (pending) void executeRef.current?.(pending);
        return;
      }
      timer = setTimeout(() => void poll(), 2_000);
    };
    void poll();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [bindState, qc]);

  const execute = async (input: SalesAgentGuideInput, displayQuestion = input.question) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    setGuide(null);
    setLastQuestion(displayQuestion);
    const timeout = setTimeout(() => {
      if (!mounted.current || seq !== requestSeq.current) return;
      requestSeq.current += 1;
      setLoading(false);
      setError('销售助手超过 90 秒未返回，请重试');
    }, GUIDE_WAIT_TIMEOUT_MS);
    try {
      const response = await window.api.invoke(SALES_AGENT_CHANNELS.guide, input) as SalesAgentGuideResponse | null;
      if (!mounted.current || seq !== requestSeq.current) return;
      if (!response?.ok) {
        const detail = response?.error || '销售任务卡生成失败';
        if (authExpired(detail)) {
          pendingGuide.current = input;
          setError(null);
          setRenewError(null);
          setRenewOpen(true);
        } else {
          setError(detail);
        }
        return;
      }
      setGuide(response.data);
    } catch (reason) {
      if (mounted.current && seq === requestSeq.current) setError(reason instanceof Error ? reason.message : '销售任务卡生成失败');
    } finally {
      clearTimeout(timeout);
      if (mounted.current && seq === requestSeq.current) setLoading(false);
    }
  };
  executeRef.current = execute;

  const stopWaiting = () => {
    if (!loading) return;
    requestSeq.current += 1;
    setLoading(false);
    setError('已停止等待，可以重新提交');
  };

  const generate = async (fromCurrentTask: boolean) => {
    const task = fromCurrentTask ? currentTask : null;
    const text = task ? taskQuestion(task) : question.trim();
    if (!text) {
      setError('请输入要处理的销售问题');
      return;
    }
    await execute({
      question: text,
      ...(task ? { context: taskContext(task), currentTaskId: task.reminderId.slice(0, SALES_AGENT_LIMITS.currentTaskIdChars) } : {}),
    }, task ? `处理当前任务：${task.title}` : text);
    if (!task) setQuestion('');
  };

  const startRenewal = async () => {
    setRenewing(true);
    setRenewError(null);
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.QYN_OS_BIND_START) as OnlineResult<{ auth_url: string; state: string; expires_in: number }>;
      if (!mounted.current) return;
      if (!result.ok) {
        setRenewError('连接没有启动，请稍后重试');
        return;
      }
      setBindState(result.data.state);
      message.info('已打开钉钉授权，请在浏览器中确认');
    } catch {
      if (mounted.current) setRenewError('连接没有启动，请稍后重试');
    } finally {
      if (mounted.current) setRenewing(false);
    }
  };

  const cancelRenewal = () => {
    setRenewOpen(false);
    setBindState(null);
    setRenewError(null);
    pendingGuide.current = null;
  };

  return <><section className="assistant-sales-agent" aria-label="销售助手">
    <header className="assistant-sales-agent-head">
      <span className="assistant-sales-agent-mark"><RobotOutlined /></span>
      <span>
        <strong>销售助手</strong>
        <small>{currentTask ? currentTask.title : '从左侧选择一条任务'}</small>
      </span>
    </header>
    <div className="assistant-sales-agent-scroll">
      <div className="assistant-sales-context"><span />{currentTask ? currentTask.title : '当前未绑定任务'}</div>
      {lastQuestion && <div className="assistant-sales-message is-user"><p>{lastQuestion}</p></div>}
      {loading && <div className="assistant-sales-message is-assistant">
        <span className="assistant-sales-message-mark"><RobotOutlined /></span>
        <div className="assistant-sales-waiting">
          <div className="assistant-sales-typing" aria-label="正在分析"><i /><i /><i /></div>
          <button type="button" onClick={stopWaiting}>停止等待</button>
        </div>
      </div>}
      {error && <div className="assistant-sales-agent-error" role="alert">{error}</div>}
      {guide ? <>
        {guide.summary && <div className="assistant-sales-message is-assistant">
          <span className="assistant-sales-message-mark"><RobotOutlined /></span>
          <p className="assistant-sales-agent-summary">{guide.summary}</p>
        </div>}
        {guide.tasks.length
          ? <div className="assistant-sales-agent-cards">
            {guide.tasks.map(card => <article key={card.id} className="assistant-sales-card">
              <header className="assistant-sales-card-head">
                <strong>{card.title}</strong>
                <span className={`assistant-sales-priority is-${card.priority}`}>{PRIORITY_LABELS[card.priority]}</span>
              </header>
              <p className="assistant-sales-card-summary">{card.summary}</p>
              <p className="assistant-sales-card-reason">原因：{card.reason}</p>
              <div className="assistant-sales-card-meta">
                {card.dueHint && <span>{card.dueHint}</span>}
                <span>置信度 {Math.round(card.confidence * 100)}%</span>
              </div>
              {card.evidence.length > 0 && <ul className="assistant-sales-evidence" aria-label="依据">
                {card.evidence.map((item, index) => <li key={`${card.id}-e-${index}`}>{item}</li>)}
              </ul>}
              {card.quoteOptions && card.quoteOptions.length > 0 && <div className="assistant-sales-quotes" aria-label="报价摘要">
                {card.quoteOptions.map((option, index) => <span key={`${card.id}-q-${index}`}>{quoteSummary(option)}</span>)}
              </div>}
              {card.suggestedReply && <details className="assistant-sales-reply">
                <summary>建议回复</summary>
                <p>{card.suggestedReply}</p>
              </details>}
              <div className="assistant-sales-actions" aria-label="建议动作">
                {card.actions.map((action, index) => {
                  const target = actionTarget(action, card);
                  const label = ACTION_LABELS[action.type];
                  return target
                    ? <button key={`${card.id}-a-${index}`} type="button" className="assistant-sales-action is-open" onClick={() => onOpenTarget(target)}>{label}</button>
                    : <span key={`${card.id}-a-${index}`} className="assistant-sales-action" title="建议动作，执行前需人工确认">{label}</span>;
                })}
              </div>
            </article>)}
          </div>
          : <div className="assistant-sales-agent-empty">暂无任务卡</div>}
      </> : (!loading && !lastQuestion && !error && <div className="assistant-sales-agent-empty">
        <RobotOutlined />
        <strong>从当前任务开始</strong>
        <span>选择左侧任务，让助手分析下一步。</span>
      </div>)}
    </div>
    <form className="assistant-sales-agent-form" onSubmit={event => { event.preventDefault(); void generate(false); }}>
      <Input
        allowClear
        maxLength={SALES_AGENT_LIMITS.questionChars}
        placeholder="继续补充要求"
        value={question}
        disabled={loading}
        onChange={event => setQuestion(event.target.value)}
      />
      <div className="assistant-sales-agent-compose-actions">
        <button type="button" className="assistant-sales-agent-current" disabled={loading || !currentTask} onClick={() => void generate(true)}>
          用当前任务
        </button>
        <button type="submit" className="assistant-sales-agent-send" aria-label="发送" title="发送" disabled={loading || !question.trim()}>
          <SendOutlined />
        </button>
      </div>
    </form>
  </section>
  <Modal open={renewOpen} title="YQN OS 连接已失效" width={380} closable onCancel={cancelRenewal}
    footer={[
      <Button key="later" onClick={cancelRenewal}>稍后</Button>,
      <Button key="renew" type="primary" loading={renewing || !!bindState} disabled={!!bindState} onClick={() => void startRenewal()}>
        {bindState ? '等待钉钉确认' : '重新连接'}
      </Button>,
    ]}>
    <p>需要重新连接后继续。</p>
    {renewError && <p className="assistant-sales-renew-error" role="alert">{renewError}</p>}
  </Modal>
  </>;
}
