import { forwardRef, useImperativeHandle, useRef, useEffect } from "react";
import type { CSSProperties, ClipboardEvent, DragEvent, FocusEvent } from "react";
import { deadImageRefs } from "../lib/signature";
import { sanitizeHtml } from "../lib/sanitize";

const VARIABLE_SELECTOR = "[data-prospector-variable]";
const VARIABLE_TOKEN = /\{\{\s*([a-zA-Z_.]+)\s*\}\}/g;
const EMPTY_VARIABLES: readonly TemplateVariable[] = [];

export interface TemplateVariable {
  key: string;
  label: string;
}

export interface RichTextEditorHandle {
  insertVariable: (variable: TemplateVariable, preferSavedSelection?: boolean) => void;
}

interface RichTextEditorProps {
  value?: string;
  onChange?: (html: string) => void;
  placeholder?: string;
  style?: CSSProperties;
  className?: string;
  variables?: readonly TemplateVariable[];
  onFocus?: () => void;
}

function createVariableChip(variable: TemplateVariable): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "mail-variable-chip";
  chip.dataset.prospectorVariable = variable.key;
  chip.setAttribute("contenteditable", "false");
  chip.draggable = true;
  chip.title = `{{${variable.key}}}`;
  chip.textContent = variable.label;
  return chip;
}

/** Turn saved template tokens into movable chips without changing the value passed to its owner. */
function decorateVariables(html: string, variables: readonly TemplateVariable[]): string {
  if (!variables.length || !VARIABLE_TOKEN.test(html)) return html;
  VARIABLE_TOKEN.lastIndex = 0;
  const byKey = new Map(variables.map(variable => [variable.key.toLowerCase(), variable]));
  const template = document.createElement("template");
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

  for (const node of textNodes) {
    const text = node.nodeValue || "";
    const parts: Node[] = [];
    let cursor = 0;
    for (const match of text.matchAll(VARIABLE_TOKEN)) {
      const variable = byKey.get(match[1]!.toLowerCase());
      if (!variable) continue;
      const index = match.index ?? 0;
      if (index > cursor) parts.push(document.createTextNode(text.slice(cursor, index)));
      parts.push(createVariableChip(variable));
      cursor = index + match[0].length;
    }
    if (!parts.length) continue;
    if (cursor < text.length) parts.push(document.createTextNode(text.slice(cursor)));
    node.replaceWith(...parts);
  }
  return template.innerHTML;
}

/** The persisted value stays plain template text so the existing mail renderer remains the only replacer. */
function serializeVariables(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll<HTMLElement>(VARIABLE_SELECTOR).forEach(chip => {
    const key = chip.dataset.prospectorVariable || "";
    chip.replaceWith(document.createTextNode(key ? `{{${key}}}` : chip.textContent || ""));
  });
  return template.innerHTML;
}

/** contenteditable 富文本编辑器 — 粘贴保留 HTML 格式，图片转 base64 data URL。
 *  兼容 antd Form.Item：接收 value/onChange 作为受控组件。 */
