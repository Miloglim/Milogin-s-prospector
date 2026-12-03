import { useEffect, useState } from 'react';
import { Button, Input, Select, Skeleton, message } from 'antd';
import { ONLINE_CHANNELS, type LeadCandidate, type LeadCandidatePage, type LeadCandidateSegment, type LeadCandidateStatus, type Result } from '../../../shared/online-crm';
import './leads-query.css';

const STATUS_LABELS: Record<LeadCandidateStatus, string> = { new: '待确认', converted: '已转客户', ignored: '已忽略' };
const SEGMENT_LABELS: Record<LeadCandidateSegment, string> = { 'overseas-agent': '海外代理', buyer: '买家', supplier: '供应商', company: '企业' };

export function LeadCandidatePage() {
  const [items, setItems] = useState<LeadCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<LeadCandidateStatus | ''>('new');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function load() {
    setLoading(true); setError('');
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_LIST, { status: status || undefined, search: search.trim(), limit: 100, offset: 0 }) as Result<LeadCandidatePage>;
      if (!result.ok) { setError(result.error.message); return; }
      setItems(result.data.items); setTotal(result.data.total);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function convert(candidate: LeadCandidate) {
    setBusy(candidate.id);
    try {
      const created = await window.api.invoke(ONLINE_CHANNELS.CREATE_CUSTOMER, {
        companyName: candidate.companyName,
        country: candidate.country,
        source: 'tradesparq',
        sourceDetail: '候选库',
        contacts: candidate.emails.map(email => ({ email })),
        idempotencyKey: crypto.randomUUID(),
      }) as Result<unknown>;
      if (!created.ok) { message.error(created.error.message); return; }
      const marked = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_STATUS, candidate.id, 'converted') as Result<unknown>;
      if (!marked.ok) { message.warning('客户已创建，但候选状态未更新'); }
      else message.success('已转客户');
      await load();
    } finally {
      setBusy('');
    }
  }

  async function ignore(candidate: LeadCandidate) {
    setBusy(candidate.id);
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_STATUS, candidate.id, 'ignored') as Result<unknown>;
      if (!result.ok) message.error(result.error.message); else await load();
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="lead-query">
      <header className="lead-query-bar">
        <Select aria-label="候选状态" value={status} onChange={setStatus} options={[{ value: '', label: '全部状态' }, { value: 'new', label: '待确认' }, { value: 'converted', label: '已转客户' }, { value: 'ignored', label: '已忽略' }]} style={{ width: 140 }} />
        <Input aria-label="搜索候选" allowClear value={search} placeholder="搜索公司名" onChange={event => setSearch(event.target.value)} onPressEnter={() => void load()} />
        <Button type="primary" onClick={() => void load()}>筛选</Button>
        <span className="lead-query-meta">共 {total} 家</span>
      </header>
      <div className="lead-query-body" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
        <main className="lead-query-results">
          <div className="lead-query-panel-head lead-query-results-head">
            <span className="lead-query-kpi"><b>{total}</b> 家候选</span>
            <span className="lead-query-kpi"><b>{items.filter(item => item.status === 'new').length}</b> 待确认</span>
          </div>
          {error ? <div className="lead-query-alert">{error}</div> : null}
          <div className="lead-query-table">
            {loading ? <Skeleton active title={false} paragraph={{ rows: 8 }} /> : (
              <table>
                <thead><tr><th>公司</th><th style={{ width: 90 }}>国家</th><th style={{ width: 70 }}>类型</th><th>邮箱</th><th style={{ width: 90 }}>票数</th><th style={{ width: 90 }}>状态</th><th style={{ width: 150 }}>操作</th></tr></thead>
                <tbody>
                  {items.length === 0 ? <tr><td colSpan={7} className="lead-query-empty">候选库为空</td></tr> : null}
                  {items.map(item => (
                    <tr key={item.id} className="lead-query-row">
                      <td><div className="lead-query-company"><span className="lead-query-avatar">{Array.from(item.companyName)[0] ?? '?'}</span><div><div className="lead-query-name">{item.companyName}</div><div className="lead-query-sub">{typeof item.tradeSummary?.origCountry === 'string' && typeof item.tradeSummary?.destCountry === 'string' ? `${item.tradeSummary.origCountry} → ${item.tradeSummary.destCountry}` : item.comId.slice(0, 8)}</div></div></div></td>
                      <td>{item.country || '—'}</td>
                      <td>{SEGMENT_LABELS[item.segment ?? (item.role === 'buyer' ? 'buyer' : 'supplier')]}</td>
                      <td>{item.emails.length ? <span className="lead-query-email">{item.emails[0]}{item.emails.length > 1 ? ` +${item.emails.length - 1}` : ''}</span> : <span className="lead-query-muted">暂无</span>}</td>
                      <td>{typeof item.tradeSummary?.shipments === 'number' ? item.tradeSummary.shipments : '—'}</td>
                      <td>{STATUS_LABELS[item.status]}</td>
                      <td>
                        {item.status === 'new' ? (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <Button size="small" type="primary" loading={busy === item.id} onClick={() => void convert(item)}>转客户</Button>
                            <Button size="small" loading={busy === item.id} onClick={() => void ignore(item)}>忽略</Button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </main>
      </div>
    </section>
  );
}
