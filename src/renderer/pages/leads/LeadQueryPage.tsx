import { Fragment, useEffect, useMemo, useState } from 'react';
import { Button, Input, Select, Skeleton, message } from 'antd';
import { DownOutlined, SearchOutlined, UpOutlined } from '@ant-design/icons';
import {
  LEAD_SOURCE_CHANNELS,
  LEAD_SOURCE_LIMITS,
  type TradesparqAnswer,
  type TradesparqCompanyHit,
  type TradesparqCompanyInfo,
  type TradesparqCompanyStatus,
  type TradesparqDictionaries,
  type TradesparqTradeRecord,
} from '../../../shared/lead-source';
import type {
  LeadCandidateInput,
  LeadCandidateSegment,
  Result,
} from '../../../shared/online-crm';
import { ONLINE_CHANNELS } from '../../../shared/online-crm';
import { LeadContactTable } from './LeadContactTable';
import './leads-query.css';
import './LeadsFluent.css';

type BuyerAnswer = Extract<TradesparqAnswer, { kind: 'buyerStats' }>;
type RecordsAnswer = Extract<TradesparqAnswer, { kind: 'companyRecords' }>;
type InfoAnswer = Extract<TradesparqAnswer, { kind: 'companyInfo' }>;

interface Detail {
  info?: TradesparqCompanyInfo;
  status?: TradesparqCompanyStatus;
  records?: TradesparqTradeRecord[];
  loading?: boolean;
  error?: string;
}

type Direction = 'agents' | 'logisticsBuyers' | 'buyers' | 'company';
type Logistics = 'all' | 'only-log' | 'only-nvl' | 'exclude';

interface DirectionPreset {
  label: string;
  role: 'buyer' | 'supplier';
  logistics: Logistics;
  segment: LeadCandidateSegment;
  origin?: string;
  requireDest?: boolean;
}

const DIRECTIONS: Record<Direction, DirectionPreset> = {
  agents: { label: '找海外代理（中国出口）', role: 'buyer', logistics: 'only-log', segment: 'overseas-agent', origin: 'CN', requireDest: true },
  logisticsBuyers: { label: '找物流采购商', role: 'buyer', logistics: 'only-log', segment: 'overseas-agent', requireDest: true },
  buyers: { label: '找海外买家', role: 'buyer', logistics: 'exclude', segment: 'buyer' },
  company: { label: '企业直查', role: 'buyer', logistics: 'exclude', segment: 'company' },
};

const DIRECTION_ORDER: Direction[] = ['agents', 'logisticsBuyers', 'buyers', 'company'];

const LOGISTICS_OPTIONS: Array<{ value: Logistics; label: string }> = [
  { value: 'exclude', label: '排除物流/NVL' },
  { value: 'all', label: '不限' },
  { value: 'only-log', label: '仅物流公司' },
  { value: 'only-nvl', label: '仅 NVL' },
];

const DEFAULT_DATA_SOURCE = 'USIB';
const DEFAULT_START = '20260101';
const DEFAULT_END = '20260331';
const DATE = /^\d{8}$/;

function companyInitial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?';
}

function number(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString() : '—';
}

function dateText(value: string): string {
  const text = value.slice(0, 10);
  return text || '—';
}

function canSearch(product: string, hsCode: string, start: string, end: string): string | null {
  if (!product.trim() && !hsCode.trim()) return '请填写产品词或 HS 编码';
  if (!DATE.test(start) || !DATE.test(end) || start > end) return '日期格式应为 yyyymmdd，且开始不晚于结束';
  return null;
}