export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor({
  value, onChange, placeholder, style, className, variables = EMPTY_VARIABLES, onFocus,
}, forwardedRef) {
  const ref = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const draggedChip = useRef<HTMLSpanElement | null>(null);

  // 外部 value 变化 → 同步（非聚焦时，避免打断输入）
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el) {
      const next = value || "";
      const decorated = decorateVariables(next, variables);
      if (el.innerHTML !== decorated) el.innerHTML = decorated;
    }
  }, [value, variables]);

  const selectionInside = (): Selection | null => {
    const selection = window.getSelection();
    const el = ref.current;
    if (!selection?.rangeCount || !el?.contains(selection.anchorNode)) return null;
    return selection;
  };

  const rememberSelection = () => {
    const selection = selectionInside();
    if (selection) savedRange.current = selection.getRangeAt(0).cloneRange();
  };

  const restoreSelection = (preferSaved: boolean, allowCurrent: boolean): Range | null => {
    const el = ref.current;
    if (!el) return null;
    const current = allowCurrent ? selectionInside() : null;
    const range = current?.getRangeAt(0)
      ?? (preferSaved && savedRange.current && el.contains(savedRange.current.commonAncestorContainer)
        ? savedRange.current
        : null);
    if (range) return range;
    const end = document.createRange();
    end.selectNodeContents(el);
    end.collapse(false);
    return end;
  };

  const selectAfter = (node: Node) => {
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    savedRange.current = range.cloneRange();
  };

  useImperativeHandle(forwardedRef, () => ({
    insertVariable(variable, preferSavedSelection = true) {
      const el = ref.current;
      if (!el) return;
      const wasFocused = document.activeElement === el;
      el.focus();
      const range = restoreSelection(preferSavedSelection, wasFocused);
      if (!range) return;
      range.deleteContents();
      const chip = createVariableChip(variable);
      range.insertNode(chip);
      selectAfter(chip);
      emit();
    },
  }));

  const emit = () => {
    const el = ref.current;
    if (!el || !onChange) return;
    const html = serializeVariables(el.innerHTML || "");
    // 空内容归一为 ""，避免 "<br>" 被判为有值
    onChange(el.textContent?.trim() ? html : "");
  };

  const handleFocus = (_event: FocusEvent<HTMLDivElement>) => {
    onFocus?.();
    rememberSelection();
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLSpanElement>(VARIABLE_SELECTOR);
    if (!target || !ref.current?.contains(target)) return;
    draggedChip.current = target;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", target.title);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!draggedChip.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const chip = draggedChip.current;
    const el = ref.current;
    if (!chip || !el) return;
    event.preventDefault();
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    let range = doc.caretRangeFromPoint?.(event.clientX, event.clientY) ?? null;
    if (!range && doc.caretPositionFromPoint) {
      const position = doc.caretPositionFromPoint(event.clientX, event.clientY);
      if (position) {
        range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
        range.collapse(true);
      }
    }
    if (!range || !el.contains(range.commonAncestorContainer) || chip.contains(range.commonAncestorContainer)) return;
    range.deleteContents();
    range.insertNode(chip);
    selectAfter(chip);
    emit();
  };

  // 图片粘贴 → base64 data URL（否则剪贴板图片以 blob/file 引用插入，保存后失效）
  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          const el = ref.current;
          if (el) el.focus();
          document.execCommand("insertHTML", false, `<img src="${reader.result}" style="max-width:100%;" />`);
          emit();
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const dead = deadImageRefs(value);
  return (
    <>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        className={`rich-editor ${className || ""}`}
        style={{ minHeight: 60, ...style }}
        onFocus={handleFocus}
        onInput={() => { rememberSelection(); emit(); }}
        onKeyUp={rememberSelection}
        onMouseUp={rememberSelection}
        onBlur={() => { rememberSelection(); emit(); }}
        onPaste={handlePaste}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragEnd={() => { draggedChip.current = null; emit(); }}
        data-placeholder={placeholder || ""}
      />
      {dead.length > 0 && (
        <div className="text-[11px] text-amber-600 mt-1">
          有 {dead.length} 处图片引用收件人会看不到（如「{dead[0]}」——从 Word/Outlook 复制的签名常留这种引用）。
          请删掉它们，改用「直接粘贴图片」插入：粘贴的图片会自动内嵌进邮件，发出去不会裂。
        </div>
      )}
    </>
  );
});

/** 渲染 HTML 或纯文本（模板/签名/邮件正文预览用），内容可选中。
 *  外部来源 HTML（邮件正文、AI 草稿）一律先消毒再渲染，防 XSS 注入。 */
export function HtmlText({ html, className }: { html: string; className?: string }) {
  const isHtml = /<[a-z][\s\S]*>/i.test(html || "");
  const cls = `selectable ${className || ""}`;
  if (isHtml) {
    return <div className={cls} dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }} />;
  }
  return <div className={`${cls} whitespace-pre-wrap`}>{html}</div>;
}
