import { invalidateDomain } from "../../lib/cacheDeps";
import { isPermissionDenied } from "../../lib/permissionGate";
import { useRouterState } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef, type ReactNode, type ComponentRef } from "react";
import { createPortal } from "react-dom";
import { Table, Button, Input, Space, Tag, message, Form, Select, Popover, Checkbox } from "antd";
import { PlusOutlined, SearchOutlined, DeleteOutlined, SettingOutlined, ImportOutlined, PartitionOutlined, MailOutlined, ExportOutlined, MoreOutlined, LeftOutlined, CloseOutlined, FilterOutlined } from "@ant-design/icons";
import type { TableColumnsType } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { useInfiniteContacts, useUpsertContact, type Contact, type ContactDataPort, type ContactDataResult, type ContactFilters } from "../../hooks/useContacts";
import { ContactDetailDrawer, ContactDetailLayout, SectionTitle, CLIENT_TYPE, STATUS_META, STAGE_META, CRM_STAGES, COUNTRIES } from "../../components/ContactDetail";
import { ImportDrawer, type ImportDrawerPort } from "../../components/ImportDrawer";
import { LeadIngressConflictDrawer, type LeadIngressConflictTarget } from "../customers/LeadIngressConflictDrawer";

/* ---------- 可配置列定义 ---------- */
const COLS_KEY = "contacts-cols";
const CENTER_COLS_KEY = "contacts-cols-lead-fields";
const REQUIRED_COLS = ["assignee"] as const;
const LOCAL_DEFAULT_COLS = ["name", "email", "companyName", "clientType", "status", "relationshipStage", "stage", "title", "source", "assignee"];
const SCROLL_THUMB_MIN_HEIGHT = 24;
const SCROLL_THUMB_HIDE_MS = 520;
const SCROLL_KEY_STEP = 42;
const LOAD_MORE_DISTANCE_PX = 240;
const CONTACT_TABLE_MIN_HEIGHT = 240;
const DELETE_DENIED_MESSAGE_KEY = "contact-delete-denied";
const DELETE_DENIED_HINT = "分配线索的接收人不能删除，需要来源管理员处理；如果权限刚变化，请刷新后重试";
const DEFAULT_COLS = ["companyName", "country", "clientType", "name", "email", "title", "phone", "whatsapp", "status", "relationshipStage", "stage", "assignee", "sourceLevel1", "sourceLevel2"];
const withRequiredCols = (cols: string[]) => [...new Set([...cols, ...REQUIRED_COLS])];
const normalizeCenterColumnOrder = (cols: string[]) => {
  const selected = new Set(withRequiredCols(cols));
  return [...DEFAULT_COLS.filter(key => selected.has(key)), ...cols.filter(key => !DEFAULT_COLS.includes(key) && selected.has(key))];
};

interface ColDef { key: string; title: string; width?: number; render: (c: Contact) => ReactNode; }
interface ContactInfiniteData {
  pages: ContactDataResult<{ items: Contact[]; total: number }>[];
  pageParams: number[];
}

const isContactInfiniteData = (value: unknown): value is ContactInfiniteData => {
  const candidate = value as Partial<ContactInfiniteData> | null;
  return Boolean(candidate && Array.isArray(candidate.pages));
};