export function LeadQueryPage() {
  const [direction, setDirection] = useState<Direction>('agents');
  const [product, setProduct] = useState('');
  const [hsCode, setHsCode] = useState('');
  const [destCountry, setDestCountry] = useState('US');
  const [origCountry, setOrigCountry] = useState('CN');
  const [dataSource, setDataSource] = useState(DEFAULT_DATA_SOURCE);
  const [start, setStart] = useState(DEFAULT_START);
  const [end, setEnd] = useState(DEFAULT_END);
  const [logistics, setLogistics] = useState<Logistics>('only-log');
  const [comIdInput, setComIdInput] = useState('');
  const [dict, setDict] = useState<TradesparqDictionaries | null>(null);
  const [dictError, setDictError] = useState('');
  const [answer, setAnswer] = useState<BuyerAnswer | null>(null);
  const [direct, setDirect] = useState<{ hit: TradesparqCompanyHit; detail?: Detail } | null>(null);
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  useEffect(() => {
    let alive = true;
    void (async () => {
      const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, { kind: 'dictionaries' }) as Result<TradesparqAnswer>;
      if (!alive) return;
      if (result.ok && result.data.kind === 'dictionaries') {
        const dictionaries = result.data.dictionaries;
        setDict(dictionaries);
        setDictError('');
        const imports = dictionaries.dataSources.filter(item => item.ie === 'I');
        const usable = imports.length ? imports : dictionaries.dataSources;
        const preferred = usable.some(item => item.key === 'USIB') ? 'USIB' : (usable[0]?.key ?? '');
        setDataSource(current => usable.some(item => item.key === current) ? current : preferred);
        setDestCountry(current => current && dictionaries.countries.some(item => item.key === current) ? current : (dictionaries.countries.some(item => item.key === 'US') ? 'US' : ''));
      } else {
        setDictError(result.ok ? '字典数据格式异常' : result.error.message);
      }
    })();
    return () => { alive = false; };
  }, []);

  const countryOptions = useMemo(() => {
    return (dict?.countries ?? []).map(item => ({ value: item.key, label: `${item.label} (${item.key})` }));
  }, [dict]);

  const importSources = useMemo(() => {
    const imports = (dict?.dataSources ?? []).filter(item => item.ie === 'I');
    return imports.length ? imports : (dict?.dataSources ?? []);
  }, [dict]);

  const dataSourceOptions = useMemo(() => {
    return importSources.map(item => ({ value: item.key, label: `${item.label} (${item.key})` }));
  }, [importSources]);

  const rows = useMemo<TradesparqCompanyHit[]>(() => {
    if (direction === 'company') return direct ? [direct.hit] : [];
    return answer?.items ?? [];
  }, [answer, direct, direction]);

  async function searchBuyers(nextPage = 1) {
    const problem = canSearch(product, hsCode, start, end);
    if (problem) { message.warning(problem); return; }
    if (DIRECTIONS[direction].requireDest && !destCountry) { message.warning('请选择目的国'); return; }
    setLoading(true); setError(''); setSelected([]); setExpanded(null);
    try {
      const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, {
        kind: 'buyerStats', product: product.trim() || undefined, hsCode: hsCode.trim() || undefined,
        destCountry: destCountry || undefined, origCountry: (DIRECTIONS[direction].origin ?? origCountry) || undefined,
        role: DIRECTIONS[direction].role, logistics,
        date: { start, end }, dataSource, page: nextPage, pageSize,
      }) as Result<TradesparqAnswer>;
      if (!result.ok) { setError(result.error.message); setAnswer(null); return; }
      if (result.data.kind !== 'buyerStats') return;
      setAnswer(result.data); setPage(nextPage); setDetails({});
      void hydrateContacts(result.data.items.map(item => item.comId));
    } catch (errorValue) {
      setError(errorValue instanceof Error ? errorValue.message : '查询失败');
    } finally {
      setLoading(false);
    }
  }

  async function searchCompany() {
    const comId = comIdInput.trim();
    if (!/^[a-f0-9]{32}$/i.test(comId)) { message.warning('请输入 32 位公司 ID'); return; }
    setLoading(true); setError(''); setSelected([]); setExpanded(comId);
    try {
      const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, { kind: 'companyInfo', comId }) as Result<TradesparqAnswer>;
      if (!result.ok) { setError(result.error.message); setDirect(null); return; }
      if (result.data.kind !== 'companyInfo') return;
      const info = result.data.company;
      setDirect({ hit: { comId: info.comId, name: info.name, count: 0 }, detail: { info } });
      setDetails({ [info.comId]: { info } });
      void loadRecords(info.comId);
    } catch (errorValue) {
      setError(errorValue instanceof Error ? errorValue.message : '查询失败');
    } finally {
      setLoading(false);
    }
  }

  async function hydrateContacts(comIds: string[]) {
    if (!comIds.length) return;
    const uniqueIds = [...new Set(comIds)];
    setDetails(current => {
      const next = { ...current };
      for (const comId of uniqueIds) next[comId] = { ...(next[comId] ?? {}), loading: true, error: undefined };
      return next;
    });
    const loaded = new Map<string, TradesparqCompanyInfo>();
    const statuses = new Map<string, TradesparqCompanyStatus>();
    const failed = new Set<string>();
    let loadError = '';
    for (let index = 0; index < uniqueIds.length; index += LEAD_SOURCE_LIMITS.companyBatchMax) {
      const chunk = uniqueIds.slice(index, index + LEAD_SOURCE_LIMITS.companyBatchMax);
      const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, { kind: 'companyBatch', comIds: chunk }) as Result<TradesparqAnswer>;
      if (!result.ok || result.data.kind !== 'companyBatch') {
        for (const comId of chunk) failed.add(comId);
        loadError = result.ok ? '联系方式数据格式异常' : result.error.message;
        continue;
      }
      for (const company of result.data.companies) loaded.set(company.comId, company);
      for (const status of result.data.statuses ?? []) statuses.set(status.comId, status);
      for (const comId of result.data.failed ?? []) failed.add(comId);
    }
    setDetails(current => {
      const next = { ...current };
      for (const comId of uniqueIds) next[comId] = {
        ...(next[comId] ?? {}),
        loading: false,
        info: loaded.get(comId) ?? next[comId]?.info,
        status: statuses.get(comId) ?? next[comId]?.status,
        error: failed.has(comId) ? loadError || '联系方式读取失败' : undefined,
      };
      return next;
    });
  }

  async function loadRecords(comId: string) {
    setDetails(current => ({ ...current, [comId]: { ...(current[comId] ?? {}), loading: true } }));
    const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, {
      kind: 'companyRecords', comId, role: DIRECTIONS[direction].role, date: { start, end }, page: 1, pageSize: 10,
    }) as Result<TradesparqAnswer>;
    setDetails(current => ({
      ...current,
      [comId]: {
        ...(current[comId] ?? {}),
        loading: false,
        records: result.ok && result.data.kind === 'companyRecords' ? (result.data as RecordsAnswer).items : [],
        error: result.ok ? undefined : result.error.message,
      },
    }));
  }

  function toggleExpand(comId: string) {
    if (expanded === comId) { setExpanded(null); return; }
    setExpanded(comId);
    const detail = details[comId];
    if (!detail?.info) {
      void (async () => {
        const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, { kind: 'companyInfo', comId }) as Result<TradesparqAnswer>;
        if (result.ok && result.data.kind === 'companyInfo') {
          setDetails(current => ({ ...current, [comId]: { ...(current[comId] ?? {}), info: (result.data as InfoAnswer).company } }));
        }
      })();
    }
    if (!detail?.records) void loadRecords(comId);
  }

  function toggleSelected(comId: string) {
    setSelected(current => current.includes(comId) ? current.filter(id => id !== comId) : [...current, comId]);
  }

  function changeDirection(value: Direction) {
    const preset = DIRECTIONS[value];
    setDirection(value);
    setLogistics(preset.logistics);
    if (preset.origin) setOrigCountry(preset.origin);
    setAnswer(null); setDirect(null); setSelected([]); setExpanded(null); setError('');
  }

  async function addSelected() {
    if (!selected.length) return;
    let saved = 0;
    let conflicts = 0;
    let failed = 0;
    for (const comId of selected) {
      const hit = rows.find(row => row.comId === comId);
      if (!hit) continue;
      let detail = details[comId];
      if (!detail?.info) {
        const result = await window.api.invoke(LEAD_SOURCE_CHANNELS.TRADESPARQ_SEARCH, { kind: 'companyInfo', comId }) as Result<TradesparqAnswer>;
        if (!result.ok || result.data.kind !== 'companyInfo') { failed += 1; continue; }
        detail = { ...(detail ?? {}), info: (result.data as InfoAnswer).company };
        setDetails(current => ({ ...current, [comId]: detail! }));
      }
      const input: LeadCandidateInput = {
        comId, companyName: hit.name, country: detail?.info?.country || (direction !== 'company' ? destCountry : undefined),
        role: 'buyer', segment: DIRECTIONS[direction].segment,
        emails: detail?.info?.emails ?? [], phones: detail?.info?.phones ?? [], address: detail?.info?.address,
        tradeSummary: {
          shipments: hit.count, lastImport: detail?.records?.[0]?.date ?? null, source: 'tradesparq',
          origCountry: (DIRECTIONS[direction].origin ?? origCountry) || null, destCountry: destCountry || null,
        },
      };
      const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_ADD, input) as Result<{ mine?: boolean }>;
      if (!result.ok) failed += 1;
      else if (result.data?.mine === false) conflicts += 1;
      else saved += 1;
    }
    if (failed || conflicts) message.warning(`已加入 ${saved} 家，${conflicts} 家已被他人领取，${failed} 家资料读取失败`);
    else if (saved) message.success(`已加入候选库 ${saved} 家`);
    else message.warning('加入候选库失败');
    setSelected([]);
  }

  return (
<section className="lead-query leads-fluent">
      <header className="lead-query-bar">
        <Select
          className="lead-query-direction"
          aria-label="搜索方向"
          value={direction}
          onChange={value => changeDirection(value as Direction)}
          options={DIRECTION_ORDER.map(value => ({ value, label: DIRECTIONS[value].label }))}
        />
        {direction !== 'company' ? (
          <Input aria-label="产品词" allowClear value={product} placeholder="产品词，如 LED lighting" onChange={event => setProduct(event.target.value)} onPressEnter={() => void searchBuyers(1)} />
        ) : (
          <Input aria-label="公司ID" allowClear value={comIdInput} placeholder="32 位公司 ID（com_id）" onChange={event => setComIdInput(event.target.value)} onPressEnter={() => void searchCompany()} />
        )}
        <Button type="primary" icon={<SearchOutlined />} loading={loading} onClick={() => direction !== 'company' ? void searchBuyers(1) : void searchCompany()}>搜索</Button>
        <span className="lead-query-meta">{dataSource} · {start}–{end}</span>
      </header>

      <div className="lead-query-body">
        <aside className="lead-query-filters">
          <div className="lead-query-panel-head">筛选<span className="lead-query-count-badge">{direction !== 'company' ? [product, hsCode, destCountry, DIRECTIONS[direction].origin ?? origCountry].filter(Boolean).length : 2}</span><span className="lead-query-clear" onClick={() => { setProduct(''); setHsCode(''); setOrigCountry(DIRECTIONS[direction].origin ?? ''); setDestCountry('US'); }}>清空</span></div>
          {direction !== 'company' ? (
            <>
              <label className="lead-query-field"><span>产品词</span><Input size="small" value={product} onChange={event => setProduct(event.target.value)} /></label>
              <label className="lead-query-field"><span>HS 编码</span><Input size="small" value={hsCode} onChange={event => setHsCode(event.target.value)} /></label>
              <label className="lead-query-field"><span>数据源（哪国海关提单）</span><Select size="small" value={dataSource || undefined} onChange={setDataSource} options={dataSourceOptions} showSearch placeholder="选择数据源" optionFilterProp="label" /></label>
              {dictError ? <div className="lead-query-dict-error">{dictError}</div> : null}
              <label className="lead-query-field"><span>目的国（对方市场）</span><Select size="small" value={destCountry || undefined} onChange={setDestCountry} options={countryOptions} showSearch allowClear={!DIRECTIONS[direction].requireDest} placeholder={DIRECTIONS[direction].requireDest ? '选择目的国' : '全部'} optionFilterProp="label" /></label>
              {DIRECTIONS[direction].origin ? (
                <label className="lead-query-field"><span>原产国</span><div className="lead-query-fixed">中国（CN）</div></label>
              ) : (
                <label className="lead-query-field"><span>原产国（货从哪来）</span><Select size="small" value={origCountry || undefined} onChange={setOrigCountry} options={countryOptions} showSearch allowClear placeholder="全部" optionFilterProp="label" /></label>
              )}
            </>
          ) : null}
          <div className="lead-query-grid2">
            <label className="lead-query-field"><span>开始日期</span><Input size="small" value={start} onChange={event => setStart(event.target.value)} /></label>
            <label className="lead-query-field"><span>结束日期</span><Input size="small" value={end} onChange={event => setEnd(event.target.value)} /></label>
          </div>
          {direction !== 'company' ? (
            <label className="lead-query-field"><span>物流类型</span><Select size="small" value={logistics} onChange={value => setLogistics(value as Logistics)} options={LOGISTICS_OPTIONS} /></label>
          ) : null}
        </aside>

        <main className="lead-query-results">
          <div className="lead-query-panel-head lead-query-results-head">
            <span className="lead-query-kpi"><b>{answer ? number(answer.hits) : direct ? '1' : '—'}</b> 票</span>
            <span className="lead-query-kpi"><b>{rows.length}</b> 家公司</span>
            <span className="lead-query-kpi"><b>{selected.length}</b> 已选</span>
            {direction !== 'company' ? <span className="lead-query-page">第 {page} 页<Button size="small" type="text" disabled={page <= 1} onClick={() => void searchBuyers(page - 1)}>上一页</Button><Button size="small" type="text" disabled={rows.length < pageSize} onClick={() => void searchBuyers(page + 1)}>下一页</Button></span> : null}
          </div>
          {error ? <div className="lead-query-alert">{error}</div> : null}
          <div className="lead-query-table">
            {loading ? <Skeleton active title={false} paragraph={{ rows: 8 }} /> : (
              <table>
                <thead><tr><th style={{ width: 28 }} /><th>公司</th><th style={{ width: 70 }}>国家</th><th style={{ width: 70 }}>类型</th><th style={{ width: 128 }}>标记</th><th style={{ width: 60 }} className="num">票数</th><th style={{ width: 76 }}>联系人</th><th style={{ width: 26 }} /></tr></thead>
                <tbody>
                  {rows.length === 0 ? <tr><td colSpan={8} className="lead-query-empty">没有找到公司</td></tr> : null}
                  {rows.map(row => {
                    const detail = details[row.comId];
                    const isOpen = expanded === row.comId;
                    const isSelected = selected.includes(row.comId);
                    const emails = detail?.info?.emails ?? [];
                    return (
                      <Fragment key={row.comId}>
                        <tr className={`lead-query-row${isSelected ? ' is-selected' : ''}`} onClick={() => toggleExpand(row.comId)}>
                          <td onClick={event => event.stopPropagation()}><input type="checkbox" checked={isSelected} onChange={() => toggleSelected(row.comId)} /></td>
                          <td><div className="lead-query-company"><span className="lead-query-avatar">{companyInitial(row.name)}</span><div><div className="lead-query-name">{row.name}</div><div className="lead-query-sub">{detail?.info?.country || (direction !== 'company' ? destCountry : '') || '—'}</div></div></div></td>
                          <td>{detail?.info?.country || (direction !== 'company' ? destCountry : '—') || '—'}</td>
                          <td>{DIRECTIONS[direction].segment === 'overseas-agent' ? '海外代理' : direction === 'company' ? '企业' : '买家'}</td>
                          <td>
                            <div className="lead-query-flags">
                              {detail?.status?.inCrm ? <span className="lead-query-flag crm">客户库同名</span> : null}
                              {detail?.status?.inCandidates ? <span className="lead-query-flag candidate">候选库</span> : null}
                              {detail?.status && detail.status.duplicateCount > 0 ? <span className="lead-query-flag dup">重复 {detail.status.duplicateCount}</span> : null}
                            </div>
                          </td>
                          <td className="num">{row.count || '—'}</td>
                          <td>{emails.length || detail?.info?.phones?.length ? <span>{emails.length || detail?.info?.phones?.length} 个</span> : detail?.error ? <span className="lead-query-muted" title={detail.error}>读取失败</span> : <span className="lead-query-muted">{!detail?.info && detail?.loading ? '加载中…' : '暂无'}</span>}</td>
                          <td>{isOpen ? <UpOutlined /> : <DownOutlined />}</td>
                        </tr>
                        {isOpen ? (
                          <tr className="lead-query-expand"><td colSpan={8}>
                            <div className="lead-query-expand-inner">
                              <div className="lead-query-tabs"><span className="on">联系人</span><span>贸易记录 {detail?.records?.length ?? ''}</span></div>
                              <LeadContactTable emails={emails} phones={detail?.info?.phones ?? []} address={detail?.info?.address} loading={detail?.loading} />
                              {detail?.records?.length ? (
                                <div className="lead-query-records">
                                  {detail.records.slice(0, 5).map(record => (
                                    <div key={record.id} className="lead-query-record">
                                      <span>{dateText(record.date)}</span>
                                      <span>{record.supplier || '—'}</span>
                                      <span>{record.origCountry} → {record.destCountry}</span>
                                      <span>{record.weight ? `${number(record.weight)} kg` : '—'}</span>
                                      <span>{record.carrier || '—'}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </td></tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </main>
      </div>

      {selected.length ? (
        <div className="lead-query-bulk">
          <span className="n">已选 {selected.length} 家</span>
          <span className="hint">加入候选库后可继续补联系方式</span>
          <span className="spacer" />
          <Button size="small" onClick={() => setSelected([])}>取消</Button>
          <Button size="small" type="primary" onClick={() => void addSelected()}>加入候选库</Button>
        </div>
      ) : null}
    </section>
  );
}
