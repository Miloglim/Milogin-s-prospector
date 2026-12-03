import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { CloseOutlined, PlusOutlined, SyncOutlined } from "@ant-design/icons";
import {
  CONTACT_COLUMN_LABELS,
  DEFAULT_CONTACT_COLUMNS,
  appendUniqueContacts,
  contactsToTsv,
  parseContacts,
  type ContactColumnKey,
  type ParsedContact,
} from "../../../shared/contact-parser";
import {
  ONLINE_CHANNELS,
  importRowIssue,
  type ImportReceipt,
  type ImportRow,
  type Result,
} from "../../../shared/online-crm";
import type { CapturedContactList } from "../../../shared/website-contact-capture";

interface ContactParserPanelProps {
  open: boolean;
  onClose: () => void;
  readPage?: () => Promise<
    | { ok: true; data: CapturedContactList }
    | { ok: false; error: { code: string; message: string } }
  >;
  /** Background capture that opened the panel; applied without issuing another read. */
  initialCapture?: CapturedContactList;
  /** Monotonic token from the page so the same capture is applied once. */
  captureNonce?: number;
  /** Reports the company/contact capture currently shown so the page can dismiss it precisely. */
  onCaptureApplied?: (capture: CapturedContactList) => void;
}

interface ContactCustomField {
  name: string;
  value: string;
  hidden: boolean;
}

interface ContactCustomFieldDraft {
  name: string;
  value: string;
}

const CLIENT_TYPES = ["直客", "代理"] as const;
const IMPORT_BATCH_ROWS = 200;
const PARSER_WIDTH_STORAGE_KEY = "prospector.leads.parserWidth";
const PARSER_DEFAULT_WIDTH = 420;
const PARSER_MIN_WIDTH = 320;
const PARSER_MAX_WIDTH = 760;
const PARSER_WEB_MIN_WIDTH = 480;
const PARSER_KEYBOARD_STEP = 16;
const CUSTOM_FIELD_NAME_MAX_LENGTH = 20;

function storedParserWidth(): number {
  try {
    const value = window.localStorage.getItem(PARSER_WIDTH_STORAGE_KEY);
    const width = value === null ? Number.NaN : Number(value);
    return Number.isFinite(width) && width >= PARSER_MIN_WIDTH && width <= PARSER_MAX_WIDTH
      ? width
      : PARSER_DEFAULT_WIDTH;
  } catch {
    // Storage can be unavailable in restricted renderer contexts; use the default width.
    return PARSER_DEFAULT_WIDTH;
  }
}

function customerKey(company: string, country: string): string {
  const base = company.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, "").slice(0, 80) || "company";
  const countryCode = country.trim().toUpperCase() || "NA";
  return `waimao_${base}_${countryCode}`;
}

