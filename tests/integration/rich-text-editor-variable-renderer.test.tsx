// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RichTextEditor,
  type RichTextEditorHandle,
  type TemplateVariable,
} from '../../src/renderer/components/RichTextEditor';

const VARIABLES: TemplateVariable[] = [
  { key: 'firstName', label: '名字' },
  { key: 'company', label: '公司' },
  { key: 'title', label: '职位' },
];

describe('rich text template variables', () => {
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
    document.body.replaceChildren();
  });

  it('shows translated movable chips and persists plain template tokens at the caret', async () => {
    const ref = createRef<RichTextEditorHandle>();
    let latest = '';
    await act(async () => {
      root.render(
        <RichTextEditor
          ref={ref}
          variables={VARIABLES}
          value="Hi {{firstName}}"
          onChange={value => { latest = value; }}
        />,
      );
    });

    const editor = host.querySelector<HTMLDivElement>('.rich-editor')!;
    const firstName = editor.querySelector<HTMLSpanElement>('.mail-variable-chip')!;
    expect(firstName.textContent).toBe('名字');
    expect(firstName.draggable).toBe(true);
    expect(firstName.getAttribute('contenteditable')).toBe('false');

    await act(async () => {
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      ref.current!.insertVariable(VARIABLES[1]!, true);
    });

    expect(latest).toBe('Hi {{firstName}}{{company}}');
    expect(editor.querySelectorAll('.mail-variable-chip')).toHaveLength(2);
  });

  it('falls back to the active editor end when no caret was saved', async () => {
    const ref = createRef<RichTextEditorHandle>();
    let latest = '';
    await act(async () => {
      root.render(
        <RichTextEditor
          ref={ref}
          variables={VARIABLES}
          value="Hello"
          onChange={value => { latest = value; }}
        />,
      );
    });

    window.getSelection()?.removeAllRanges();
    await act(async () => ref.current!.insertVariable(VARIABLES[2]!, false));

    expect(latest).toBe('Hello{{title}}');
  });

  it('moves a variable chip to the drop caret and persists the new token order', async () => {
    const ref = createRef<RichTextEditorHandle>();
    let latest = '';
    await act(async () => {
      root.render(
        <RichTextEditor
          ref={ref}
          variables={VARIABLES}
          value="Hi {{firstName}} {{company}}"
          onChange={value => { latest = value; }}
        />,
      );
    });

    const editor = host.querySelector<HTMLDivElement>('.rich-editor')!;
    const [firstName, company] = Array.from(editor.querySelectorAll<HTMLSpanElement>('.mail-variable-chip'));
    const transfer = { effectAllowed: 'none', dropEffect: 'none', setData: vi.fn() };
    const dragStart = new Event('dragstart', { bubbles: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: transfer });
    await act(async () => company!.dispatchEvent(dragStart));

    const text = Array.from(editor.childNodes).find(node => node.nodeType === Node.TEXT_NODE)!;
    const range = document.createRange();
    range.setStart(text, 3);
    range.collapse(true);
    Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => range });
    const drop = new Event('drop', { bubbles: true });
    Object.defineProperties(drop, {
      clientX: { value: 100 },
      clientY: { value: 50 },
      dataTransfer: { value: transfer },
    });
    await act(async () => editor.dispatchEvent(drop));

    expect(editor.querySelectorAll<HTMLSpanElement>('.mail-variable-chip')[0]!.textContent).toBe('公司');
    expect(editor.querySelectorAll<HTMLSpanElement>('.mail-variable-chip')[1]!.textContent).toBe('名字');
    expect(latest).toBe('Hi {{company}}{{firstName}} ');
    expect(firstName).not.toBe(company);
  });
});