// 单元格用原生 title 悬浮提示：50 行 × 10 列若包 antd Tooltip（含操作列共 ~500 实例），
// 每次进页挂载开销是"切页卡一下"的主体；原生 title 零组件成本，Chromium 上表现一致
const Muted = ({ v }: { v: string | null | undefined }) => (
  <span className="text-xs text-gray-500 block truncate" title={v || undefined}>{v || "-"}</span>
);
const Dash = () => <span className="text-xs text-gray-300">—</span>;
const fmtDate = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }) : "-";
const parseTags = (s: string | null): string[] => {
  if (!s) return [];
  try { const a = JSON.parse(s); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
};
const inCrm = (contact: Contact) => contact.dataSource === 'center' ? ['contacted', 'replied', 'bounced', 'autoreply'].includes(contact.touchStatus ?? '') : contact.status === 'reached';
const TOUCH_STATUS_META: Record<string, { label: string; color: string }> = {
  uncontacted: { label: '未触达', color: 'default' },
  contacted: { label: '已触达', color: 'blue' },
  replied: { label: '已收到', color: 'green' },
  bounced: { label: '退信', color: 'red' },
  autoreply: { label: '自动回复', color: 'orange' },
};

const COLUMN_DEFS: ColDef[] = [
  {
    key: "name", title: "联系人姓名", width: 120,
    render: (c) => {
      const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email.split("@")[0];
      return <span className="text-xs font-medium text-gray-800 block truncate" title={name}>{name}{c.isShared && <Tag className="text-[10px] my-0 ml-1 leading-none">协作</Tag>}</span>;
    },
  },
  {
    key: "email", title: "邮箱", width: 200,
    render: (c) => <span className="text-xs font-mono text-blue-600 block truncate" title={c.email}>{c.email}</span>,
  },
  { key: "firstName", title: "名", width: 100, render: (c) => <Muted v={c.firstName} /> },
  { key: "lastName", title: "姓", width: 100, render: (c) => <Muted v={c.lastName} /> },
  { key: "companyName", title: "公司名", width: 140, render: (c) => <Muted v={c.companyName} /> },
  { key: "businessType", title: "业务类型", width: 110, render: (c) => <Muted v={c.businessType} /> },
  { key: "website", title: "网站", width: 150, render: (c) => <Muted v={c.website} /> },
  { key: "title", title: "职位 / Title", width: 120, render: (c) => <Muted v={c.title} /> },
  {
    key: "clientType", title: "客户类型", width: 88,
    render: (c) => {
      const m = c.clientType ? CLIENT_TYPE[c.clientType] : null;
      return m ? <Tag color={m.color} data-client-type={c.clientType} className="contact-client-type-tag text-[10px] my-0 leading-none py-0.5 px-1.5">{m.label}</Tag> : <Dash />;
    },
  },
  {
    key: "status", title: "联系状态", width: 88,
    render: (c) => {
      const m = c.dataSource === 'center' ? TOUCH_STATUS_META[c.touchStatus ?? ''] : STATUS_META[c.status || ""];
      return m ? <Tag color={m.color} className="text-[10px] my-0 leading-none py-0.5 px-1.5">{m.label}</Tag> : <Dash />;
    },
  },
  {
    key: "stage", title: "发送阶段", width: 80,
    render: (c) => {
      const m = STAGE_META[c.stage || ""];
      return m ? <Tag color={m.color} className="text-[10px] my-0 leading-none py-0.5 px-1.5">{m.label}</Tag> : <Dash />;
    },
  },
  {
    key: "relationshipStage", title: "客户阶段", width: 88,
    render: (c) => {
      const m = CRM_STAGES.find(stage => stage.key === c.relationshipStage);
      return m ? <Tag color={m.color} className="text-[10px] my-0 leading-none py-0.5 px-1.5">{m.label}</Tag> : <Dash />;
    },
  },
  { key: "phone", title: "电话", width: 130, render: (c) => <Muted v={c.phone} /> },
  { key: "whatsapp", title: "WhatsApp", width: 130, render: (c) => <Muted v={c.whatsapp} /> },
  { key: "linkedinUrl", title: "LinkedIn", width: 150, render: (c) => <Muted v={c.linkedinUrl} /> },
  { key: "language", title: "语言", width: 70, render: (c) => <Muted v={c.language} /> },
  { key: "country", title: "国家", width: 70, render: (c) => <Muted v={c.country} /> },
  { key: "sourceLevel1", title: "一级来源", width: 110, render: (c) => <Muted v={c.sourceLevel1} /> },
  { key: "sourceLevel2", title: "二级来源", width: 130, render: (c) => <Muted v={c.sourceLevel2} /> },
  {
    key: "source", title: "导入批次来源", width: 120,
    render: (c) => c.source ? <Tag className="text-[10px] my-0 leading-none px-1.5">{c.source}</Tag> : <Dash />,
  },
  {
    key: "assignee", title: "归属", width: 100,
    render: (c) => {
      const owner = c.assignee?.trim();
      return <Tag color={owner ? "blue" : "default"} className="contact-ownership-tag text-[10px] my-0 leading-none py-0.5 px-1.5" title={owner || "未分配"}>{owner || "未分配"}</Tag>;
    },
  },
  {
    key: "tags", title: "标签", width: 90,
    render: (c) => {
      const key = parseTags(c.tags)[0];
      return key ? <Tag className="text-[10px] my-0 leading-none py-0.5 px-1.5">{key}</Tag> : <Dash />;
    },
  },
  { key: "createdAt", title: "创建", width: 80, render: (c) => <Muted v={fmtDate(c.createdAt)} /> },
  { key: "updatedAt", title: "更新", width: 80, render: (c) => <Muted v={fmtDate(c.updatedAt)} /> },
];

export function ContactList({ dataPort, importPort, onAssign, renderDetail, headerActionsTarget, online = true }: {
  dataPort?: ContactDataPort; importPort?: ImportDrawerPort;
  onAssign?: (ids: number[]) => void;
  renderDetail?: (contact: Contact | null, close: () => void) => ReactNode;
  headerActionsTarget?: HTMLElement | null;
  online?: boolean;
} = {}) {
  const location = useRouterState({ select: s => s.location });
  const portKey = dataPort?.key ?? 'local';
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filters, setFilters] = useState<ContactFilters>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addConflict, setAddConflict] = useState<LeadIngressConflictTarget | null>(null);
  const [returnInboxId, setReturnInboxId] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [actionsView, setActionsView] = useState<"main" | "columns" | "export">("main");
  const [detailContact, setDetailContact] = useState<Contact | null>(null);
  const [deletingIds, setDeletingIds] = useState<number[]>([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  // 从收件箱跳转（#/customers?detail=id）的目标联系人：数据到达后滚动定位 + 高亮 + 展开
  const [pendingDetailId, setPendingDetailId] = useState<number | null>(null);
  // antd 5 顶层未导出 TableRef 类型：用 ComponentRef<typeof Table>（含 ref.scrollTo）并显式调用
  const tableRef = useRef<ComponentRef<typeof Table>>(null);
  // 虚拟表格需要明确的视口高度；只渲染可视行，避免滚动加载后整表 DOM 无限增长。
  const tableBoxRef = useRef<HTMLDivElement>(null);
  const [tableH, setTableH] = useState(480);
  // Virtual tables scroll inside rc-virtual-list's holder, not the plain body wrapper.
  const tableScroller = () => tableRef.current?.nativeElement.querySelector<HTMLElement>('.ant-table-tbody-virtual-holder')
    ?? tableRef.current?.nativeElement.querySelector<HTMLElement>('.ant-table-body')
    ?? tableRef.current?.nativeElement.querySelector<HTMLElement>('.ant-table-content');
  useEffect(() => {
    const el = tableBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setTableH(Math.max(CONTACT_TABLE_MIN_HEIGHT, el.clientHeight - 2));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [visibleCols, setVisibleCols] = useState<string[]>(() => {
    try {
      const current = dataPort ? localStorage.getItem(CENTER_COLS_KEY) : null;
      const s = current ?? localStorage.getItem(COLS_KEY);
      const saved = s ? JSON.parse(s) as string[] : dataPort ? DEFAULT_COLS : LOCAL_DEFAULT_COLS;
      const migrated = dataPort && !current ? [...new Set(saved.flatMap(key => key === 'source' ? ['sourceLevel1', 'sourceLevel2'] : [key]))] : saved;
      return dataPort ? normalizeCenterColumnOrder(migrated) : withRequiredCols(migrated);
    } catch { return withRequiredCols(dataPort ? DEFAULT_COLS : LOCAL_DEFAULT_COLS); }
  });
  const [form] = Form.useForm();

  // 搜索防抖：输入逐键触发查询会连续打"COUNT+JOIN+LIKE+ORDER BY"全表扫描（主进程同步查询，会阻塞事件循环）
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data, isLoading, error, dataUpdatedAt, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteContacts({ search: debouncedSearch, ...filters }, dataPort);
  const upsertContact = useUpsertContact(dataPort);
  const qc = useQueryClient();

  useEffect(() => {
    setSelectedRowKeys([]);
    setDetailContact(null);
    setPendingDetailId(null);
    setDeletingIds([]);
    const scroller = tableScroller();
    if (scroller) scroller.scrollTop = 0;
  }, [portKey]);

  const pages = data?.pages ?? [];
  const failedPage = pages.find(page => !page.success);
  const contacts = useMemo(() => [...new Map(pages.flatMap(page => page.success ? page.data?.items ?? [] : []).map(row => [row.id, row])).values()], [pages]);
  const total = useMemo(() => {
    for (let index = pages.length - 1; index >= 0; index--) {
      const page = pages[index];
      if (page?.success && page.data) return page.data.total;
    }
    return 0;
  }, [pages]);

  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    // Capture scroll from whichever element antd picks (plain body, virtual holder, ...).
    const host = tableBoxRef.current;
    if (!host) return;
    let requested = false;
    const loadIfNearBottom = (event: Event) => {
      if (requested) return;
      const scroller = event.target as HTMLElement | null;
      if (!scroller || typeof scroller.scrollHeight !== 'number') return;
      const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (remaining > LOAD_MORE_DISTANCE_PX) return;
      requested = true;
      void fetchNextPage().finally(() => { requested = false; });
    };
    host.addEventListener('scroll', loadIfNearBottom, { passive: true, capture: true });
    return () => host.removeEventListener('scroll', loadIfNearBottom, { capture: true });
  }, [contacts.length, fetchNextPage, hasNextPage, isFetchingNextPage]);

  // Native vertical scrollbars reserve a gutter even when transparent. Overlay only
  // this table's vertical control so its header and fixed action cells reach the border.
  useEffect(() => {
    const scroller = tableScroller();
    const container = scroller?.parentElement;
    if (!scroller || !container || typeof ResizeObserver === 'undefined') return;
    const rail = document.createElement('div');
    const thumb = document.createElement('div');
    rail.className = 'contact-scroll-rail'; thumb.className = 'contact-scroll-thumb';
    rail.tabIndex = 0; rail.setAttribute('role', 'scrollbar');
    rail.setAttribute('aria-label', '联系人纵向滚动'); rail.setAttribute('aria-orientation', 'vertical');
    rail.append(thumb); container.append(rail);
    let timer: ReturnType<typeof setTimeout>;
    let drag: { y: number; top: number } | null = null;
    let travel = 0, maximum = 0;
    let frame = 0;
    const paint = () => {
      frame = 0;
      thumb.style.transform = `translateY(${maximum ? scroller.scrollTop / maximum * travel : 0}px)`;
      rail.setAttribute('aria-valuenow', String(Math.round(scroller.scrollTop)));
    };
    const schedulePaint = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const measure = () => {
      const height = scroller.clientHeight;
      maximum = Math.max(0, scroller.scrollHeight - height);
      const thumbHeight = Math.min(height, Math.max(SCROLL_THUMB_MIN_HEIGHT, height * height / scroller.scrollHeight));
      travel = height - thumbHeight;
      rail.hidden = maximum === 0; rail.style.height = `${height}px`;
      rail.style.top = `${scroller.getBoundingClientRect().top - container.getBoundingClientRect().top}px`;
      thumb.style.height = `${thumbHeight}px`;
      rail.setAttribute('aria-valuemin', '0'); rail.setAttribute('aria-valuemax', String(maximum));
      paint();
    };
    const show = () => {
      rail.classList.add('is-active'); schedulePaint(); clearTimeout(timer);
      timer = setTimeout(() => { if (!drag) rail.classList.remove('is-active'); }, SCROLL_THUMB_HIDE_MS);
    };
    rail.onpointerdown = event => {
      if (event.button !== 0 || !maximum || !travel) return;
      event.preventDefault(); rail.focus({ preventScroll: true });
      if (event.target !== thumb) scroller.scrollTop = (event.clientY - rail.getBoundingClientRect().top - thumb.offsetHeight / 2) / travel * maximum;
      drag = { y: event.clientY, top: scroller.scrollTop }; rail.setPointerCapture(event.pointerId); show();
    };
    rail.onpointermove = event => { if (drag && travel) { scroller.scrollTop = drag.top + (event.clientY - drag.y) / travel * maximum; show(); } };
    rail.onpointerup = rail.onpointercancel = () => { drag = null; show(); };
    rail.onkeydown = event => {
      const delta = { ArrowDown: SCROLL_KEY_STEP, ArrowUp: -SCROLL_KEY_STEP, PageDown: scroller.clientHeight, PageUp: -scroller.clientHeight }[event.key];
      if (delta === undefined && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault(); scroller.scrollTop = event.key === 'Home' ? 0 : event.key === 'End' ? maximum : scroller.scrollTop + delta!; show();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroller); if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    let previousTop = scroller.scrollTop;
    const onScroll = () => { if (scroller.scrollTop !== previousTop) { previousTop = scroller.scrollTop; show(); } };
    scroller.addEventListener('scroll', onScroll, { passive: true }); measure();
    return () => { clearTimeout(timer); if (frame) cancelAnimationFrame(frame); observer.disconnect(); scroller.removeEventListener('scroll', onScroll); rail.remove(); };
  }, [dataUpdatedAt]);

  useEffect(() => {
    if (!dataPort || failedPage || !selectedRowKeys.length) return;
    let active = true;
    // A paginated row disappearing does not prove loss of access; reconcile against the full authorized scope.
    void dataPort.listIds({}).then(result => {
      if (!active || !result.success || !result.data) return;
      const allowed = new Set(result.data.ids);
      setSelectedRowKeys(previous => previous.every(id => allowed.has(Number(id))) ? previous : previous.filter(id => allowed.has(Number(id))));
    }).catch(() => { /* Retain selection while the authorized ID list is unavailable. */ });
    return () => { active = false; };
  }, [dataPort, dataUpdatedAt, failedPage, selectedRowKeys.length]);

  // 跳转定位：目标联系人出现在当前列表数据后 → 高亮该行 + 滚动到可视区 + 详情已由上方打开
  useEffect(() => {
    if (pendingDetailId == null || !data || isLoading) return;
    const idx = contacts.findIndex(c => c.id === pendingDetailId);
    if (idx < 0) {
      if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
      else if (!hasNextPage) setPendingDetailId(null);
      return;
    }
    setSelectedRowKeys([pendingDetailId]);
    requestAnimationFrame(() => {
      try { tableRef.current?.scrollTo?.({ index: idx }); } catch { /* 老版本无 scrollTo 时忽略 */ }
    });
    setPendingDetailId(null);
  }, [contacts, data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading, pendingDetailId]);

  // 跨页全选：拉取当前搜索结果的全部 id（服务端分页时表头全选只能选当前页 50 条）
  const selectAllMatched = async () => {
    const r = await (dataPort ? dataPort.listIds({ search: debouncedSearch }) : window.api.invoke("contacts:listIds", { search: debouncedSearch })) as
      { success: boolean; data?: { ids: number[] }; error?: string };
    if (r?.success && r.data) {
      setSelectedRowKeys(r.data.ids);
      message.success(`已选中全部 ${r.data.ids.length} 个匹配联系人`);
    } else message.error(r?.error || "选择失败");
  };

  const deleteContacts = async (ids: number[], previousSelection: React.Key[] = selectedRowKeys) => {
    if (!ids.length || deletingIds.length) return;
    if (dataPort && (!online || !dataPort.deleteBatch)) {
      message.error(!online ? "当前离线，无法删除联系人" : "当前联系人数据源不支持删除");
      return;
    }
    const queryKey = dataPort ? "center-contacts" : "contacts";
    const cached = qc.getQueriesData<ContactDataResult<{ items: Contact[]; total: number }> | ContactInfiniteData>({ queryKey: [queryKey] });
    const loaded = new Map<number, Contact>();
    for (const [, cachedValue] of cached) {
      if (isContactInfiniteData(cachedValue)) {
        for (const page of cachedValue.pages) {
          if (!page.success || !page.data) continue;
          for (const row of page.data.items) loaded.set(row.id, row);
        }
        continue;
      }
      if (!cachedValue?.success || !cachedValue.data) continue;
      for (const row of cachedValue.data.items) loaded.set(row.id, row);
    }
    for (const row of contacts) loaded.set(row.id, row);
    if (dataPort) {
      const blocked = ids.filter(id => isPermissionDenied(loaded.get(id)?.canDelete)).length;
      if (blocked) {
        message.error({
          key: DELETE_DENIED_MESSAGE_KEY,
          content: blocked === ids.length
            ? `选中的 ${ids.length} 条线索是管理员分配的，接收人不能删除`
            : `选中的 ${ids.length} 条中有 ${blocked} 条不能删除，请取消选择这些线索后再试`,
        });
        return;
      }
    }
    const selected = new Set(ids);
    setDeletingIds(ids);
    try {
      const result = await (dataPort
        ? dataPort.deleteBatch!(ids, [...loaded.values()])
        : ids.length === 1
          ? window.api.invoke("contacts:delete", ids[0])
          : window.api.invoke("contacts:deleteBatch", ids)) as { success: boolean; error?: string };
      if (!result?.success) {
        message.error(result?.error || "删除失败，请稍后重试");
        return;
      }
      for (const [key, previous] of cached) {
        if (isContactInfiniteData(previous)) {
          const pages = previous.pages.map(page => {
            if (!page.success || !page.data) return page;
            return {
              ...page,
              data: {
                ...page.data,
                items: page.data.items.filter(item => !selected.has(item.id)),
                total: Math.max(0, page.data.total - selected.size),
              },
            };
          });
          qc.setQueryData(key, { ...previous, pages });
          continue;
        }
        if (!previous?.success || !previous.data) continue;
        const items = previous.data.items.filter(item => !selected.has(item.id));
        if (items.length === previous.data.items.length) continue;
        qc.setQueryData(key, { ...previous, data: { ...previous.data, items, total: Math.max(0, previous.data.total - (previous.data.items.length - items.length)) } });
      }
      setSelectedRowKeys(previous => previous.filter(key => !selected.has(Number(key))));
      message.success(`已删除 ${ids.length} 个联系人`);
      if (dataPort) {
        for (const key of ["center-contacts", "center-companies", "center-company-detail", "center-contact-detail", "search", "center-assignment", "inbox"]) {
          void qc.invalidateQueries({ queryKey: [key] });
        }
      } else {
        invalidateDomain(qc, "contacts");
      }
    } catch (error) {
      message.error(error instanceof Error && error.message ? error.message : "删除失败，请稍后重试");
    } finally {
      setDeletingIds([]);
    }
  };

  const batchDelete = () => {
    const ids = selectedRowKeys.map(k => Number(k)).filter(n => Number.isInteger(n) && n > 0);
    void deleteContacts(ids);
  };

  // ── 导出（原独立导出页功能并入：联系人 CSV / 跟进记录 CSV）──
  const [exporting, setExporting] = useState(false);
  const downloadCsv = (content: string, filename: string) => {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };
  const handleExport = async (kind: "contacts" | "notes") => {
    setExporting(true);
    try {
      const result = dataPort?.export ? await dataPort.export(kind, { search: debouncedSearch }) : kind === "contacts"
        ? await window.api.invoke("export:contactsToExcel", { search: debouncedSearch })
        : await window.api.invoke("export:notesToCsv");
      const r = result as { success: boolean; data?: string; error?: string };
      if (!r?.success) { message.error(r?.error || "导出失败"); return; }
      const name = kind === "contacts" ? "contacts" : "跟进记录";
      downloadCsv(r.data || "", `${name}_${new Date().toISOString().slice(0, 10)}.csv`);
      message.success("导出完成");
    } catch {
      message.error("导出失败");
    } finally {
      setExporting(false);
    }
  };

  // 从收件箱跳转来的预填/详情（读 hash 路由的 search 部分）
  useEffect(() => {
    if (location.pathname !== "/customers") return;
    const rawHash = window.location.hash; // 如 "#/customers?view=table&add=1&email=..." 或 "#/customers?view=table&detail=123"
    const qs = rawHash.includes("?") ? rawHash.split("?")[1] : "";
    if (!qs) return;
    const sp = new URLSearchParams(qs);
    if (sp.get("view") && sp.get("view") !== "table") return;

    // 打开详情 — 直接按 id 拉取，不依赖当前分页/筛选结果（否则目标联系人不在当前页就弹不出）
    const detailId = sp.get("detail");
    if (detailId) {
      // Inbox detail IDs refer to SQLite. Never reinterpret them as center IDs.
      if (dataPort) { message.info("请在联系人列表中选择中心联系人"); return; }
      const id = Number(detailId);
      if (!isNaN(id)) {
        window.api.invoke("contacts:getById", id).then((res) => {
          const r = res as { success: boolean; data?: Contact };
          if (r?.success && r.data) setDetailContact(r.data);
        });
        // 跳转定位：清掉搜索（保证目标行在结果集里），再用 listIds（与列表同排序）
        // 算出目标所在页码，数据到位后由下方 effect 滚动定位 + 高亮 + 保持详情展开
        setSearch("");
        setDebouncedSearch("");
        setPendingDetailId(id);
      }
      window.location.hash = rawHash.split("?")[0]!;
      return;
    }

    // 新增预填
    if (sp.get("add") === "1" && sp.get("email")) {
      const inboxId = Number(sp.get("inbox"));
      setReturnInboxId(Number.isSafeInteger(inboxId) && inboxId > 0 ? inboxId : null);
      form.setFieldsValue({
        email: sp.get("email") || "",
        companyName: sp.get("company") || "",
        firstName: sp.get("firstName") || "",
        lastName: sp.get("lastName") || "",
        clientType: sp.get("clientType") || undefined,
        ...(dataPort ? {customerType: CLIENT_TYPE[sp.get("clientType") ?? '']?.label} : {}),
      });
      setAddOpen(true);
      window.location.hash = rawHash.split("?")[0]!;
    }
  }, [form, location.pathname, location.searchStr, dataPort]);

  const updateCols = (cols: string[]) => {
    const next = dataPort ? normalizeCenterColumnOrder(cols) : withRequiredCols(cols);
    setVisibleCols(next);
    localStorage.setItem(dataPort ? CENTER_COLS_KEY : COLS_KEY, JSON.stringify(next));
  };

  const visibleDefinitions = visibleCols.flatMap(key => COLUMN_DEFS.find(d => d.key === key) ?? []);
  const columns: TableColumnsType<Contact> = [
    ...visibleDefinitions.map((d, index) => ({
      title: d.title, key: d.key, width: d.width,
      // 横向滚动时保留首个字段作为行身份，避免滚到右侧后认不出是哪家公司。
      fixed: index === 0 ? "left" as const : undefined,
      render: (_: unknown, r: Contact) => d.render(r),
    })),
    {
      title: "", key: "actions", width: 96, fixed: "right" as const,
      render: (_: unknown, r: Contact) => (
        <Space size={0} style={{ display: "flex", justifyContent: "center" }}>
          <Button type="text" size="small" icon={<MailOutlined />}
            className="btn-hover-color"
            style={{ color: "#bbb" }}
            title="在收件箱中搜索"
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              window.location.hash = `#/inbox?search=${encodeURIComponent(r.email)}`;
            }}
          />
          <Button type="text" size="small" icon={<PartitionOutlined />}
            disabled={!inCrm(r)}
            className="btn-hover-color"
            style={{ color: inCrm(r) ? "#bbb" : "#d9d9d9" }}
            title={inCrm(r) ? "在CRM中查看" : "未进入CRM管线"}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (!inCrm(r)) return;
              window.location.hash = dataPort ? `#/customers?view=table&centerContact=${r.contactId}&centerCustomer=${r.customerId}` : `#/customers?view=table&detail=${r.id}`;
            }}
          />
          <Button type="text" size="small" icon={<DeleteOutlined />}
            disabled={!!dataPort && !online}
            loading={deletingIds.includes(r.id)}
            className="btn-hover-color"
            style={{ color: "#bbb" }}
            title="删除"
            aria-label="删除联系人"
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (deletingIds.length) return;
              if (dataPort && isPermissionDenied(r.canDelete)) {
                message.error({ key: DELETE_DENIED_MESSAGE_KEY, content: DELETE_DENIED_HINT });
                return;
              }
              void deleteContacts([r.id], selectedRowKeys.includes(r.id) ? selectedRowKeys : [...selectedRowKeys, r.id]);
            }}
          />
        </Space>
      ),
    },
  ];

  const colsPanel = (
    <div className="w-56">
      <div className="text-[11px] font-semibold text-gray-500 mb-2">显示字段</div>
      <Checkbox.Group
        value={visibleCols}
        onChange={(v) => updateCols(v as string[])}
        className="contact-columns-options grid grid-cols-2 gap-x-2 gap-y-1"
      >
        {COLUMN_DEFS.map(d => (
          <Checkbox key={d.key} value={d.key} disabled={d.key === 'assignee'} className="text-xs">{d.title}</Checkbox>
        ))}
      </Checkbox.Group>
      <div className="flex justify-between mt-3 pt-2 border-t border-gray-100">
        <Button size="small" type="text" onClick={() => updateCols(dataPort ? DEFAULT_COLS : LOCAL_DEFAULT_COLS)}>恢复默认</Button>
        <Button size="small" type="text" onClick={() => updateCols(COLUMN_DEFS.map(d => d.key))}>全选</Button>
      </div>
    </div>
  );

  const closeActions = () => { setActionsOpen(false); setActionsView("main"); };
  const actionItem = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
    <Button key={label} type="text" size="small" icon={icon} disabled={disabled} onClick={onClick}
      className="w-full text-left" style={{ display: "flex", alignItems: "center", justifyContent: "flex-start" }}>{label}</Button>
  );
  const actionsPanel = <div className={`${actionsView === "columns" ? "w-56" : "w-48"} flex flex-col gap-0.5`}>
    {actionsView !== "main" && actionItem("返回", <LeftOutlined />, () => setActionsView("main"))}
    {actionsView === "main" && <>
      {actionItem("新增", <PlusOutlined />, () => { closeActions(); form.resetFields(); setReturnInboxId(null); setAddOpen(true); }, !!dataPort && !online)}
      {actionItem("导入", <ImportOutlined />, () => { closeActions(); setImportOpen(true); }, !!dataPort && (!importPort || !online))}
      {actionItem("导出", <ExportOutlined />, () => setActionsView("export"), !!dataPort && !dataPort.export)}
      {actionItem("列设置", <SettingOutlined />, () => setActionsView("columns"))}
    </>}
    {actionsView === "export" && <>
      {actionItem("联系人 CSV", <ExportOutlined />, () => { closeActions(); void handleExport("contacts"); }, exporting)}
      {actionItem("跟进记录 CSV", <ExportOutlined />, () => { closeActions(); void handleExport("notes"); }, exporting)}
    </>}
    {actionsView === "columns" && colsPanel}
  </div>;

  // scroll.x 用数字：每列已有固定 width，"max-content" 会让 Table 挂载时同步测量内容宽度并强制回流
  const tableScrollX = COLUMN_DEFS.filter(d => visibleCols.includes(d.key))
    .reduce((s, d) => s + (d.width || 100), 0) + 96 /* 操作列 */ + 32 /* 多选列 */;

  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const updateFilter = (key: keyof ContactFilters, value?: string) => {
    setFilters(previous => {
      const next = { ...previous };
      if (value) next[key] = value; else delete next[key];
      return next;
    });
    setSelectedRowKeys([]);
  };
  const filterPanel = <div className="w-64 space-y-2">
    <div className="text-[11px] font-semibold text-gray-500">筛选联系人</div>
    <label className="block text-[11px] text-gray-500">联系状态
      <Select size="small" className="mt-1 w-full" allowClear placeholder="全部状态" value={filters.touchStatus}
        onChange={value => updateFilter('touchStatus', value)}
        options={Object.entries(TOUCH_STATUS_META).map(([value, meta]) => ({ value, label: meta.label }))} />
    </label>
    <label className="block text-[11px] text-gray-500">客户阶段
      <Select size="small" className="mt-1 w-full" allowClear placeholder="全部阶段" value={filters.crmStage}
        onChange={value => updateFilter('crmStage', value)}
        options={CRM_STAGES.map(stage => ({ value: stage.key, label: stage.label }))} />
    </label>
    <label className="block text-[11px] text-gray-500">客户类型
      <Select size="small" className="mt-1 w-full" allowClear placeholder="全部类型" value={filters.clientType}
        onChange={value => updateFilter('clientType', value)}
        options={[{ value: 'agent', label: '代理' }, { value: 'direct', label: '直客' }]} />
    </label>
    <label className="block text-[11px] text-gray-500">国家
      <Select size="small" className="mt-1 w-full" allowClear showSearch optionFilterProp="label" placeholder="全部国家" value={filters.country}
        onChange={value => updateFilter('country', value)}
        options={COUNTRIES.map(country => ({ value: country.code, label: `${country.code} ${country.label}` }))} />
    </label>
    <div className="flex justify-end pt-1"><Button size="small" type="text" disabled={!activeFilterCount} onClick={() => setFilters({})}>清除筛选</Button></div>
  </div>;
  const searchInput = <Input prefix={<SearchOutlined />} placeholder="搜索邮箱、姓名、公司..."
    value={search} onChange={e => setSearch(e.target.value)}
    size="small" style={{ width: 260, maxWidth: "100%" }} allowClear />;
  const headerActions = <Space size="small" wrap>
    {headerActionsTarget && searchInput}
    {dataPort && <Popover trigger="click" placement="bottomRight" open={filterOpen} onOpenChange={setFilterOpen} content={filterPanel}>
      <Button type="text" size="small" icon={<FilterOutlined />} aria-label="筛选联系人" title="筛选联系人">{activeFilterCount ? `筛选 ${activeFilterCount}` : '筛选'}</Button>
    </Popover>}
    {dataPort && <span className="customer-contact-count">共 {total} 人</span>}
    <Popover trigger="click" placement="bottomRight" open={actionsOpen}
      onOpenChange={open => { setActionsOpen(open); if (!open) setActionsView("main"); }} content={actionsPanel}>
      <Button type="text" size="small" icon={<MoreOutlined />} aria-label="更多操作" title="更多操作">更多</Button>
    </Popover>
  </Space>;

  return (
    <div className="prospector-table-page customer-contacts-page">
      {headerActionsTarget && createPortal(headerActions, headerActionsTarget)}
      {!headerActionsTarget && <div className="flex items-center justify-between">
        {searchInput}
        {headerActions}
      </div>}

      {/* 选中记录后的批量操作 */}
      {selectedRowKeys.length > 0 && <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5">
        <div className="flex items-center gap-2 text-xs text-gray-500">
          <span>已选择 <strong className="font-semibold text-gray-800">{selectedRowKeys.length}</strong> 项</span>
          <Button type="link" size="small" className="px-0" onClick={() => setSelectedRowKeys([])}>取消选择</Button>
        </div>
        <Space size="small" wrap>
          {selectedRowKeys.length < total && (
            <Button size="small" type="link" className="px-0" onClick={selectAllMatched}>全选 {total} 项</Button>
          )}
          {onAssign && <Button size="small" onClick={() => onAssign(selectedRowKeys.map(Number))}
            title={`将选中的 ${selectedRowKeys.length} 个联系人分配线索`}>分配线索</Button>}
          <Button size="small" danger icon={<DeleteOutlined />}
            title={`删除选中的 ${selectedRowKeys.length} 个联系人`}
            disabled={!!dataPort && (!online || !dataPort.deleteBatch)}
            loading={deletingIds.length > 1}
            onClick={batchDelete}>删除</Button>
        </Space>
      </div>}

      {/* 加载 / 错误 */}
      {(error || failedPage) && <div role="alert" className="text-xs text-red-500 p-2 bg-red-50">{failedPage?.error || '加载失败'}</div>}

      {/* 表格 — 高密度 */}
      <div ref={tableBoxRef} className="customer-contacts-table-box">
      <Table
        ref={tableRef}
        dataSource={contacts}
        columns={columns}
        rowKey="id"
        loading={isLoading}
        size="small"
        virtual
        scroll={{ x: tableScrollX, y: tableH }}
        className="prospector-page-table customer-contacts-table [&_.ant-table-thead>tr>th]:!text-[11px] [&_.ant-table-thead>tr>th]:!text-gray-400 [&_.ant-table-thead>tr>th]:!font-medium"
        pagination={false}
        rowSelection={{
          selectedRowKeys,
          onChange: setSelectedRowKeys,
          preserveSelectedRowKeys: true,
          fixed: true,
        }}
        tableLayout="fixed"
        onRow={(record) => ({
          onDoubleClick: () => setDetailContact(record),
          onClick: (e: React.MouseEvent) => {
            if (e.ctrlKey || e.metaKey) {
              setSelectedRowKeys(prev => prev.includes(record.id) ? prev.filter(k => k !== record.id) : [...prev, record.id]);
            } else if (e.shiftKey) {
              const last = selectedRowKeys.length ? selectedRowKeys[selectedRowKeys.length - 1] : record.id;
              const idxA = contacts.findIndex(c => c.id === last);
              const idxB = contacts.findIndex(c => c.id === record.id);
              const [lo, hi] = [Math.min(idxA, idxB), Math.max(idxA, idxB)];
              const range = contacts.slice(lo, hi + 1).map(c => c.id);
              setSelectedRowKeys(prev => [...new Set([...prev, ...range])]);
            }
          },
        })}
        rowClassName="cursor-pointer"
      />
      </div>

      {/* 新增联系人复用联系人详情的浮层和字段密度 */}
      <ContactDetailLayout open={addOpen} onClose={() => { setAddOpen(false); setReturnInboxId(null); }} destroyOnClose>
        <div className="contact-add-header">
          <div className="contact-add-heading">
            <span className="contact-add-title">新增联系人</span>
            <Button type="text" size="small" icon={<CloseOutlined />} aria-label="关闭新增联系人" onClick={() => { setAddOpen(false); setReturnInboxId(null); }} />
          </div>
        </div>
        <Form form={form} layout="vertical" size="small" className="contact-add-form"
          onFinish={async (v) => {
            const r = await upsertContact.mutateAsync(v) as { success: boolean; error?: string; conflict?: LeadIngressConflictTarget };
            if (r?.success) {
              setAddOpen(false);
              message.success("已保存");
              if (returnInboxId) window.location.hash = `#/inbox?detail=${returnInboxId}`;
              setReturnInboxId(null);
            } else if (r?.conflict) {
              setAddConflict(r.conflict);
            } else message.error(r?.error || "失败");
          }}
        >
          <div className="contact-add-scroll">
          {dataPort && <SectionTitle>公司资料</SectionTitle>}
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="companyName" label="公司名" rules={dataPort ? [{ required: true, whitespace: true, message: "请输入公司名称" }] : []}><Input size="small" placeholder="公司名称" /></Form.Item>
            <Form.Item name={dataPort ? "customerType" : "clientType"} label="客户类型"><Select size="small" allowClear options={[{value:dataPort ? "代理" : "agent",label:"代理"},{value:dataPort ? "直客" : "direct",label:"直客"}]} /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="country" label="国家">
              <Select size="small" showSearch optionFilterProp="label" allowClear placeholder="搜索选择国家"
                options={COUNTRIES.map(c => ({ value: c.code, label: `${c.code} ${c.label}` }))} />
            </Form.Item>
          </div>
          {dataPort && <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="businessType" label="业务类型"><Input size="small" /></Form.Item>
            <Form.Item name="website" label="网站"><Input size="small" /></Form.Item>
          </div>}
          {dataPort && <SectionTitle>联系人与线索来源</SectionTitle>}
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="firstName" label="名"><Input size="small" /></Form.Item>
            <Form.Item name="lastName" label="姓"><Input size="small" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="title" label="职位 / Title"><Input size="small" /></Form.Item>
            <Form.Item name="linkedinUrl" label="LinkedIn"><Input size="small" /></Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="language" label="语言">
                <Select size="small" allowClear placeholder="匹配发信模板"
                  options={[
                    { value: "ES", label: "ES 西班牙语" },
                    { value: "PT", label: "PT 葡萄牙语" },
                    { value: "EN", label: "EN 英语" },
                  ]} />
              </Form.Item>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0">
            <Form.Item name="phone" label="电话"><Input size="small" /></Form.Item>
            {dataPort && <Form.Item name="whatsapp" label="WhatsApp"><Input size="small" /></Form.Item>}
          </div>
          <Form.Item name="email" label="邮箱" rules={[{ required: !dataPort, type: "email" }]}><Input size="small" /></Form.Item>
          {dataPort && <>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0">
              <Form.Item name="sourceLevel1" label="一级来源"><Input size="small" /></Form.Item>
              <Form.Item name="sourceLevel2" label="二级来源"><Input size="small" /></Form.Item>
            </div>
            <Form.Item name="stage" label="发送阶段"><Select size="small" allowClear options={Object.entries(STAGE_META).map(([value,meta])=>({value,label:meta.label}))} /></Form.Item>
          </>}
          </div>
          <div className="contact-add-footer">
            <Button type="primary" htmlType="submit" size="small" block loading={upsertContact.isPending}>
              保存联系人
            </Button>
          </div>
        </Form>
      </ContactDetailLayout>

      {addConflict && <LeadIngressConflictDrawer
        target={addConflict}
        onClose={() => setAddConflict(null)}
        onResolved={async () => {
          setAddConflict(null);
          setAddOpen(false);
          form.resetFields();
          message.success('已处理并保存');
          await invalidateDomain(qc, 'contacts', 'companies');
          void qc.invalidateQueries({ queryKey: ['center-contact-groups'] });
          void qc.invalidateQueries({ queryKey: ['center-import-batches'] });
          if (returnInboxId) window.location.hash = `#/inbox?detail=${returnInboxId}`;
          setReturnInboxId(null);
        }}
      />}

      {/* 导入抽屉 */}
      <ImportDrawer open={importOpen} onClose={() => setImportOpen(false)} port={importPort} disabled={!!dataPort && !online} />

      {/* 详情抽屉 — 双击打开，分页标签 */}
      {renderDetail ? renderDetail(detailContact, () => setDetailContact(null)) : <ContactDetailDrawer
        contact={detailContact}
        open={!!detailContact}
        onClose={() => setDetailContact(null)}
        onUpdated={(c) => setDetailContact(c)}
      />}
    </div>
  );
}
