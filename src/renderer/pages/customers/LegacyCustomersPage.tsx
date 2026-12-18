import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Select, Tag, message } from 'antd';
import { LeftOutlined } from '@ant-design/icons';
import { ContactList } from '../contacts/ContactList';
import { useQueryClient } from '@tanstack/react-query';
import { useIdentity } from '../../IdentityContext';
import { invalidateDomain } from '../../lib/cacheDeps';
import { isPermissionDenied } from '../../lib/permissionGate';
import { CONTACT_ASSIGNMENT_LIMITS, type CenterContact, type CenterContactGroup, type CenterContactGroupDimension, type CenterContactQuery, type CenterContactRef } from '../../../shared/online-crm';
import { createCenterContactPort, createCenterImportPort, centerInvoke } from './centerContactPort';
import { CenterContactDetail } from './CenterContactDetail';
import * as ContactDetailViews from './CenterContactDetail';
import { CenterContactViews } from './CenterContactViews';
import { ContactAssignments, AssignmentModal } from './ContactAssignments';
import { ContactGroups, type ContactGroupSelection } from './ContactGroups';
import './customers.css';
import './CustomersFluent.css';

type LegacyView = 'groups' | 'table' | 'company' | 'assignments';
const CUSTOMER_TABLE_DEFER_MS = 180;
const CUSTOMER_TABLE_SKELETON_ROWS = 8;
const CONTACT_GROUPS_COLLAPSED_KEY = 'prospector-contact-groups-collapsed';

function readContactGroupsCollapsed(): boolean {
  try {
    return localStorage.getItem(CONTACT_GROUPS_COLLAPSED_KEY) === '1';
  } catch {
    // Isolated renderer contexts may not expose storage.
    return false;
  }
}

function MonitorDetailSlot({ reference, onClose, highlight }: { reference: CenterContactRef; onClose: () => void; highlight?: boolean }) {
  const MonitorDetail = ContactDetailViews.ContactMonitorDetail;
  return MonitorDetail ? <MonitorDetail reference={reference} onClose={onClose} highlight={highlight} /> : null;
}

function ContactTableSkeleton() {
  return <div className="prospector-page-table customer-table-deferred" aria-busy="true" aria-label="联系人列表加载中">
    <div className="customer-table-skeleton-head" aria-hidden="true">
      <span className="customer-table-skeleton-check" />
      <span />
      <span />
      <span />
      <span />
      <span />
      <span />
    </div>
    <div className="customer-table-skeleton-body" aria-hidden="true">
      {Array.from({ length: CUSTOMER_TABLE_SKELETON_ROWS }, (_, index) => <div className="customer-table-skeleton-row" key={index}>
        <span className="customer-table-skeleton-check" />
        <span className="customer-table-skeleton-long" />
        <span />
        <span className="customer-table-skeleton-medium" />
        <span />
        <span className="customer-table-skeleton-short" />
        <span />
      </div>)}
    </div>
  </div>;
}

function readView(): LegacyView {
  const value = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('view');
  if (value === 'groups') return 'groups';
  if (value === 'table') return 'table';
  if (value === 'company') return 'company';
  if (value === 'assignments') return 'assignments';
  return 'groups';
}
function readContactGroup():ContactGroupSelection|null {
  const params=new URLSearchParams(window.location.hash.split('?')[1]??'');
  const dimension=params.get('groupDimension'),key=params.get('groupKey'),label=params.get('groupLabel');
  return dimension&&['batch','country','company','clientType'].includes(dimension)&&key&&label?{dimension:dimension as CenterContactGroupDimension,key,label}:null;
}
function readMonitorReference(): CenterContactRef | null {
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  const contactId = Number(params.get('monitorContact'));
  const customerId = params.get('centerCustomer');
  return Number.isSafeInteger(contactId) && contactId > 0 && customerId ? { contactId, customerId } : null;
}
function readNotificationHighlight(): string | null {
  const value = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('highlight');
  return value && value.length <= 128 ? value : null;
}

