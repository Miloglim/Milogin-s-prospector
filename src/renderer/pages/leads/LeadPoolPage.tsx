import { Fragment, useEffect, useState } from 'react';
import { Button, Input, Select, Skeleton, message } from 'antd';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
import {
  ONLINE_CHANNELS,
  type LeadCandidateInput,
  type LeadSourcePoolPage,
  type LeadSourcePoolRow,
  type LeadSourcePoolStats,
  type LeadSourcePoolStatus,
  type Result,
} from '../../../shared/online-crm';
import { LeadContactTable } from './LeadContactTable';
import './leads-query.css';
import './LeadsFluent.css';

const STATUS_OPTIONS: Array<{ value: LeadSourcePoolStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'duplicates', label: '重复公司' },
  { value: 'in-crm', label: '客户库同名' },
  { value: 'in-candidates', label: '已在候选库' },
  { value: 'unique', label: '未重复' },
];

const SEGMENT_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'overseas-agent', label: '海外代理' },
  { value: 'buyer', label: '买家' },
  { value: 'supplier', label: '供应商' },
  { value: 'company', label: '企业' },
];

const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'tradesparq', label: '外贸公社' },
  { value: 'fiata', label: '企业名录' },
  { value: 'freightnet', label: '货代目录' },
];

const LANE_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'sea', label: '东南亚' },
  { value: 'mir', label: '中印红' },
  { value: 'eu', label: '欧地' },
  { value: 'bsi', label: '黑以' },
  { value: 'na', label: '美加' },
  { value: 'latam', label: '拉美' },
  { value: 'af', label: '非洲' },
];

const LANE_LABELS: Record<string, string> = Object.fromEntries(
  LANE_OPTIONS.filter(option => option.value).map(option => [option.value, option.label]),
);

function priorityFlag(row: LeadSourcePoolRow) {
  if (row.priority === 1) return <span className="lead-query-flag priority" style={{ color: '#1d4ed8', background: '#dbeafe' }}>主攻</span>;
  if (row.priority === 2) return <span className="lead-query-flag priority" style={{ color: '#475569', background: '#e8eef7' }}>次攻</span>;
  if (row.priority === 3) return <span className="lead-query-flag priority" style={{ color: '#6b7280', background: '#f3f4f6' }}>观察</span>;
  if (row.priority === 4) return <span className="lead-query-flag priority" style={{ color: '#9ca3af', background: '#f9fafb' }}>不投</span>;
  return null;
}

function sourceLabel(row: LeadSourcePoolRow): string {
  if (row.source === 'fiata') return '企业名录';
  if (row.source === 'freightnet') return '货代目录';
  if (row.source === 'directory') return '导入名录';
  if (row.source === 'external' || row.source === 'custom-csv') return '外部采集';
  return '外贸公社';
}

const EMPTY_STATS: LeadSourcePoolStats = { total: 0, withEmail: 0, duplicates: 0, inCrm: 0, inCandidates: 0 };
const PAGE_SIZE = 50;

function segmentLabel(row: LeadSourcePoolRow): string {
  if (row.segment === 'overseas-agent') return '海外代理';
  if (row.segment === 'company') return '企业';
  return row.role === 'buyer' ? '买家' : '供应商';
}

function heatTitle(row: LeadSourcePoolRow): string | undefined {
  const parts: string[] = [];
  if (row.replyCount && row.replyCount > 0) parts.push(`回复 ${row.replyCount}`);
  if (row.bounceCount && row.bounceCount > 0) parts.push(`退信 ${row.bounceCount}`);
  if (row.inDeal) parts.push('在谈');
  return parts.length ? parts.join(' · ') : undefined;
}

function heatCell(row: LeadSourcePoolRow) {
  if (row.heat === undefined) return '—';
  if (row.heat > 0) return <span style={{ color: '#047857' }}>{row.heat}</span>;
  if (row.heat < 0) return <span style={{ color: '#b45309' }}>{row.heat}</span>;
  return <span className="lead-query-muted">0</span>;
}