function copyWithTextarea(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

function appendTsvColumn(tsv: string, name: string, value: string, skipHeader: boolean): string {
  return tsv
    .split("\n")
    .map((line, index) => [line, !skipHeader && index === 0 ? name : value].join("\t"))
    .join("\n");
}

export function ContactParserPanel({
  open,
  onClose,
  readPage,
  initialCapture,
  captureNonce,
  onCaptureApplied,
}: ContactParserPanelProps) {
  const [input, setInput] = useState("");
  const [company, setCompany] = useState("");
  const [country, setCountry] = useState("");
  const [clientType, setClientType] = useState("");
  const [contacts, setContacts] = useState<ParsedContact[]>([]);
  const [parsed, setParsed] = useState(false);
  const [columns, setColumns] = useState<ContactColumnKey[]>(() => [...DEFAULT_CONTACT_COLUMNS]);
  const [hidden, setHidden] = useState<Set<ContactColumnKey>>(() => new Set());
  const [customField, setCustomField] = useState<ContactCustomField | null>(null);
  const [customFieldDraft, setCustomFieldDraft] = useState<ContactCustomFieldDraft>({ name: "", value: "" });
  const [customFieldFormOpen, setCustomFieldFormOpen] = useState(false);
  const [skipHeader, setSkipHeader] = useState(false);
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState("");
  const [dragKey, setDragKey] = useState<ContactColumnKey | null>(null);
  const [width, setWidth] = useState(storedParserWidth);
  const [parentWidth, setParentWidth] = useState<number | null>(null);
  const [narrowViewport, setNarrowViewport] = useState(false);
  const [resizing, setResizing] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const resizeStateRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toastTimer = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const readingRef = useRef(false);
  const previousOpenRef = useRef(false);
  const appliedCaptureRef = useRef("");
  const readPageRef = useRef(readPage);
  const onCaptureAppliedRef = useRef(onCaptureApplied);
  const showToastRef = useRef<(message: string, duration?: number) => void>(() => {});
  const readCurrentPageRef = useRef<() => Promise<void>>(async () => {});
  const applyCaptureRef = useRef<(capture: CapturedContactList, notify: boolean, replaceCompany: boolean) => void>(() => {});

  openRef.current = open;
  readPageRef.current = readPage;
  onCaptureAppliedRef.current = onCaptureApplied;

  const visibleColumns = useMemo(() => columns.filter(column => !hidden.has(column)), [columns, hidden]);
  const customFieldVisible = Boolean(customField && !customField.hidden);
  const customFieldDraftName = customFieldDraft.name.trim();
  const customFieldDraftValid = customFieldDraftName.length >= 1
    && customFieldDraftName.length <= CUSTOM_FIELD_NAME_MAX_LENGTH;
  const availableWidth = parentWidth === null ? PARSER_MAX_WIDTH : Math.max(0, parentWidth - PARSER_WEB_MIN_WIDTH);
  const displayWidth = Math.min(width, availableWidth);
  const isNarrow = narrowViewport || (parentWidth !== null && displayWidth < PARSER_MIN_WIDTH);

  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (open) setWidth(storedParserWidth());
  }, [open]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PARSER_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // Persistence is optional when the renderer has no usable localStorage.
    }
  }, [width]);

  useEffect(() => {
    if (!open) return;
    const parent = panelRef.current?.parentElement;
    if (!parent) return;
    const measure = () => setParentWidth(parent.clientWidth > 0 ? parent.clientWidth : null);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(parent);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 720px)");
    const update = () => setNarrowViewport(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    resizeCleanupRef.current?.();
    document.body.classList.remove("contact-parser-resizing");
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const showToast = (message: string, duration = 2200) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), duration);
  };
  showToastRef.current = showToast;

  const applyCapture = (capture: CapturedContactList, notify: boolean, replaceCompany: boolean) => {
    if (capture.count <= 0) {
      if (notify) showToastRef.current("当前页面没有识别到联系人");
      return;
    }
    const next = parseContacts(capture.text);
    if (!next.length) {
      if (notify) showToastRef.current("当前页面没有识别到联系人");
      return;
    }
    setContacts(next);
    setParsed(true);
    setInput("");
    if (capture.company.trim()) {
      setCompany(current => replaceCompany || !current.trim() ? capture.company.trim() : current);
    }
    onCaptureAppliedRef.current?.(capture);
    if (notify) showToastRef.current(`已识别 ${next.length} 个联系人`);
  };
  applyCaptureRef.current = applyCapture;

  const readCurrentPage = async () => {
    const read = readPageRef.current;
    if (!read || readingRef.current) return;
    readingRef.current = true;
    try {
      const result = await read();
      if (!mountedRef.current || !openRef.current) return;
      if (!result.ok) {
        showToastRef.current(result.error.message);
        return;
      }
      applyCaptureRef.current(result.data, true, false);
    } catch {
      // The page read crosses IPC; failure keeps whatever the user already parsed.
      if (mountedRef.current && openRef.current) showToastRef.current("读取本页联系人失败");
    } finally {
      readingRef.current = false;
    }
  };
  readCurrentPageRef.current = readCurrentPage;

  useEffect(() => {
    const openedNow = open && !previousOpenRef.current;
    previousOpenRef.current = open;
    if (!open) return;
    if (initialCapture) {
      const captureKey = `${initialCapture.url}\n${initialCapture.company}\n${initialCapture.count}\n${captureNonce ?? 0}`;
      if (captureKey !== appliedCaptureRef.current) {
        appliedCaptureRef.current = captureKey;
        applyCaptureRef.current(initialCapture, false, true);
        return;
      }
    }
    if (openedNow) void readCurrentPageRef.current();
  }, [open, initialCapture, captureNonce]);

  const runParse = () => {
    const next = parseContacts(input);
    setContacts(next);
    setParsed(true);
    setInput("");
  };

  const addMore = () => {
    const result = appendUniqueContacts(contacts, parseContacts(input));
    setContacts(result.contacts);
    setParsed(true);
    setInput("");
    showToast(`已添加 ${result.added} 条${result.skipped ? `，跳过 ${result.skipped} 条重复` : ""}，共 ${result.contacts.length} 条`);
  };

  const clearAll = () => {
    setInput("");
    setCompany("");
    setCountry("");
    setClientType("");
    setContacts([]);
    setParsed(false);
    setColumns([...DEFAULT_CONTACT_COLUMNS]);
    setHidden(new Set());
    setCustomField(null);
    setCustomFieldDraft({ name: "", value: "" });
    setCustomFieldFormOpen(false);
    showToast("");
  };

  const copyTable = async () => {
    const list = contacts.length ? contacts : parseContacts(input);
    if (!list.length) {
      showToast("没有可复制的联系人");
      return;
    }
    const baseTsv = contactsToTsv(list, {
      columns: visibleColumns,
      company,
      country,
      type: clientType,
      skipHeader,
    });
    const tsv = customField && customFieldVisible
      ? appendTsvColumn(baseTsv, customField.name, customField.value, skipHeader)
      : baseTsv;
    try {
      await navigator.clipboard.writeText(tsv);
      showToast(`已复制 ${list.length} 条到剪贴板`);
    } catch {
      if (copyWithTextarea(tsv)) showToast(`已复制 ${list.length} 条到剪贴板`);
      else showToast("复制失败，请检查剪贴板权限");
    }
  };

  const importContacts = async () => {
    if (!contacts.length) {
      showToast("请先解析联系人");
      return;
    }
    if (!company.trim()) {
      showToast("请先填写公司名再导入");
      return;
    }

    const rows: ImportRow[] = contacts.map(contact => ({
      customerKey: customerKey(company, country),
      companyName: company.trim(),
      email: contact.email.trim(),
      name: contact.name.trim() || undefined,
      title: contact.title.trim() || undefined,
      phone: contact.phone.trim() || undefined,
      country: country.trim() || undefined,
      customerType: clientType || undefined,
      sourceLevel1: "外贸通",
      sourceLevel2: "联系人线索整理",
      tags: contact.tag.trim() ? [contact.tag.trim()] : undefined,
      remark: customField?.value ? `${customField.name}：${customField.value}` : undefined,
    }));
    const validRows = rows.filter(row => !importRowIssue(row));
    const skipped = rows.length - validRows.length;
    if (!validRows.length) {
      showToast("没有可导入的联系人，请检查邮箱、姓名或电话");
      return;
    }

    setImporting(true);
    const totals = { created: 0, duplicate: 0, other: 0 };
    try {
      for (let offset = 0; offset < validRows.length; offset += IMPORT_BATCH_ROWS) {
        const result = await window.api.invoke(ONLINE_CHANNELS.IMPORT, {
          source: "waimao",
          sourceDetail: "联系人线索整理",
          companyMatching: true,
          idempotencyKey: crypto.randomUUID(),
          rows: validRows.slice(offset, offset + IMPORT_BATCH_ROWS),
        }) as Result<ImportReceipt>;
        if (!result.ok) {
          showToast(`导入中断：已导入 ${totals.created} 条；${result.error.message}`, 6000);
          return;
        }
        for (const row of result.data.rows) {
          if (row.status === "created") totals.created += 1;
          else if (row.status === "duplicate") totals.duplicate += 1;
          else totals.other += 1;
        }
      }
      const parts = [`已导入 ${totals.created} 条`];
      if (totals.duplicate) parts.push(`已存在 ${totals.duplicate} 条`);
      if (totals.other) parts.push(`${totals.other} 条未保存`);
      if (skipped) parts.push(`跳过 ${skipped} 条缺少身份信息`);
      showToast(parts.join("，"), 5000);
    } catch (errorValue) {
      const message = errorValue instanceof Error ? errorValue.message : "请稍后重试";
      showToast(`导入中断：已导入 ${totals.created} 条；${message}`, 6000);
    } finally {
      setImporting(false);
    }
  };

  const toggleColumn = (column: ContactColumnKey) => {
    setHidden(previous => {
      const next = new Set(previous);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  };

  const beginCustomField = () => {
    setCustomFieldDraft({ name: "", value: "" });
    setCustomFieldFormOpen(true);
  };

  const cancelCustomField = () => {
    setCustomFieldDraft({ name: "", value: "" });
    setCustomFieldFormOpen(false);
  };

  const confirmCustomField = () => {
    if (!customFieldDraftValid) return;
    const value = customFieldDraft.value.trim();
    setCustomField({ name: customFieldDraftName, value, hidden: false });
    setCustomFieldDraft({ name: "", value: "" });
    setCustomFieldFormOpen(false);
  };

  const removeCustomField = () => {
    setCustomField(null);
    setCustomFieldDraft({ name: "", value: "" });
    setCustomFieldFormOpen(false);
  };

  const toggleCustomField = () => {
    setCustomField(previous => previous ? { ...previous, hidden: !previous.hidden } : previous);
  };

  const reorderColumns = (target: ContactColumnKey) => {
    if (!dragKey || dragKey === target) return;
    const visible = columns.filter(column => !hidden.has(column));
    const from = visible.indexOf(dragKey);
    const to = visible.indexOf(target);
    if (from < 0 || to < 0) return;
    const next = [...visible];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    setColumns([...next, ...columns.filter(column => hidden.has(column))]);
    setDragKey(null);
  };

  const onDragStart = (event: DragEvent<HTMLTableCellElement>, column: ContactColumnKey) => {
    setDragKey(column);
    event.dataTransfer.effectAllowed = "move";
  };

  const resizePanel = (nextWidth: number) => {
    const containerWidth = panelRef.current?.parentElement?.clientWidth;
    const containerLimit = containerWidth && containerWidth > 0
      ? containerWidth - PARSER_WEB_MIN_WIDTH
      : PARSER_MAX_WIDTH;
    const upper = Math.max(PARSER_MIN_WIDTH, Math.min(PARSER_MAX_WIDTH, containerLimit));
    setWidth(Math.min(Math.max(nextWidth, PARSER_MIN_WIDTH), upper));
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isNarrow) return;
    event.preventDefault();
    event.stopPropagation();
    resizeCleanupRef.current?.();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events and a detached renderer can reject capture; document listeners still finish the drag.
    }
    const start = { pointerId: event.pointerId, startX: event.clientX, startWidth: displayWidth };
    resizeStateRef.current = start;
    setResizing(true);
    document.body.classList.add("contact-parser-resizing");
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== start.pointerId || !resizeStateRef.current) return;
      moveEvent.preventDefault();
      resizePanel(start.startWidth + start.startX - moveEvent.clientX);
    };
    const stop = () => {
      resizeStateRef.current = null;
      setResizing(false);
      document.body.classList.remove("contact-parser-resizing");
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
      resizeCleanupRef.current = null;
    };
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
    resizeCleanupRef.current = stop;
  };

  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isNarrow) return;
    if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      resizePanel(PARSER_DEFAULT_WIDTH);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    resizePanel(width + (event.key === "ArrowLeft" ? PARSER_KEYBOARD_STEP : -PARSER_KEYBOARD_STEP));
  };

  const cellValue = (column: ContactColumnKey, contact: ParsedContact): string => {
    switch (column) {
      case "company": return company.trim();
      case "type": return clientType;
      case "country": return country.trim();
      case "name": return contact.name;
      case "title": return contact.title;
      case "email": return contact.email;
      case "phone": return contact.phone;
      case "tag": return contact.tag;
    }
  };

  return (
    <aside
      ref={panelRef}
      className={`contact-parser-panel${isNarrow ? " is-narrow" : ""}${resizing ? " is-resizing" : ""}`}
      aria-label="客户线索整理"
      hidden={!open}
      style={{ flexBasis: displayWidth, width: displayWidth }}
    >
      <div
        className="contact-parser-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整客户线索整理宽度"
        aria-valuemin={PARSER_MIN_WIDTH}
        aria-valuemax={PARSER_MAX_WIDTH}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        hidden={isNarrow}
        onPointerDown={onResizePointerDown}
        onKeyDown={onResizeKeyDown}
        onDoubleClick={() => resizePanel(PARSER_DEFAULT_WIDTH)}
      />
      <header className="contact-parser-head">
        <span>客户线索整理</span>
        <button type="button" title="收起" aria-label="收起客户线索整理" onClick={onClose}>
          <CloseOutlined aria-hidden="true" />
        </button>
      </header>

      <div className="contact-parser-scroll">
        <div className="contact-parser-fields">
          <label>
            <span>公司</span>
            <input value={company} onChange={event => setCompany(event.target.value)} placeholder="公司名" />
          </label>
          <label>
            <span>国家</span>
            <input value={country} onChange={event => setCountry(event.target.value)} placeholder="可选" />
          </label>
          <label>
            <span>类型</span>
            <select value={clientType} onChange={event => setClientType(event.target.value)}>
              <option value="">可选</option>
              {CLIENT_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
        </div>

        {readPage ? (
          <div className="contact-parser-read">
            <button type="button" onClick={() => void readCurrentPageRef.current()}>
              <SyncOutlined aria-hidden="true" />
              读取本页
            </button>
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          className="contact-parser-input"
          value={input}
          onChange={event => setInput(event.target.value)}
          placeholder="粘贴外贸通联系人数据"
          spellCheck={false}
        />

        <div className="contact-parser-actions">
          <button type="button" className="primary" onClick={runParse}>解析</button>
          <button type="button" onClick={addMore} disabled={!input.trim()}>继续添加</button>
          <button type="button" onClick={() => void copyTable()}>复制表格</button>
          <button type="button" className="import" onClick={() => void importContacts()} disabled={!contacts.length || importing}>
            {importing ? "导入中…" : "导入线索"}
          </button>
          <button type="button" onClick={clearAll}>清空</button>
          <span className="contact-parser-count">{contacts.length ? `${contacts.length} 条` : ""}</span>
        </div>

        <div className="contact-parser-options">
          <label>
            <input type="checkbox" checked={skipHeader} onChange={event => setSkipHeader(event.target.checked)} />
            去除表头
          </label>
          <span>点列名隐藏，拖动调序</span>
        </div>

        <div className="contact-parser-chips">
          {columns.map(column => (
            <button
              key={column}
              type="button"
              className={hidden.has(column) ? "is-off" : ""}
              aria-pressed={!hidden.has(column)}
              onClick={() => toggleColumn(column)}
            >
              {CONTACT_COLUMN_LABELS[column]}
            </button>
          ))}
          {customField ? (
            <div className={`contact-parser-custom-chip${customField.hidden ? " is-off" : ""}`}>
              <button
                type="button"
                className="contact-parser-custom-chip-toggle"
                aria-pressed={!customField.hidden}
                onClick={toggleCustomField}
              >
                {customField.name}
              </button>
              <button
                type="button"
                className="contact-parser-custom-chip-remove"
                aria-label={`删除自定义字段 ${customField.name}`}
                onClick={removeCustomField}
              >
                ×
              </button>
            </div>
          ) : !customFieldFormOpen ? (
            <button
              type="button"
              className="contact-parser-add-field"
              title="新增自定义字段"
              aria-label="新增自定义字段"
              onClick={beginCustomField}
            >
              <PlusOutlined aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {customFieldFormOpen ? (
          <form
            className="contact-parser-custom-field-form"
            onSubmit={event => {
              event.preventDefault();
              confirmCustomField();
            }}
          >
            <input
              autoFocus
              required
              maxLength={CUSTOM_FIELD_NAME_MAX_LENGTH}
              aria-label="自定义字段名"
              placeholder="字段名"
              value={customFieldDraft.name}
              onChange={event => setCustomFieldDraft(previous => ({ ...previous, name: event.target.value }))}
            />
            <input
              aria-label="自定义字段值"
              placeholder="统一值"
              value={customFieldDraft.value}
              onChange={event => setCustomFieldDraft(previous => ({ ...previous, value: event.target.value }))}
            />
            <button type="submit" disabled={!customFieldDraftValid}>确定</button>
            <button type="button" onClick={cancelCustomField}>取消</button>
          </form>
        ) : null}

        {contacts.length > 0 ? (
          <div className="contact-parser-table-wrap">
            <table className="contact-parser-table">
              <thead>
                <tr>
                  {visibleColumns.map(column => (
                    <th
                      key={column}
                      draggable
                      onDragStart={event => onDragStart(event, column)}
                      onDragEnd={() => setDragKey(null)}
                      onDragOver={event => event.preventDefault()}
                      onDrop={event => { event.preventDefault(); reorderColumns(column); }}
                    >
                      {CONTACT_COLUMN_LABELS[column]}
                    </th>
                  ))}
                  {customFieldVisible ? <th className="contact-parser-custom-column">{customField?.name}</th> : null}
                </tr>
              </thead>
              <tbody>
                {contacts.map((contact, index) => (
                  <tr key={`${contact.email || contact.phone}-${index}`}>
                    {visibleColumns.map(column => {
                      const value = cellValue(column, contact);
                      if (column === "email") return <td key={column} className="is-email">{value}</td>;
                      if (column === "tag") return <td key={column}>{value ? <span className="is-tag">{value}</span> : ""}</td>;
                      if (column === "name") return <td key={column}><strong>{value}</strong></td>;
                      return <td key={column}>{value}</td>;
                    })}
                    {customFieldVisible ? <td className="contact-parser-custom-column">{customField?.value}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="contact-parser-guide">
            {parsed ? (
              <p>未识别到联系人，请检查粘贴格式。</p>
            ) : (
              <ol>
                <li>在外贸通联系人列表中，从第一个按住选到最后一个（可选 100 条/页），复制后粘贴到上方并点“解析”。</li>
                <li>填写公司名后点“导入线索”，直接进入 Prospector 的我的线索；也可以点“复制表格”粘贴到 Excel 或 WPS。</li>
                <li>按邮箱识别联系人，自动提取邮箱下方的电话号码，卡片里的网址会忽略。</li>
                <li>“继续添加”时相同邮箱不会重复添加。</li>
              </ol>
            )}
          </div>
        )}
      </div>

      <div className={`contact-parser-toast${toast ? " is-visible" : ""}`} role="status" aria-live="polite">
        {toast}
      </div>
    </aside>
  );
}
