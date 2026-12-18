// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { AssistantNextAction } from '../../src/renderer/components/layout/AssistantNextAction';
import { jumpToAssistantTarget } from '../../src/renderer/lib/assistant-navigation';
import { buildRandomAssistantMock, DEV_ASSISTANT_MOCK_EVENT, DEV_ASSISTANT_MOCK_KEY } from '../../src/renderer/lib/dev-assistant-mock';

const pulse = vi.hoisted(() => ({
  busy: false,
  snapshot: {
    reminders: [{ reminderId: 'r1', title: '客户在等回复：Tanvir', detail: '核实提单状态后回复客户', target: 'inbox:15815', priority: 1, source: 'rule', createdAt: '2026-12-14T01:00:00.000Z' }],
    settings: { enabled: true, intervalMinutes: 60, checks: { mail: true, task: true, quoteReview: true, stalled: true }, systemNotifications: true },
    lastCheckedAt: '2026-12-14T01:00:00.000Z', lastError: null, aiConfigured: true, due: false,
  },
}));

vi.mock('../../src/renderer/hooks/useAssistantPulse', () => ({ useSharedAssistantPulse: () => pulse }));

describe('assistant next action', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<AntApp><AssistantNextAction /></AntApp>));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    window.location.hash = '';
  });

  it('shows the concrete next step and opens its source', async () => {
    expect(host.textContent).toContain('下一步');
    expect(host.textContent).toContain('客户在等回复：Tanvir');
    const action = host.querySelector<HTMLButtonElement>('button.assistant-title-action')!;
    await act(async () => action.click());
    expect(window.location.hash).toBe('#/inbox?detail=15815&assistantItem=r1');
  });

  it('routes follow-up reminders to the customer id read by the customer page', () => {
    jumpToAssistantTarget('customers:customer-42:7');
    expect(window.location.hash).toBe('#/customers?view=table&centerCustomer=customer-42&centerContact=7');
  });

  it('routes aggregate assistant tasks to the matching task card', () => {
    jumpToAssistantTarget('assistant:followup');
    expect(window.location.hash).toBe('#/assistant?task=followup');
  });

  it('routes task-linked messages to the matching inbox email', () => {
    jumpToAssistantTarget('inbox-center:center-message-101|7|customer-101');
    expect(window.location.hash).toBe('#/inbox?centerMail=center-message-101&centerContact=7&centerCustomer=customer-101');
    jumpToAssistantTarget('inbox:16340|7|customer-101');
    expect(window.location.hash).toBe('#/inbox?detail=16340&centerContact=7&centerCustomer=customer-101');
    jumpToAssistantTarget('inbox-search:核对订单');
    expect(window.location.hash).toBe('#/inbox?search=%E6%A0%B8%E5%AF%B9%E8%AE%A2%E5%8D%95');
  });

  it('uses the same development mock as the task workspace', async () => {
    const mock = buildRandomAssistantMock(4);
    localStorage.setItem(DEV_ASSISTANT_MOCK_KEY, JSON.stringify(mock));
    await act(async () => { window.dispatchEvent(new Event(DEV_ASSISTANT_MOCK_EVENT)); });
    expect(mock.some(item => host.textContent?.includes(item.title))).toBe(true);
  });
});
