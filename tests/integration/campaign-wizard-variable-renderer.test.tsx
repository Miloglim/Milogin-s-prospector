// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignWizard } from '../../src/renderer/pages/campaigns/CampaignWizard';

const presets = vi.hoisted(() => ({
  ai: null as { subject: string; body: string; note: string } | null,
  list: null as { ids: number[]; note: string; centerRefs: never[] } | null,
}));

vi.mock('../../src/renderer/pages/campaigns/ContactPicker', () => ({
  ContactPicker: ({ onChange, onNext }: {
    onChange: (ids: number[], refs: never[]) => void;
    onNext: () => void;
  }) => (
    <button onClick={() => { onChange([1], []); onNext(); }}>
      mock-select-contact
    </button>
  ),
}));

vi.mock('../../src/renderer/lib/homeCards', () => ({
  takeDevLetterPreset: () => presets.list,
  takeLeadPlanDraft: () => presets.ai,
}));

describe('campaign wizard template variables', () => {
  let root: Root;
  let host: HTMLDivElement;
  let client: QueryClient;
  let draftDetail: unknown;
  const flush = () => new Promise(resolve => setTimeout(resolve, 80));

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    draftDetail = null;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    });
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        invoke: vi.fn(async (channel: string) => {
          if (channel === 'accounts:list') return { success: true, data: [{ id: 1, email: 'sender@example.test', isActive: true }] };
          if (channel === 'send:campaigns' || channel === 'templates:list') return { success: true, data: [] };
          if (channel === 'send:campaignDetail' && draftDetail) return draftDetail;
          return { success: true, data: null };
        }),
      },
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    document.body.replaceChildren();
    presets.ai = null;
    presets.list = null;
    draftDetail = null;
  });

  it('prefills the fixed content and contact list from an AI lead-plan draft', async () => {
    presets.list = { ids: [1], note: '线索编排 AI 开发信', centerRefs: [] };
    presets.ai = { subject: 'Hello {{company}}', body: 'Hi {{firstName}}, welcome.', note: '线索编排 AI 开发信' };
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CampaignWizard open draftId={null} onClose={() => {}} onDone={() => {}} />
        </QueryClientProvider>,
      );
      await flush();
    });
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === 'mock-select-contact')!.click();
      await flush();
    });
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === '下一步')!.click();
      await flush();
    });
    expect(document.querySelector<HTMLInputElement>('input[placeholder="邮件主题"]')?.value).toBe('Hello {{company}}');
    expect(document.querySelector<HTMLElement>('.rich-editor')?.textContent).toContain('Hi');
  });

  it('opens a recommendation at send-mode configuration with contacts preselected', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CampaignWizard open draftId={null} initialPreset={{
            contactIds: [7, 8], centerRefs: [], note: '发信建议预选了 2 位可联系客户',
          }} onClose={() => {}} onDone={() => {}} />
        </QueryClientProvider>,
      );
      await flush();
    });
    expect(document.body.textContent).toContain('发送模式');
    expect(document.body.textContent).toContain('发信建议预选了 2 位可联系客户');
    expect(Array.from(document.querySelectorAll<HTMLButtonElement>('button')).some(button => button.textContent?.trim() === 'mock-select-contact')).toBe(false);
  });

  it('inserts translated variables into the subject caret and body at the active editor end', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CampaignWizard open draftId={null} onClose={() => {}} onDone={() => {}} />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === 'mock-select-contact')!.click();
      await flush();
    });

    await act(async () => {
      const fixed = Array.from(document.querySelectorAll<HTMLElement>('.cursor-pointer'))
        .find(element => element.textContent?.includes('固定内容'))!;
      fixed.click();
      await flush();
    });

    await act(async () => {
      const next = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === '下一步')!;
      next.click();
      await flush();
    });

    const firstVariables = document.querySelector<HTMLElement>('[aria-label="插入变量"]')!;
    expect(Array.from(firstVariables.querySelectorAll('.ant-tag')).map(tag => tag.textContent))
      .toEqual(['名字', '姓氏', '公司']);
    expect(document.body.textContent).not.toContain('固定内容');
    expect(document.body.textContent).not.toContain('触点计划（');

    const subject = document.querySelector<HTMLInputElement>('input[placeholder="邮件主题"]')!;
    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setInputValue.call(subject, 'Hi buyer');
      subject.dispatchEvent(new Event('input', { bubbles: true }));
      subject.focus();
      subject.setSelectionRange(2, 2);
      subject.dispatchEvent(new Event('select', { bubbles: true }));
      await flush();
    });
    await act(async () => {
      Array.from(firstVariables.querySelectorAll<HTMLElement>('.ant-tag'))
        .find(tag => tag.textContent === '名字')!.click();
      await flush();
    });
    expect(subject.value).toBe('Hi{{firstName}} buyer');

    const editor = document.querySelector<HTMLDivElement>('.rich-editor')!;
    await act(async () => {
      editor.innerHTML = 'Hello';
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await flush();
    });
    await act(async () => {
      Array.from(firstVariables.querySelectorAll<HTMLElement>('.ant-tag'))
        .find(tag => tag.textContent === '公司')!.click();
      await flush();
    });

    const companyChip = editor.querySelector<HTMLSpanElement>('.mail-variable-chip')!;
    expect(companyChip.textContent).toBe('公司');
    expect(companyChip.draggable).toBe(true);
    expect(companyChip.getAttribute('contenteditable')).toBe('false');
  });

  it('blocks BCC drafts that still contain personalized variables', async () => {
    draftDetail = {
      success: true,
      data: {
        campaign: { id: 'draft-bcc', name: 'bcc-variable-draft', status: 'draft', autoSend: false },
        targets: [{ contactId: 1 }],
        raw: {
          touches: [{ stage: 'cold', delayDays: 0, mode: 'fixed', content: { subject: 'Hi {{firstName}}', body: 'Hello buyer' } }],
          accountPolicy: 'rotate', accountIds: [], schedule: {}, autoSend: false, sendMode: 'bcc',
        },
      },
    };
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CampaignWizard open draftId="draft-bcc" onClose={() => {}} onDone={() => {}} />
        </QueryClientProvider>,
      );
      await flush();
    });
    await vi.waitFor(() => expect(vi.mocked(window.api.invoke).mock.calls.some(([channel]) => channel === 'send:campaignDetail')).toBe(true));
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === 'mock-select-contact')!.click();
      await flush();
    });
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === '下一步' && !button.disabled)!.click();
      await flush();
    });

    expect(document.querySelector('[aria-label="插入变量"]')).toBeNull();
    expect(document.body.textContent).toContain('BCC 使用共享内容，不支持个性化变量');
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .find(button => button.textContent?.trim() === '下一步' && !button.disabled)!.click();
      await flush();
    });

    expect(document.body.textContent).toContain('第 1 轮含个性化变量');
    const next = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => button.textContent?.trim() === '下一步');
    expect(next?.disabled).toBe(true);
  });
});
