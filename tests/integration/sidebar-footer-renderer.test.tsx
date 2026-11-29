// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App as AntApp } from 'antd';
import { Sidebar } from '../../src/renderer/components/layout/Sidebar';
const state = vi.hoisted(() => ({ pathname: '/messages', offline:false, collapsed: false, unread: 1, items: [] as Array<Record<string, unknown>>, navigate: vi.fn(), logout: vi.fn(), reconnect: vi.fn(), search: vi.fn(), refresh: vi.fn(), readMessage: vi.fn(), openMessage: vi.fn(), loading: false, identityAdmin: false, roles: ['sales'] as Array<'admin' | 'operations' | 'sales' | 'auditor'> }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => state.navigate, useRouterState: ({ select }: { select: (value: unknown) => unknown }) => select({ location: { pathname: state.pathname, search: {} } }) }));
vi.mock('../../src/renderer/AppContext', () => ({ useAppContext: () => ({ sidebarCollapsed: state.collapsed }) }));
vi.mock('../../src/renderer/IdentityContext', () => ({ useOptionalIdentity: () => ({ status:state.offline?'offline':'authenticated',localAvailable: true, identity: { displayName: '很长很长的账号名称需要省略而不会挤掉图标', email: 'test@example.invalid', identityAdmin: state.identityAdmin, crmRoles: state.roles }, logout: state.logout, reconnect: state.reconnect }) }));
vi.mock('../../src/renderer/NotificationContext', () => ({ useOptionalNotifications: () => ({ unread: state.unread, items: state.items, error: '', loading: state.loading, refresh: state.refresh, read: state.readMessage, readAll: vi.fn(), open: state.openMessage }) }));
vi.mock('../../src/renderer/hooks/useAgentTranscript', () => ({ drop: vi.fn(), useRunningConvIds: () => [] }));
vi.mock('../../src/renderer/components/DiamondLogo', () => ({ DiamondLogo: () => <span /> }));
vi.mock('../../src/renderer/components/GlobalSearch', () => ({ GlobalSearch: ({ trigger }: { trigger: (click: () => void, active: boolean) => React.ReactNode }) => trigger(state.search, false) }));
describe('sidebar account, search and messages footer', () => {
  let root: Root; let host: HTMLDivElement;
  const mount = async () => act(async () => { root.render(<AntApp><Sidebar /></AntApp>); });
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    state.pathname = '/messages'; state.offline=false;state.collapsed = false; state.unread = 1; state.items = []; state.loading = false; state.identityAdmin = false; state.roles = ['sales']; state.navigate.mockClear(); state.search.mockClear(); state.logout.mockClear(); state.refresh.mockClear(); state.readMessage.mockClear(); state.openMessage.mockReset(); state.openMessage.mockResolvedValue('customer-b'); state.reconnect.mockReset(); state.reconnect.mockResolvedValue(true);
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { constructor(_callback: () => void) {} observe(_element: HTMLElement) {} disconnect() {} });
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke: vi.fn(async () => ({ success: true, data: [] })), on: () => () => {} } });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it.each([
    { roles: ['sales'], identityAdmin: false, label: '用户' },
    { roles: ['sales', 'operations'], identityAdmin: false, label: '管理员' },
    { roles: ['operations', 'admin'], identityAdmin: false, label: '超级管理员' },
    { roles: ['sales'], identityAdmin: true, label: '超级管理员' },
    { roles: [], identityAdmin: false, label: '未授权' },
  ] as const)('greets $label without the account display name', async ({ roles, identityAdmin, label }) => {
    state.roles = [...roles]; state.identityAdmin = identityAdmin; await mount();
    const button = host.querySelector('.sidebar-account')!;
    expect(button.textContent).toBe(`你好，${label}`);
    expect(button.getAttribute('title')).toBe(`你好，${label}`);
    expect(button.textContent).not.toContain('很长');
  });
  it('places account then search then messages in one footer and confines unread to messages', async () => {
    await mount(); const footer = host.querySelector('.sidebar-footer')!;
    expect(Array.from(footer.querySelectorAll('button[aria-label]')).map(button => button.getAttribute('aria-label'))).toEqual(['账号菜单', '全局搜索', '消息中心']);
    expect(footer.querySelector('.sidebar-account [aria-label="1 条未读"]')).toBeNull();
    expect(footer.querySelector('button[aria-label="消息中心"] [aria-label="1 条未读"]')?.textContent).toBe('1');
    expect(host.textContent).not.toContain('在线协作');
    await act(async () => { footer.querySelector<HTMLButtonElement>('button[aria-label="全局搜索"]')!.click(); }); expect(state.search).toHaveBeenCalledOnce();
    await act(async () => { footer.querySelector<HTMLButtonElement>('button[aria-label="消息中心"]')!.click(); await Promise.resolve(); });
    expect(state.navigate).not.toHaveBeenCalled(); expect(document.querySelector('.message-center-panel')).not.toBeNull(); expect(document.body.textContent).toContain('暂无消息');
    expect(document.querySelector('.messages-body')?.classList.contains('is-empty')).toBe(true);
    await act(async () => { footer.querySelector<HTMLButtonElement>('button[aria-label="账号菜单"]')!.click(); });
    expect(Array.from(document.querySelectorAll('[role="menuitem"]')).map(item => item.textContent).join(' ')).not.toContain('消息中心');
    const logout = Array.from(document.querySelectorAll('[role="menuitem"]')).find(item => item.textContent === '退出登录') as HTMLElement;
    expect(logout.querySelector('.account-menu-logout')?.textContent).toBe('退出登录');
    expect(logout.classList.contains('account-menu-logout-item')).toBe(true);
    const settings = Array.from(document.querySelectorAll('[role="menuitem"]')).find(item => item.textContent === '设置') as HTMLElement;
    await act(async () => settings.click()); expect(state.navigate).toHaveBeenCalledWith({ to: '/settings' });
  });
  it('requests credential-preserving switching separately from logout', async () => {
    await mount();
    await act(async()=>{host.querySelector<HTMLButtonElement>('.sidebar-account')!.click();});
    const item=Array.from(document.querySelectorAll('[role="menuitem"]')).find(item=>item.textContent==='切换账号') as HTMLElement;
    await act(async()=>item.click());
    expect(state.logout).toHaveBeenCalledWith({switchAccount:true});
  });
  it('refreshes without a loading gate and keeps the message panel open after navigation', async () => {
    state.loading = true;
    state.items = [{ id: 'message-a', eventType: 'crm.customer.created', customerId: 'customer-b', version: 1, cursor: '1', createdAt: '2026-10-21T08:00:00Z', read: false, canOpen: true }];
    await mount();
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="消息中心"]')!.click(); await Promise.resolve(); });
    expect(document.querySelector('button[aria-label="刷新消息"]')).toBeNull();
    expect(document.querySelector('.ant-spin-spinning')).toBeNull();
    await act(async () => { document.querySelector<HTMLButtonElement>('button.message-main')!.click(); await Promise.resolve(); });
    expect(state.openMessage).toHaveBeenCalledOnce();
    expect(state.navigate).toHaveBeenCalledWith({ to: '/customers', search: { customerId: 'customer-b' } });
    expect(document.querySelector('.message-center-panel')).not.toBeNull();
  });
  it('keeps every independent button in collapsed rail and removes read badge once cleared', async () => {
    state.collapsed = true; state.unread = 0; await mount();
    const footer = host.querySelector('.sidebar-footer.is-collapsed')!;
    expect(footer.querySelectorAll('button[aria-label]')).toHaveLength(3);
    expect(footer.querySelector('[aria-label="1 条未读"]')).toBeNull();
    expect(footer.querySelector('.sidebar-account')?.textContent).toBe('');
  });
  it('allows opening cached messages offline while disabling the bulk write',async()=>{
    state.offline=true;await mount();
    expect(host.querySelector('.sidebar-brand-dot')?.classList.contains('is-offline')).toBe(true);
    const item=host.querySelector<HTMLElement>('li[data-nav-key="/team"]')!;
    expect(item.getAttribute('aria-disabled')).toBe('false');
    await act(async()=>{ item.click(); });
    const customer = Array.from(host.querySelectorAll<HTMLElement>('.sidebar-team-subitem')).find(entry => entry.textContent === '我的客户')!;
    await act(async()=>{ customer.click(); });expect(state.navigate).toHaveBeenCalledWith({to:'/customers'});
    const messages=host.querySelector<HTMLButtonElement>('button[aria-label="消息中心"]')!;
    expect(messages.disabled).toBe(false);
    await act(async()=>{messages.click();await Promise.resolve();});
    expect(document.querySelector('.message-center-panel')).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="一键已读全部消息"]')?.disabled).toBe(true);
  });
  it('keeps the brand dot active while connected', async () => {
    await mount();
    expect(host.querySelector('.sidebar-brand-dot')?.classList.contains('is-offline')).toBe(false);
  });
  it('checks and reconnects the center from the top-left brand', async () => {
    state.offline = true; await mount();
    const brand = host.querySelector<HTMLElement>('.sidebar-brand')!;
    expect(brand.getAttribute('aria-label')).toBe('检查并重连中心');
    await act(async () => { brand.click(); });
    expect(state.reconnect).toHaveBeenCalledOnce();
  });
  it('shows rates and the assistant task entry while keeping conversation history off', async () => {
    await mount();
    expect(host.textContent).not.toContain('仪表盘');
    expect(host.textContent).toContain('运价库');
    expect(host.textContent).toMatch(/新对话|任务|待处理/);
    expect(host.textContent).not.toContain('还没有会话');
    expect(host.textContent).toContain('我的');
    expect(host.textContent).toContain('发送中心');
    expect(host.textContent).not.toContain('素材库');
  });

  it('keeps only my customers under the my navigation group', async () => {
    state.roles = ['operations'];
    await mount();
    const teamItem = host.querySelector<HTMLElement>('li[data-nav-key="/team"]')!;
    await act(async () => {
      teamItem.click();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    const menuItems = Array.from(host.querySelectorAll<HTMLElement>('.sidebar-team-subitem'));
    expect(menuItems.map(item => item.textContent)).toEqual(['我的客户']);
    expect(host.textContent).not.toContain('我的团队');
    expect(host.textContent).not.toContain('团队管理');
    expect(host.textContent).not.toContain('绩效');
    const customer = menuItems[0]!;
    await act(async () => customer.click());
    expect(state.navigate).toHaveBeenCalledWith({ to: '/customers' });
  });

  it('opens the leads group with a navigation site and a disabled query entry', async () => {
    await mount();
    const leadsItem = host.querySelector<HTMLElement>('li[data-nav-key="/leads"]')!;
    await act(async () => { leadsItem.click(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(state.navigate).toHaveBeenCalledWith({ to: '/leads/navigation' });

    const menu = host.querySelector('[aria-label="线索子页面"]')!;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('.sidebar-team-subitem'));
    expect(items.map(item => item.textContent)).toEqual(['导航网站', '查询器']);
    expect(items[0]?.disabled).toBe(false);
    expect(items[1]?.disabled).toBe(true);
    expect(items[1]?.getAttribute('title')).toBe('暂未开放');
    expect(items[1]?.getAttribute('aria-label')).toContain('暂未开放');
  });

  it('toggles the open leads submenu while already inside leads', async () => {
    state.pathname = '/leads/browser/waimao';
    await mount();
    expect(host.querySelector('[aria-label="线索子页面"]')).not.toBeNull();
    const leadsItem = host.querySelector<HTMLElement>('li[data-nav-key="/leads"]')!;
    await act(async () => { leadsItem.click(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(host.querySelector('[aria-label="线索子页面"]')).toBeNull();
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it('navigates directly to the leads directory when the sidebar is collapsed', async () => {
    state.collapsed = true;
    state.pathname = '/leads/browser/waimao';
    await mount();
    expect(host.querySelector('[aria-label="线索子页面"]')).toBeNull();
    const leadsItem = host.querySelector<HTMLElement>('li[data-nav-key="/leads"]')!;
    await act(async () => { leadsItem.click(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(state.navigate).toHaveBeenCalledWith({ to: '/leads/navigation' });
  });

  it('keeps the assistant navigation entry wired to the assistant route', async () => {
    window.location.hash = '';
    await mount();
    const entry = host.querySelector<HTMLElement>('li[data-nav-key="/assistant"]')!;
    expect(entry.textContent).toContain('待处理');
    await act(async () => { entry.click(); });
    expect(window.location.hash).toBe('#/assistant');
  });
});