/** Original customer shell/presentation, explicitly backed by center contacts. */
export function LegacyCustomersPage() {
  const { identity, baseUrl, status } = useIdentity();
  const qc = useQueryClient();
  const [view, setView] = useState<LegacyView>(readView);
  const [contactGroup,setContactGroup]=useState<ContactGroupSelection|null>(readContactGroup);
  const [contactGroupsCollapsed,setContactGroupsCollapsed]=useState(readContactGroupsCollapsed);
  // 客户页壳体和骨架先独立绘制，联系人大表格在高亮动画和首屏布局稳定后再挂载。
  const [tableReady, setTableReady] = useState(false);
  const operations = identity?.identityAdmin || identity?.crmRoles.some(role => ['operations', 'admin'].includes(role)) || false;
  const [scope, setScope] = useState<NonNullable<CenterContactQuery['scope']>>('all');
  const [assigning, setAssigning] = useState<CenterContact[]>([]);
  const [deepReference, setDeepReference] = useState<CenterContactRef | null>(null);
  const [notificationHighlight, setNotificationHighlight] = useState<string | null>(readNotificationHighlight);
  const [monitorReference, setMonitorReference] = useState<CenterContactRef | null>(readMonitorReference);
  const [headerActionsTarget, setHeaderActionsTarget] = useState<HTMLDivElement | null>(null);
  const identityKey = JSON.stringify([baseUrl,identity?.userId,identity?.crmRoles?.slice().sort(),identity?.crmCapabilities?.slice().sort(),identity?.identityAdmin,identity?.mustChangePassword]);
  const activeScope: NonNullable<CenterContactQuery['scope']> = view === 'table' || view === 'groups' ? 'all' : scope;
  const key = `${identityKey}:${activeScope}:${contactGroup?.dimension??''}:${contactGroup?.key??''}`;
  const currentIdentity = useRef(identityKey); currentIdentity.current = identityKey;
  const currentSession = useRef(''); currentSession.current = `${baseUrl}:${identity?.userId}`;
  const port = useMemo(() => createCenterContactPort({ key, scope: activeScope, group:contactGroup?{groupDimension:contactGroup.dimension,groupKey:contactGroup.key}:undefined, isCurrent: () => currentIdentity.current === identityKey }), [key, activeScope, contactGroup?.dimension, contactGroup?.key]);
  const importPort = useMemo(() => { const session = `${baseUrl}:${identity?.userId}`; return createCenterImportPort(centerInvoke, operations, () => {
    void invalidateDomain(qc, 'contacts', 'companies');
    void qc.refetchQueries({ queryKey: ['center-companies'], type: 'inactive' });
    void qc.refetchQueries({ queryKey: ['center-company-detail'], type: 'inactive' });
  }, () => currentSession.current === session); }, [key, operations, qc]);
  useEffect(() => {
    if (view !== 'table' && view !== 'groups') { setTableReady(false); return; }
    const timer = window.setTimeout(() => setTableReady(true), CUSTOMER_TABLE_DEFER_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [view]);
  useEffect(() => {
    const onHashChange = () => {
      // Old child pages consume/clear deep links; that must not reset the selected tab.
      if (new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('view')) setView(readView());
      setContactGroup(readContactGroup());
      const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
      const contactId = Number(params.get('centerContact'));
      const customerId = params.get('centerCustomer');
      const monitor = readMonitorReference();
      setMonitorReference(monitor);
      setNotificationHighlight(readNotificationHighlight());
      if (monitor) setDeepReference(null);
      else if (Number.isSafeInteger(contactId) && contactId > 0 && customerId) setDeepReference({ contactId, customerId });
      else setDeepReference(null);
    };
    window.addEventListener('hashchange', onHashChange);
    onHashChange();
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const priorSession = useRef(`${baseUrl}:${identity?.userId}`);
  useEffect(() => { const session = `${baseUrl}:${identity?.userId}`; if (priorSession.current !== session) { priorSession.current = session; setAssigning([]); setDeepReference(null); setMonitorReference(null); setScope('all'); } }, [identity?.userId, baseUrl]);
  const sourceFilter = !operations ? <Select size="small" style={{ width: 120 }} aria-label="线索来源" value={scope} onChange={setScope} options={[{ value: 'all', label: '全部' }, { value: 'personal', label: '自有线索' }, { value: 'assigned', label: '分配线索' }]} /> : null;
  const assign = async (ids: number[]) => {
    if (status === 'offline') { message.error('分配需要连接服务器'); return; }
    let rows = ids.map(id => port.records.get(id));
    if (rows.some(row => !row)) {
      const all = await port.readAll();
      if (!all.success) { message.error(all.error ?? '联系人读取失败'); return; }
      rows = ids.map(id => port.records.get(id));
    }
    const contacts = rows.filter((row): row is CenterContact => !!row);
    if (contacts.length !== ids.length) { message.error('联系人选择已变化，请刷新后重选'); return; }
    if (contacts.some(row => isPermissionDenied(row.canAssign))) { message.error('所选联系人包含不可分配项，请刷新后重选'); return; }
    setAssigning(contacts);
  };
  const assignGroups = async (dimension:CenterContactGroupDimension, groups:CenterContactGroup[]) => {
    if (status === 'offline') { message.error('分配需要连接服务器'); return false; }
    if (groups.reduce((total,group)=>total+group.count,0)>CONTACT_ASSIGNMENT_LIMITS.batch) { message.error(`每次最多分配 ${CONTACT_ASSIGNMENT_LIMITS.batch} 人`); return false; }
    const session = `${baseUrl}:${identity?.userId}`;
    try {
      const results = await Promise.all(groups.map(group => createCenterContactPort({
        key:`${key}:assignment:${dimension}:${group.key}`, scope:'all',
        group:{groupDimension:dimension,groupKey:group.key},
        isCurrent:()=>currentIdentity.current===identityKey&&currentSession.current===session,
      }).readAll()));
      const failed = results.find(result=>!result.success);
      if (failed) { message.error(failed.error ?? '联系人读取失败'); return false; }
      const contacts = new Map<number,CenterContact>();
      results.forEach(result=>result.data?.forEach(contact=>contacts.set(contact.contactId,contact)));
      const rows = [...contacts.values()];
      if (!rows.length) { message.error('所选分组没有可分配联系人'); return false; }
      if (rows.length>CONTACT_ASSIGNMENT_LIMITS.batch) { message.error(`每次最多分配 ${CONTACT_ASSIGNMENT_LIMITS.batch} 人`); return false; }
      if (rows.some(row=>isPermissionDenied(row.canAssign))) { message.error('所选联系人包含不可分配项，请刷新后重选'); return false; }
      setAssigning(rows);
      return true;
    } catch (error) {
      message.error(error instanceof Error ? error.message : '联系人读取失败');
      return false;
    }
  };
  const selectGroup=(selection:ContactGroupSelection|null)=>{setContactGroup(selection);if(view!=='groups')setView('table')};
  const openGroups=()=>{setContactGroup(null);setView('groups')};
  const setGroupsCollapsed=(collapsed:boolean)=>{setContactGroupsCollapsed(collapsed);try{localStorage.setItem(CONTACT_GROUPS_COLLAPSED_KEY,collapsed?'1':'0');}catch{/* Storage can be unavailable in isolated renderer contexts. */}};
  const changeView=(next:LegacyView)=>{if(next==='table'){openGroups();return;}setContactGroup(null);setView(next)};
  const activeTab: LegacyView = view === 'table' ? 'groups' : view;
  const tabs: { value: LegacyView; label: string }[] = [
    { value: 'groups', label: '联系人' },
    { value: 'company', label: '公司' },
    { value: 'assignments', label: operations ? '分配管理' : '分配线索' },
  ];
  return <div className="prospector-table-page customer-legacy-page customer-fluent">
    <header className="customer-page-head">
      <div className="customer-page-tabs" role="tablist" aria-label="客户视图">
        {tabs.map(tab => <button key={tab.value} type="button" role="tab" aria-selected={tab.value === activeTab}
          className={`customer-page-tab${tab.value === activeTab ? ' is-active' : ''}`} onClick={() => changeView(tab.value)}>{tab.label}</button>)}
      </div>
      <div className="customer-page-tools">
        {(view === 'table' || view === 'groups') && <div ref={setHeaderActionsTarget} className="customer-page-actions" />}
      </div>
    </header>
    {view==='table'&&contactGroup&&<div className="contact-group-context"><Button size="small" type="link" icon={<LeftOutlined/>} onClick={openGroups}>联系人分组</Button><Tag>{contactGroup.label}</Tag></div>}
    {view === 'table' && (tableReady ? <ContactList key={key} dataPort={port} importPort={importPort} online={status !== 'offline'} headerActionsTarget={headerActionsTarget} onAssign={operations ? assign : undefined} renderDetail={(contact, close) => <CenterContactDetail reference={contact?.contactId && contact.customerId ? { contactId: contact.contactId, customerId: contact.customerId } : null} onClose={close} />} /> : <ContactTableSkeleton />)}
    {view === 'groups' && <div className="contact-group-workspace">
      <div className={`contact-group-split${contactGroupsCollapsed?' is-groups-collapsed':''}`}>
        <div className="contact-group-members">
          {tableReady ? <ContactList dataPort={port} importPort={importPort} online={status !== 'offline'} headerActionsTarget={headerActionsTarget} onAssign={operations ? assign : undefined} renderDetail={(contact, close) => <CenterContactDetail reference={contact?.contactId && contact.customerId ? { contactId: contact.contactId, customerId: contact.customerId } : null} onClose={close} />} /> : <ContactTableSkeleton />}
        </div>
        <ContactGroups scope="all" canAssign={operations} selectedGroup={contactGroup} collapsed={contactGroupsCollapsed} onCollapsedChange={setGroupsCollapsed} onSelect={selectGroup} onAssign={selection=>assignGroups(selection.dimension,selection.groups)} />
      </div>
    </div>}
    {view === 'company' && <div className="customer-legacy-scroll">{sourceFilter}<CenterContactViews key={key} port={port} /></div>}
    {view === 'assignments' && <div className="customer-legacy-scroll"><ContactAssignments key={`${baseUrl}:${identity?.userId}`} operations={operations} /></div>}
    {assigning.length > 0 && <AssignmentModal key={assigning.map(row => row.contactId).join(',')} contacts={assigning} close={() => setAssigning([])} />}
    <CenterContactDetail key={notificationHighlight ?? 'contact-detail'} reference={deepReference} highlight={!!notificationHighlight} onClose={() => { setDeepReference(null); setNotificationHighlight(null); }} />
    {monitorReference && <MonitorDetailSlot reference={monitorReference} highlight={!!notificationHighlight} onClose={() => setMonitorReference(null)} />}
  </div>;
}
