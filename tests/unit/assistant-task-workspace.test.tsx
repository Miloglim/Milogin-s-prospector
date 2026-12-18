// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AssistantTaskWorkspace } from '../../src/renderer/components/AssistantTaskWorkspace';
import { developmentRefs } from '../../src/renderer/components/AssistantReminders';
import type { AssistantReminder } from '../../src/shared/assistant';

const ids = [43, 47, 39, 41, 45];
function item(kind: 'mail' | 'task', id: number): AssistantReminder {
  return {
    reminderId: `queue:${kind}:${id}`,
    kind,
    title: `邮件 ${id}`,
    detail: `处理 ${id}`,
    target: `inbox:${id}`,
    priority: 2,
    source: 'rule',
    createdAt: '2026-11-23T08:00:00.000Z',
    facts: { messageId: id, subject: `邮件 ${id}`, items: kind === 'task' ? [{ id: `t-${id}`, title: `邮件 ${id}`, detail: '处理', target: `inbox:${id}` }] : undefined, total: kind === 'task' ? 1 : undefined },
  };
}
const items = [
  ...ids.slice(0, 4).map(id => item('mail', id)),
  ...ids.map(id => item('task', id)),
];

const noop = () => undefined;

describe('assistant task workspace source queue', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function mount(list: AssistantReminder[] = items, onComplete: (item: AssistantReminder) => void = noop, onDelete: (item: AssistantReminder) => void = noop, onLeadPlan: () => void = noop, initialSelection: string | null = null, onConfigureDevelopmentTask?: (item: AssistantReminder) => void, activeDevelopmentTask?: { id: string; name: string; status: string; total: number; planRounds: number } | null) {
    await act(async () => {
      root.render(<AssistantTaskWorkspace items={list} initialSelection={initialSelection} activeDevelopmentTask={activeDevelopmentTask} onConfigureDevelopmentTask={onConfigureDevelopmentTask} onOpen={noop} onDismiss={noop} onOpenTarget={noop} onSelectCandidate={noop} onComplete={onComplete} onDelete={onDelete} onLeadPlan={onLeadPlan} />);
      await new Promise(resolve => setTimeout(resolve, 20));
    });
  }
  function tab(label: string): HTMLButtonElement {
    return Array.from(host.querySelectorAll('button')).find(button => button.textContent?.startsWith(label)) as HTMLButtonElement;
  }
  function rows(): number {
    return host.querySelectorAll('aside [data-task-row]').length;
  }

  it('uses the deduped queue for counts, tabs and the all view', async () => {
    await mount();
    expect(tab('回复').textContent).toContain('4');
    expect(tab('待办').textContent).toContain('1');
    expect(tab('全部').textContent).toContain('5');
    expect(rows()).toBe(5);
    await act(async () => { tab('待办').click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(rows()).toBe(1);
    await act(async () => { tab('回复').click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(rows()).toBe(4);
  });

  it('keeps the selected message when its reminder id changes after a quote update', async () => {
    await mount(items, noop, noop, noop, 'queue:mail:47');
    expect(host.querySelector('[data-task-row].is-selected')?.textContent).toContain('邮件 47');

    const changed = items.map(entry => entry.reminderId === 'queue:mail:47'
      ? { ...entry, reminderId: 'queue:mail:47:updated', title: '邮件 47 已更新', facts: { ...entry.facts, subject: '邮件 47 已更新' } }
      : entry);
    await act(async () => {
      root.render(<AssistantTaskWorkspace items={changed} initialSelection="queue:mail:47" onOpen={noop} onDismiss={noop} onOpenTarget={noop} onSelectCandidate={noop} onComplete={noop} onDelete={noop} />);
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(host.querySelector('[data-task-row].is-selected')?.textContent).toContain('邮件 47 已更新');
  });

  it('keeps the development task entry visible when there is no active task', async () => {
    await mount([]);
    expect(tab('开发').textContent).toContain('0');
    expect(host.querySelector('[aria-label="开发任务"]')?.textContent).toContain('暂无进行中的任务');
  });

  it('marks the persistent development entry as sending while a campaign is running', async () => {
    await mount([], noop, noop, noop, null, undefined, { id: 'campaign-1', name: '任务1', status: 'running', total: 999, planRounds: 2 });
    const entry = host.querySelector('.assistant-development-entry.is-active');
    expect(entry).toBeTruthy();
    expect(entry?.textContent).toContain('任务1');
    expect(entry?.textContent).toContain('发送中');
  });

  it('splits backlog from today by real received time and completes from the checkbox', async () => {
    const stale = item('mail', 51);
    stale.facts = { ...stale.facts, receivedAt: '2026-11-19T02:00:00.000Z' };
    const fresh = item('mail', 52);
    fresh.facts = { ...fresh.facts, receivedAt: new Date().toISOString() };
    const completed: string[] = [];
    await mount([stale, fresh], entry => completed.push(entry.reminderId));
    expect(host.textContent).toContain('逾期未处理');
    expect(host.textContent).toContain('今天');
    const boxes = Array.from(host.querySelectorAll<HTMLButtonElement>('aside [role="checkbox"]'));
    expect(boxes).toHaveLength(2);
    await act(async () => { boxes[0]!.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(completed).toEqual(['queue:mail:51']);
    expect(boxes[0]!.getAttribute('aria-checked')).toBe('true');
  });

  it('allows a local quote followup to be completed through its followup id', async () => {
    const followup = item('task', 53);
    followup.facts = { ...followup.facts, followupId: 'followup-53', dueAt: '2026-11-23T07:30:00.000Z' };
    const completed: string[] = [];
    await mount([followup], entry => completed.push(entry.reminderId));
    const box = host.querySelector<HTMLButtonElement>('aside [role="checkbox"]');
    expect(box).toBeTruthy();
    await act(async () => { box!.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(completed).toEqual(['queue:task:53']);
  });

  it('keeps bundle entries in their own section', async () => {
    const tasks = { ...item('task', 61), target: 'customers:', facts: { total: 7, items: [] } };
    const followups = { ...item('task', 62), kind: 'followup' as const, target: 'customers:', facts: { total: 50, maxDays: 8, items: [] } };
    const single = item('mail', 63);
    single.facts = { ...single.facts, receivedAt: new Date().toISOString() };
    await mount([tasks, followups, single]);
    const section = host.querySelector('[aria-label="待办与跟进"]')!;
    expect(section.textContent).toContain('待办到期');
    expect(section.textContent).toContain('7 项');
    expect(section.textContent).toContain('发信建议');
    expect(section.textContent).toContain('50 个联系人');
    expect(section.querySelectorAll('button')).toHaveLength(4);
    expect(section.querySelectorAll('[aria-label^="删除"]')).toHaveLength(2);
    expect(section.textContent).not.toContain('邮件 63');
  });

  it('renders a follow-up task card with plan, reasoning and customer profile', async () => {
    const followup: AssistantReminder = {
      reminderId: 'followup-card', kind: 'followup', title: '跟进停滞：50 个客户', detail: '最久 26 天未跟进',
      target: 'customers:c1:1', priority: 2, source: 'rule', createdAt: '2026-12-14T01:00:00.000Z',
      facts: {
        total: 999, maxDays: 28,
        plan: {
          channel: '邮件', stage: '重启跟进', language: 'EN', recipients: 516, timing: '建立后进入发送中心确认',
          pacing: {
            jitterMinSeconds: 20, jitterMaxSeconds: 40, minimumAverageIntervalSeconds: 30,
            globalHourlyHard: 120, accountHourly: 80, domainHourly: 20,
          },
        },
        decisionBasis: ['50 个客户超过 7 天未推进', '主要分布：意大利 30、西班牙 20'],
        distribution: {
          countries: [{ label: '意大利', count: 30 }, { label: '西班牙', count: 20 }],
          languages: [{ label: 'EN', count: 43 }, { label: '未标记', count: 7 }],
          methods: [{ label: '管理员分配', count: 35 }, { label: '个人导入', count: 15 }],
        },
        items: Array.from({ length: 8 }, (_, index) => ({ id: `c${index}`, title: `客户 ${index + 1}`, detail: '准备重启跟进', target: `customers:c${index}:${index + 1}`, meta: '停了 26 天' })),
      },
    };
    let planned = 0;
    await mount([followup], noop, noop, noop, null, () => { planned += 1; });
    await act(async () => { (Array.from(host.querySelectorAll<HTMLButtonElement>('aside button')).find(button => button.textContent?.includes('发信建议')) as HTMLButtonElement).click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(host.textContent).toContain('516');
    expect(host.querySelector('[aria-label="发送策略"]')).toBeTruthy();
    expect(host.textContent).toContain('发送节奏');
    expect(host.textContent).toContain('发送抖动');
    expect(host.textContent).toContain('20–40 秒');
    expect(host.textContent).toContain('平均 30 秒');
    expect(host.textContent).toContain('120 封/小时');
    expect(host.textContent).toContain('6小时27分');
    expect(host.textContent).toContain('全局最快 4小时18分');
    expect(host.textContent).toContain('判断依据');
    expect(host.textContent).toContain('国家');
    expect(host.textContent).toContain('开发方式');
    expect(host.textContent).toContain('管理员分配');
    expect(host.textContent).not.toContain('查看全部客户');
    expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === '查看客户')).toBe(false);
    const create = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '配置发信任务')!;
    await act(async () => { create.click(); });
    expect(planned).toBe(1);
  });

  it('prepares one development contact per customer', () => {
    const followup: AssistantReminder = {
      reminderId: 'followup-dedupe', kind: 'followup', title: '开发任务：4 个联系人', detail: '最久 30 天',
      target: 'assistant:followup', priority: 2, source: 'rule', createdAt: '2026-12-14T01:00:00.000Z',
      facts: {
        total: 4,
        items: [
          { id: 'a-1', title: 'A', detail: '', target: 'customers:customer-a:11', meta: '停了 30 天' },
          { id: 'b-1', title: 'B', detail: '', target: 'customers:customer-b:21', meta: '停了 20 天' },
          { id: 'a-2', title: 'A2', detail: '', target: 'customers:customer-a:12', meta: '停了 10 天' },
          { id: 'c-1', title: 'C', detail: '', target: 'customers:customer-c:31', meta: '停了 5 天' },
        ],
      },
    };

    expect(developmentRefs(followup)).toEqual([
      { customerId: 'customer-a', contactId: 11 },
      { customerId: 'customer-b', contactId: 21 },
      { customerId: 'customer-c', contactId: 31 },
    ]);
  });

  it('opens the requested aggregate task card from the route', async () => {
    const followup: AssistantReminder = {
      reminderId: 'queue:followups', kind: 'followup', title: '跟进停滞：50 个客户', detail: '最久 26 天未跟进',
      target: 'assistant:followup', priority: 2, source: 'rule', createdAt: '2026-12-14T01:00:00.000Z',
      facts: { total: 50, items: [{ id: 'c1', title: '客户 1', detail: '准备跟进', target: 'customers:c1:1' }], plan: { channel: '邮件', stage: '重启跟进', language: 'EN', recipients: 1, timing: '建立后确认' } },
    };
    let created = 0;
    await mount([item('mail', 90), followup], noop, noop, noop, 'followup', () => { created += 1; });
    expect(host.querySelector('.backdrop-blur')).toBeNull();
    expect(host.textContent).toContain('发送节奏');
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(value => value.textContent === '配置发信任务')!;
    await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(created).toBe(1);
  });
});
