import { Fragment, useEffect, useState } from 'react';
import { Button, Input, Select, Skeleton, message } from 'antd';
import {
  ONLINE_CHANNELS,
  type LeadCandidateInput,
  type LeadSourcePoolPage,
  type LeadSourcePoolRow,
  type LeadSourcePoolStats,
  type LeadSourcePoolStatus,
  type Result,
} from '../../../shared/online-crm';
import './leads-query.css';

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

const EMPTY_STATS: LeadSourcePoolStats = { total: 0, withEmail: 0, duplicates: 0, inCrm: 0, inCandidates: 0 };
const PAGE_SIZE = 50;

function segmentLabel(row: LeadSourcePoolRow): string {
  if (row.segment === 'overseas-agent') return '海外代理';
  if (row.segment === 'company') return '企业';
  return row.role === 'buyer' ? '买家' : '供应商';
}

export function LeadPoolPage() {
  const [items, setItems] = useState<LeadSourcePoolRow[]>([]);
  const [stats, setStats] = useState<LeadSourcePoolStats>(EMPTY_STATS);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [segment, setSegment] = useState('');
  const [status, setStatus] = useState<LeadSourcePoolStatus>('all');
  const [hasEmail, setHasEmail] = useState(false);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function load(nextPage = page) {
    setLoading(true); setError('');
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.LEAD_POOL_LIST, {
        search: search.trim(), country: country.trim(), segment, status, hasEmail,
        limit: PAGE_SIZE, offset: (nextPage - 1) * PAGE_SIZE,
      }) as Result<LeadSourcePoolPage>;
      if (!result.ok) { setError(result.error.message); return; }
      setItems(result.data.items); setTotal(result.data.total); setStats(result.data.stats);
      setPage(nextPage); setSelected([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(1); }, []);

  function candidateInput(row: LeadSourcePoolRow): LeadCandidateInput {
    return {
      comId: row.comId, companyName: row.companyName, country: row.country,
      role: row.role, segment: row.segment === 'overseas-agent' ? 'overseas-agent' : row.segment === 'company' ? 'company' : row.role,
      emails: row.emails, phones: row.phones, address: row.address,
      tradeSummary: {
        shipments: row.shipments ?? null, lastImport: row.lastTradeDate ?? null,
        source: 'tradesparq', origCountry: null, destCountry: row.country ?? null,
      },
    };
  }

  async function addRows(rows: LeadSourcePoolRow[]) {
    if (!rows.length) return;
    setBusy(rows.length === 1 ? rows[0]!.comId : 'bulk');
    let saved = 0;
    try {
      for (const row of rows) {
        const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_ADD, candidateInput(row)) as Result<unknown>;
        if (result.ok) saved += 1;
      }
      if (saved) message.success(`已加入候选库 ${saved} 家`);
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
    <section className="lead-query">
      <header className="lead-query-bar">
        <Input aria-label="公海搜索" allowClear value={search} placeholder="搜索公司名、邮箱或电话" onChange={event => setSearch(event.target.value)} onPressEnter={() => void load(1)} />
        <Input aria-label="公海国家" allowClear value={country} placeholder="国家代码" style={{ width: 92 }} onChange={event => setCountry(event.target.value)} onPressEnter={() => void load(1)} />
        <Select value={segment} onChange={value => setSegment(value)} options={SEGMENT_OPTIONS} style={{ width: 116 }} />
        <Select value={status} onChange={value => setStatus(value)} options={STATUS_OPTIONS} style={{ width: 128 }} />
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
                <thead><tr><th style={{ width: 28 }} /><th>公司</th><th style={{ width: 70 }}>国家</th><th style={{ width: 76 }}>类型</th><th>邮箱</th><th style={{ width: 60 }} className="num">票数</th><th style={{ width: 86 }}>最近出现</th><th style={{ width: 150 }}>标记</th><th style={{ width: 92 }}>操作</th></tr></thead>
                <tbody>
                  {items.length === 0 ? <tr><td colSpan={9} className="lead-query-empty">公海还没有线索</td></tr> : null}
                  {items.map(item => {
                    const isSelected = selected.includes(item.comId);
                    return (
                      <Fragment key={item.comId}>
                        <tr className={`lead-query-row${isSelected ? ' is-selected' : ''}`}>
                          <td><input type="checkbox" checked={isSelected} onChange={() => toggleSelected(item.comId)} /></td>
                          <td><div className="lead-query-company"><span className="lead-query-avatar">{Array.from(item.companyName)[0] ?? '?'}</span><div><div className="lead-query-name">{item.companyName}</div><div className="lead-query-sub">{item.comId.slice(0, 8)}</div></div></div></td>
                          <td>{item.country || '—'}</td>
                          <td>{segmentLabel(item)}</td>
                          <td>{item.emails.length ? <span className="lead-query-email">{item.emails[0]}{item.emails.length > 1 ? ` +${item.emails.length - 1}` : ''}</span> : <span className="lead-query-muted">暂无</span>}</td>
                          <td className="num">{item.shipments ?? '—'}</td>
                          <td>{item.lastSeenAt.slice(0, 10)}</td>
                          <td><div className="lead-query-flags">
                            {item.inCrm ? <span className="lead-query-flag crm">客户库同名</span> : null}
                            {item.inCandidates ? <span className="lead-query-flag candidate">候选库</span> : null}
                            {item.duplicateCount > 0 ? <span className="lead-query-flag dup">重复 {item.duplicateCount}</span> : null}
                          </div></td>
                          <td><Button size="small" loading={busy === item.comId} onClick={() => void addRows([item])}>加入候选</Button></td>
                        </tr>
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