export function LeadPoolPage() {
  const [items, setItems] = useState<LeadSourcePoolRow[]>([]);
  const [stats, setStats] = useState<LeadSourcePoolStats>(EMPTY_STATS);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [segment, setSegment] = useState('');
  const [source, setSource] = useState('');
  const [lane, setLane] = useState('');
  const [review, setReview] = useState('');
  const [status, setStatus] = useState<LeadSourcePoolStatus>('all');
  const [hasEmail, setHasEmail] = useState(false);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function load(nextPage = page, nextLane = lane, nextReview = review) {
    setLoading(true); setError('');
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.LEAD_POOL_LIST, {
        search: search.trim(), country: country.trim(), segment, source, lane: nextLane, review: nextReview, status, hasEmail,
        limit: PAGE_SIZE, offset: (nextPage - 1) * PAGE_SIZE,
      }) as Result<LeadSourcePoolPage>;
      if (!result.ok) { setError(result.error.message); return; }
      setItems(result.data.items); setTotal(result.data.total); setStats(result.data.stats);
      setPage(nextPage); setSelected([]); setExpanded(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(1); }, []);

  function changeLane(value: string) {
    setLane(value); setPage(1); setSelected([]); setExpanded(null);
    void load(1, value);
  }

  function changeReview(checked: boolean) {
    const value = checked ? 'country-mismatch' : '';
    setReview(value); setPage(1); setSelected([]); setExpanded(null);
    void load(1, lane, value);
  }

  function candidateInput(row: LeadSourcePoolRow): LeadCandidateInput {
    return {
      comId: row.comId, companyName: row.companyName, country: row.country,
      role: row.role, segment: row.segment === 'overseas-agent' ? 'overseas-agent' : row.segment === 'company' ? 'company' : row.role,
      emails: row.emails, phones: row.phones, address: row.address,
      tradeSummary: {
        shipments: row.shipments ?? null, lastImport: row.lastTradeDate ?? null,
        source: row.source ?? 'tradesparq', origCountry: null, destCountry: row.country ?? null,
      },
    };
  }

  async function addRows(rows: LeadSourcePoolRow[]) {
    if (!rows.length) return;
    setBusy(rows.length === 1 ? rows[0]!.comId : 'bulk');
    let saved = 0;
    let conflicts = 0;
    let failed = 0;
    let firstError = '';
    try {
      for (const row of rows) {
        const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_ADD, candidateInput(row)) as Result<{ mine?: boolean }>;
        if (!result.ok) {
          failed += 1;
          if (!firstError) firstError = result.error.message;
          continue;
        }
        if (result.data?.mine === false) conflicts += 1;
        else saved += 1;
      }
      if (failed) message.warning(`已加入 ${saved} 家，${conflicts} 家已被他人领取，${failed} 家失败${firstError ? `：${firstError}` : ''}`);
      else if (conflicts) message.warning(`已加入 ${saved} 家，${conflicts} 家已被他人领取`);
      else if (saved) message.success(`已加入候选库 ${saved} 家`);
      else message.warning('加入候选库失败');
      await load(page);
    } finally {
      setBusy('');
    }
  }

  function toggleSelected(comId: string) {
    setSelected(current => current.includes(comId) ? current.filter(id => id !== comId) : [...current, comId]);
  }

  const selectedRows = items.filter(item => selected.includes(item.comId));
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
<section className="lead-query leads-fluent">
      <header className="lead-query-bar">
        <Input aria-label="公海搜索" allowClear value={search} placeholder="搜索公司名、邮箱或电话" onChange={event => setSearch(event.target.value)} onPressEnter={() => void load(1)} />
        <Input aria-label="公海国家" allowClear value={country} placeholder="国家代码" style={{ width: 92 }} onChange={event => setCountry(event.target.value)} onPressEnter={() => void load(1)} />
        <Select value={segment} onChange={value => setSegment(value)} options={SEGMENT_OPTIONS} style={{ width: 116 }} />
        <Select value={source} onChange={value => setSource(value)} options={SOURCE_OPTIONS} style={{ width: 116 }} />
        <Select aria-label="公海航线" value={lane} onChange={changeLane} options={LANE_OPTIONS} style={{ width: 104 }} />
        <Select value={status} onChange={value => setStatus(value)} options={STATUS_OPTIONS} style={{ width: 128 }} />
        <label className="lead-pool-email-toggle"><input type="checkbox" aria-label="公海待确认" checked={review === 'country-mismatch'} onChange={event => changeReview(event.target.checked)} />待确认</label>
        <label className="lead-pool-email-toggle"><input type="checkbox" checked={hasEmail} onChange={event => setHasEmail(event.target.checked)} />只看有邮箱</label>
        <Button type="primary" onClick={() => void load(1)}>筛选</Button>
        <span className="lead-query-meta">共 {total} 家</span>
      </header>

      <div className="lead-query-body" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
        <main className="lead-query-results">
          <div className="lead-query-panel-head lead-query-results-head">
            <span className="lead-query-kpi"><b>{stats.total}</b> 公海</span>
            <span className="lead-query-kpi"><b>{stats.withEmail}</b> 有邮箱</span>
            <span className="lead-query-kpi"><b>{stats.duplicates}</b> 重复</span>
            <span className="lead-query-kpi"><b>{stats.inCrm}</b> 客户库同名</span>
            <span className="lead-query-kpi"><b>{stats.inCandidates}</b> 候选库</span>
            <span className="lead-query-page">第 {page} / {pages} 页</span>
          </div>
          {error ? <div className="lead-query-alert">{error}</div> : null}
          <div className="lead-query-table">
            {loading ? <Skeleton active title={false} paragraph={{ rows: 8 }} /> : (
              <table>
                <thead><tr><th style={{ width: 28 }} /><th>公司</th><th style={{ width: 70 }}>国家</th><th style={{ width: 76 }}>类型</th><th style={{ width: 76 }}>联系人</th><th style={{ width: 60 }} className="num">票数</th><th style={{ width: 56 }} className="num">热度</th><th style={{ width: 86 }}>最近出现</th><th style={{ width: 150 }}>标记</th><th style={{ width: 92 }}>操作</th><th style={{ width: 26 }} /></tr></thead>
                <tbody>
                  {items.length === 0 ? <tr><td colSpan={11} className="lead-query-empty">公海还没有线索</td></tr> : null}
                  {items.map(item => {
                    const isSelected = selected.includes(item.comId);
                    const isOpen = expanded === item.comId;
                    const contactCount = item.emails.length || item.phones.length;
                    return (
                      <Fragment key={item.comId}>
                        <tr className={`lead-query-row${isSelected ? ' is-selected' : ''}`} onClick={() => setExpanded(isOpen ? null : item.comId)}>
                          <td onClick={event => event.stopPropagation()}><input type="checkbox" checked={isSelected} onChange={() => toggleSelected(item.comId)} /></td>
                          <td><div className="lead-query-company"><span className="lead-query-avatar">{Array.from(item.companyName)[0] ?? '?'}</span><div><div className="lead-query-name">{item.companyName}</div><div className="lead-query-sub">{sourceLabel(item)}{item.website ? ` · ${item.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}` : ''}</div></div></div></td>
                          <td>{item.country || '—'}</td>
                          <td>{segmentLabel(item)}</td>
                          <td>{contactCount ? `${contactCount} 个` : <span className="lead-query-muted">暂无</span>}</td>
                          <td className="num">{item.shipments ?? '—'}</td>
                          <td className="num" title={heatTitle(item)}>{heatCell(item)}</td>
                          <td>{item.lastSeenAt.slice(0, 10)}</td>
                          <td><div className="lead-query-flags">
                            {priorityFlag(item)}
                            {item.lane && LANE_LABELS[item.lane] ? <span className="lead-query-flag lane" style={{ color: '#1d4ed8', background: '#dbeafe' }}>{LANE_LABELS[item.lane]}</span> : null}
                            {item.inCrm ? <span className="lead-query-flag crm">客户库同名</span> : null}
                            {item.inCandidates ? <span className="lead-query-flag candidate">候选库</span> : null}
                            {item.duplicateCount > 0 ? <span className="lead-query-flag dup">重复 {item.duplicateCount}</span> : null}
                            {item.reviewFlag === 'country-mismatch' ? <span className="lead-query-flag review" style={{ color: '#b45309', background: '#fef3c7' }}>待确认</span> : null}
                          </div></td>
                          <td onClick={event => event.stopPropagation()}><Button size="small" loading={busy === item.comId} onClick={() => void addRows([item])}>加入候选</Button></td>
                          <td>{isOpen ? <UpOutlined /> : <DownOutlined />}</td>
                        </tr>
                        {isOpen ? (
                          <tr className="lead-query-expand"><td colSpan={11}>
                            <div className="lead-query-expand-inner">
                              {(item.persons?.length ?? 0) > 0 ? (
                                <div className="lead-query-person-line">负责人：{(item.persons ?? []).map(person => person.title ? `${person.name}（${person.title}）` : person.name).join('、')}</div>
                              ) : null}
                              <LeadContactTable emails={item.emails} phones={item.phones} address={item.address} />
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
          <div className="lead-pool-pager">
            <Button size="small" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>上一页</Button>
            <span>{page} / {pages}</span>
            <Button size="small" disabled={page >= pages || loading} onClick={() => void load(page + 1)}>下一页</Button>
          </div>
        </main>
      </div>

      {selected.length ? (
        <div className="lead-query-bulk">
          <span className="n">已选 {selected.length} 家</span>
          <span className="spacer" />
          <Button size="small" onClick={() => setSelected([])}>取消</Button>
          <Button size="small" type="primary" loading={busy === 'bulk'} onClick={() => void addRows(selectedRows)}>加入候选库</Button>
        </div>
      ) : null}
    </section>
  );
}
