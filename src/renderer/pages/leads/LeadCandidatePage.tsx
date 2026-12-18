import { Fragment, useEffect, useState } from 'react';
import { Button, Input, Select, Skeleton, message } from 'antd';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { ONLINE_CHANNELS, type LeadCandidate, type LeadCandidatePage, type LeadCandidateSegment, type LeadCandidateStatus, type Result } from '../../../shared/online-crm';
import { invalidateDomain } from '../../lib/cacheDeps';
import { LeadContactTable } from './LeadContactTable';
import './leads-query.css';
import './LeadsFluent.css';

const STATUS_LABELS: Record<LeadCandidateStatus, string> = { new: '待确认', converted: '已转客户', ignored: '已忽略' };
const SEGMENT_LABELS: Record<LeadCandidateSegment, string> = { 'overseas-agent': '海外代理', buyer: '买家', supplier: '供应商', company: '企业' };
const PAGE_SIZE = 100;

export function LeadCandidatePage() {
  const qc = useQueryClient();
  const [items, setItems] = useState<LeadCandidate[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<LeadCandidateStatus | ''>('new');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  async function load(nextPage = page) {
    setLoading(true); setError('');
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_LIST, { status: status || undefined, search: search.trim(), limit: PAGE_SIZE, offset: (nextPage - 1) * PAGE_SIZE }) as Result<LeadCandidatePage>;
      if (!result.ok) { setError(result.error.message); return; }
      setItems(result.data.items); setTotal(result.data.total); setPage(nextPage); setExpanded(null);
    } catch (failure) {
      setError(`候选读取失败：${failure instanceof Error ? failure.message : '请稍后重试'}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(1); }, []);

  async function convert(candidate: LeadCandidate) {
    setBusy(candidate.id);
    try {
      const emailMap = new Map<string, string>();
      for (const value of candidate.emails) {
        const email = value.trim();
        const key = email.toLowerCase();
        if (email && !emailMap.has(key)) emailMap.set(key, email);
      }
      const emails = [...emailMap.values()];
      const phones = [...new Set(candidate.phones.map(value => value.trim()).filter(Boolean))];
      const contacts = emails.length
        ? emails.map((email, index) => ({ email, ...(index === 0 && phones[0] ? { phone: phones[0] } : {}) }))
        : phones.map(phone => ({ email: '', phone }));
      if (!contacts.length) { message.error('候选没有可用于转客户的联系方式'); return; }
      const source = typeof candidate.tradeSummary?.source === 'string' && candidate.tradeSummary.source.trim()
        ? candidate.tradeSummary.source
        : 'tradesparq';
      const created = await window.api.invoke(ONLINE_CHANNELS.CREATE_CUSTOMER, {
        companyName: candidate.companyName,
        country: candidate.country,
        source,
        sourceDetail: '候选库',
        contacts,
        idempotencyKey: `lead-candidate:${candidate.id}`,
      }) as Result<unknown>;
      if (!created.ok) { message.error(created.error.message); return; }
      // 转客户后立即让客户页和发信选人器重新读取，避免沿用转客户前的旧名单。
      void invalidateDomain(qc, 'contacts', 'crm');
      const marked = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_STATUS, candidate.id, 'converted') as Result<unknown>;
      if (!marked.ok) { message.warning('客户已创建，但候选状态未更新'); }
      else message.success('已转客户');
      await load();
    } catch (failure) {
      message.error(`转客户请求异常：${failure instanceof Error ? failure.message : '未知错误'}。请刷新候选和客户列表后确认`);
    } finally {
      setBusy('');
    }
  }

  async function ignore(candidate: LeadCandidate) {
    setBusy(candidate.id);
    try {
      const result = await window.api.invoke(ONLINE_CHANNELS.CANDIDATE_STATUS, candidate.id, 'ignored') as Result<unknown>;
      if (!result.ok) message.error(result.error.message); else await load();
    } catch (failure) {
      message.error(`忽略候选失败：${failure instanceof Error ? failure.message : '请稍后重试'}`);
    } finally {
      setBusy('');
    }
  }

  return (
<section className="lead-query leads-fluent">
      <header className="lead-query-bar">
        <Select aria-label="候选状态" value={status} onChange={setStatus} options={[{ value: '', label: '全部状态' }, { value: 'new', label: '待确认' }, { value: 'converted', label: '已转客户' }, { value: 'ignored', label: '已忽略' }]} style={{ width: 140 }} />
        <Input aria-label="搜索候选" allowClear value={search} placeholder="搜索公司名" onChange={event => setSearch(event.target.value)} onPressEnter={() => void load()} />
        <Button type="primary" onClick={() => void load(1)}>筛选</Button>
        <span className="lead-query-meta">共 {total} 家</span>
      </header>
      <div className="lead-query-body" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
        <main className="lead-query-results">
          <div className="lead-query-panel-head lead-query-results-head">
            <span className="lead-query-kpi"><b>{total}</b> 家候选</span>
            <span className="lead-query-kpi"><b>{items.filter(item => item.status === 'new').length}</b> 本页待确认</span>
          </div>
          {error ? <div className="lead-query-alert">{error}</div> : null}
          <div className="lead-query-table">
            {loading ? <Skeleton active title={false} paragraph={{ rows: 8 }} /> : (
              <table>
                <thead><tr><th>公司</th><th style={{ width: 90 }}>国家</th><th style={{ width: 70 }}>类型</th><th style={{ width: 76 }}>联系人</th><th style={{ width: 90 }}>票数</th><th style={{ width: 96 }}>领取时间</th><th style={{ width: 90 }}>状态</th><th style={{ width: 150 }}>操作</th><th style={{ width: 26 }} /></tr></thead>
                <tbody>
                  {items.length === 0 ? <tr><td colSpan={9} className="lead-query-empty">候选库为空</td></tr> : null}
                  {items.map(item => {
                    const isOpen = expanded === item.id;
                    const contactCount = item.emails.length || item.phones.length;
                    return (
                      <Fragment key={item.id}>
                        <tr className="lead-query-row" onClick={() => setExpanded(isOpen ? null : item.id)}>
                          <td><div className="lead-query-company"><span className="lead-query-avatar">{Array.from(item.companyName)[0] ?? '?'}</span><div><div className="lead-query-name">{item.companyName}</div><div className="lead-query-sub">{typeof item.tradeSummary?.origCountry === 'string' && typeof item.tradeSummary?.destCountry === 'string' ? `${item.tradeSummary.origCountry} → ${item.tradeSummary.destCountry}` : item.comId.slice(0, 8)}</div></div></div></td>
                          <td>{item.country || '—'}</td>
                          <td>{SEGMENT_LABELS[item.segment ?? (item.role === 'buyer' ? 'buyer' : 'supplier')]}</td>
                          <td>{contactCount ? `${contactCount} 个` : <span className="lead-query-muted">暂无</span>}</td>
                          <td>{typeof item.tradeSummary?.shipments === 'number' ? item.tradeSummary.shipments : '—'}</td>
                          <td>{item.createdAt ? item.createdAt.slice(0, 10) : '—'}</td>
                          <td>{STATUS_LABELS[item.status]}</td>
                          <td onClick={event => event.stopPropagation()}>
                            {item.status === 'new' ? (
                              <div style={{ display: 'flex', gap: 6 }}>
                                <Button size="small" type="primary" loading={busy === item.id} onClick={() => void convert(item)}>转客户</Button>
                                <Button size="small" loading={busy === item.id} onClick={() => void ignore(item)}>忽略</Button>
                              </div>
                            ) : null}
                          </td>
                          <td>{isOpen ? <UpOutlined /> : <DownOutlined />}</td>
                        </tr>
                        {isOpen ? (
                          <tr className="lead-query-expand"><td colSpan={8}>
                            <div className="lead-query-expand-inner">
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
            <span>{page} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span>
            <Button size="small" disabled={page >= Math.max(1, Math.ceil(total / PAGE_SIZE)) || loading} onClick={() => void load(page + 1)}>下一页</Button>
          </div>
        </main>
      </div>
    </section>
  );
}
