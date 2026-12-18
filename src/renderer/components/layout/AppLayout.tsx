import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Layout, message, Modal, Spin } from "antd";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { Sidebar } from "./Sidebar";
import { AssistantNextAction } from "./AssistantNextAction";
import { InterruptedBatchPrompt } from "./InterruptedBatchPrompt";
import { KEEPALIVE_ROUTE_COMPONENTS } from "../../router";
import { useOptionalIdentity } from '../../IdentityContext';
import { OnboardingWizard } from "../OnboardingWizard";
import { globalStatusNotices, GLOBAL_STATUS_TOAST_DURATION_SECONDS, type GlobalStatusNotice } from './app-layout-status';
import { onboardingModeFor, type OnboardingMode } from './onboarding-gate';

const { Content } = Layout;
const EDGE_TO_EDGE_PATHS = new Set(['/inbox', '/team', '/customers', '/assistant']);
const EDGE_TO_EDGE_PREFIXES = ['/leads/browser/'];

function isEdgeToEdgePath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false;
  return EDGE_TO_EDGE_PATHS.has(pathname) || EDGE_TO_EDGE_PREFIXES.some(prefix => pathname.startsWith(prefix));
}

/** 路由级 keep-alive：登记过的页面切走只隐藏不卸载，切回来零重挂、零 loading 闪变。
 *  · 缓存键 = pathname；从别的页面带着新 query 深链进来时换新实例（页面挂载时读 query 的语义不变）；
 *  · 同页 query 变化保持挂载，由页面自行响应（与 TanStack 默认一致）；
 *  · 未登记的路由照常走 <Outlet />，行为与从前完全相同。
 *  隐藏期间轻量轮询照跑（send:status 等），send:progress 持续入缓存 —— 回来即实况。 */
function KeepAliveOutlet() {
  const { pathname, searchStr } = useRouterState({ select: s => ({ pathname: s.location.pathname, searchStr: s.location.searchStr }) });
  const cacheRef = useRef<Map<string, { el: React.ReactNode; searchStr: string }>>(new Map());
  const prevPathRef = useRef<string>(pathname);

  const Comp = KEEPALIVE_ROUTE_COMPONENTS[pathname];
  if (Comp) {
    const cache = cacheRef.current;
    const entry = cache.get(pathname);
    if (!entry) {
      cache.set(pathname, { el: <Comp />, searchStr });
    } else if (prevPathRef.current !== pathname && entry.searchStr !== searchStr) {
      cache.set(pathname, { el: <Comp key={searchStr} />, searchStr });
    }
  }
  prevPathRef.current = pathname;

  return (
    <>
      {[...cacheRef.current.entries()].map(([p, e]) => (
        <div key={p} hidden={p !== pathname} style={p === pathname ? undefined : { height: "100%" }}>{e.el}</div>
      ))}
      {!Comp && <Outlet />}
    </>
  );
}

const btn: React.CSSProperties = {
  width: 46, height: "var(--app-titlebar-height)", border: "none", background: "transparent",
  color: "#999", cursor: "pointer", display: "inline-flex",
  alignItems: "center", justifyContent: "center", borderRadius: 0,
};

// ponytail: 无边框窗口自定义标题栏 — 匹配旧 PE 布局
export function TitleBar({ tone = 'dark', transparent = false }: { tone?: 'dark' | 'light'; transparent?: boolean }) {
  const iconColor = tone === 'light' ? '#666' : '#999';
  const hoverBackground = tone === 'light' ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.08)';
  return (
    <div className={`app-titlebar titlebar-drag${tone === 'light' ? ' app-titlebar--light' : ''}${transparent ? ' app-titlebar--transparent' : ''}`}>
      <div className="app-titlebar-side" aria-hidden="true" />
      <div className="app-titlebar-center"><AssistantNextAction /></div>

      <div className="app-window-controls titlebar-nodrag">
        <button onClick={() => window.api.send("window:minimize")} style={{ ...btn, color: iconColor }}
          onMouseEnter={e => e.currentTarget.style.background = hoverBackground}
          onMouseLeave={e => e.currentTarget.style.background = "transparent"}
          title="最小化"
        >
          <svg width="10" height="10" viewBox="0 0 10 10"><rect y="4" width="10" height="1.5" fill="currentColor"/></svg>
        </button>
        <button onClick={() => window.api.send("window:maximize")} style={{ ...btn, color: iconColor }}
          onMouseEnter={e => e.currentTarget.style.background = hoverBackground}
          onMouseLeave={e => e.currentTarget.style.background = "transparent"}
          title="最大化"
        >
          <svg width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" rx="1"/></svg>
        </button>
        <button onClick={() => window.api.send("window:close")} style={{ ...btn, color: iconColor }}
          onMouseEnter={e => { e.currentTarget.style.background = "#e81123"; e.currentTarget.style.color = "#fff"; }}
          onMouseLeave={e => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = iconColor; }}
          title="关闭"
        >
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.5"/></svg>
        </button>
      </div>
    </div>
  );
}

/** 内容区滚动容器：每个路由记住自己的 scrollTop，切页互不串位置（keep-alive 后必需）。 */
function ScrollArea({ pathname, fullScreen, children }: { pathname: string; fullScreen: boolean; children: React.ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const posMap = useRef<Map<string, number>>(new Map());
  const activePath = useRef<string>(pathname);

  useLayoutEffect(() => {
    activePath.current = pathname;
    if (scrollRef.current) scrollRef.current.scrollTop = posMap.current.get(pathname) ?? 0;
  }, [pathname]);

  return (
    <div
      className={fullScreen ? 'app-scroll-area app-scroll-area--edge-to-edge' : 'app-scroll-area'}
      style={{ height: "100%", minHeight: 0, overflow: "hidden", padding: fullScreen ? 0 : '16px 20px' }}
    >
      <div
        ref={scrollRef}
        className={fullScreen ? 'app-route-content app-route-content--edge-to-edge' : 'app-route-content'}
        onScroll={e => posMap.current.set(activePath.current, e.currentTarget.scrollTop)}
        style={{ overflowY: fullScreen ? 'hidden' : 'auto' }}
      >
        {children}
      </div>
    </div>
  );
}

export function AppLayout() {
  const pathname = useRouterState({ select: s => s.location.pathname });
  const session = useOptionalIdentity();
  const localAvailable = !session || session.localAvailable;
  const centerUnavailable = session?.status === 'offline' && pathname === '/messages';
  const [messageApi, contextHolder] = message.useMessage();
  const shownNoticeKeys = useRef<Set<GlobalStatusNotice['key']>>(new Set());
  const statusNotices = globalStatusNotices({
    offline: session?.status === 'offline',
    centerUnavailable,
    localAvailable,
    pathname,
  });
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [onboardingMode, setOnboardingMode] = useState<OnboardingMode>('full');
  const [onboardingEmail, setOnboardingEmail] = useState("");
  const [onboardingSignal, setOnboardingSignal] = useState(0);
  const onboardingAccount = useRef<string | null>(null);
  useEffect(() => {
    const positions = new WeakMap<HTMLElement, { left: number; top: number }>();
    const timers = new WeakMap<HTMLElement, { x?: number; y?: number }>();
    const pending = new WeakMap<HTMLElement, number>();
    const frames = new Set<number>();
    const selector = '.prospector-page-table .ant-table-content, .prospector-page-table .ant-table-body';
    const onScroll = (event: Event) => {
      const element = event.target;
      if (!(element instanceof HTMLElement) || !element.matches(selector)) return;
      if (pending.has(element)) return;
      const frame = window.requestAnimationFrame(() => {
        frames.delete(frame); pending.delete(element);
        const previous = positions.get(element) ?? { left: element.scrollLeft, top: element.scrollTop };
        const next = { left: element.scrollLeft, top: element.scrollTop };
        positions.set(element, next);
        const timer = timers.get(element) ?? {};
        if (next.left !== previous.left) {
          element.classList.add('is-scrolling-x');
          if (timer.x !== undefined) window.clearTimeout(timer.x);
          timer.x = window.setTimeout(() => element.classList.remove('is-scrolling-x'), 520);
        }
        if (next.top !== previous.top) {
          element.classList.add('is-scrolling-y');
          if (timer.y !== undefined) window.clearTimeout(timer.y);
          timer.y = window.setTimeout(() => element.classList.remove('is-scrolling-y'), 520);
        }
        timers.set(element, timer);
      });
      pending.set(element, frame); frames.add(frame);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      frames.forEach(frame => window.cancelAnimationFrame(frame));
    };
  }, []);
  useEffect(() => {
    const identity = session?.identity;
    const email = identity?.email?.trim().toLowerCase();
    const accountKey = identity?.userId && session?.baseUrl ? `${session.baseUrl}:${identity.userId}` : '';
    if (!identity || !email || identity.mustChangePassword || !accountKey || onboardingAccount.current === accountKey) return;
    onboardingAccount.current = accountKey;
    let active = true;
    void Promise.all([
      window.api.invoke('accounts:list') as Promise<{ success: boolean; data?: unknown[] }>,
      window.api.invoke('system:getConfig') as Promise<{ success: boolean; data?: { general?: { onboarding?: 'skipped' | 'done' } } }>,
      window.api.invoke('contacts:count') as Promise<{ success: boolean; data?: number }>,
    ]).then(([accounts, config, count]) => {
      if (!active) return;
      const signals = {
        configKnown: config?.success === true,
        handled: config?.success ? config.data?.general?.onboarding : undefined,
        mailboxCount: accounts?.success && Array.isArray(accounts.data) ? accounts.data.length : null,
        contactCount: count?.success && typeof count.data === 'number' ? count.data : null,
      };
      const mode = onboardingModeFor(signals);
      if (!mode) return;
      setOnboardingMode(mode);
      setOnboardingEmail(email);
      setWelcomeOpen(true);
    }).catch(() => { /* 初始化检查失败时不打断业务页，也不猜测弹向导。 */ });
    return () => { active = false; };
  }, [session?.baseUrl, session?.identity?.userId, session?.identity?.email, session?.identity?.mustChangePassword]);
  useEffect(() => {
    const open = () => setOnboardingSignal(value => value + 1);
    window.addEventListener("open-onboarding", open);
    return () => window.removeEventListener("open-onboarding", open);
  }, []);
  useEffect(() => {
    const activeKeys = new Set(statusNotices.map(notice => notice.key));
    for (const notice of statusNotices) {
      if (shownNoticeKeys.current.has(notice.key)) continue;
      shownNoticeKeys.current.add(notice.key);
      messageApi.open({
        key: `global-status-${notice.key}`,
        type: notice.type,
        content: notice.content,
        duration: GLOBAL_STATUS_TOAST_DURATION_SECONDS,
      });
    }
    for (const key of shownNoticeKeys.current) {
      if (!activeKeys.has(key)) shownNoticeKeys.current.delete(key);
    }
  }, [messageApi, statusNotices]);
  const openOnboarding = () => {
    setWelcomeOpen(false);
    window.dispatchEvent(new Event("open-onboarding"));
  };
  const skipOnboarding = () => {
    setWelcomeOpen(false);
    void (async () => {
      try {
        const cfg = await window.api.invoke('system:getConfig') as { success: boolean; data?: { general?: Record<string, unknown> } };
        if (!cfg?.success) return;
        await window.api.invoke('system:updateConfig', { general: { ...(cfg.data?.general || {}), onboarding: 'skipped' } });
      } catch { /* 跳过标记失败只影响下次提示，不影响继续使用。 */ }
    })();
  };
  return (
    <div className="app-shell">
      {contextHolder}
      <TitleBar />
      <Layout className="app-body" hasSider>
        <Sidebar />
        <Layout className="app-workspace">
          <Content className="app-content" style={{ minHeight: 0, overflow: "hidden" }}>
            <ScrollArea pathname={pathname} fullScreen={isEdgeToEdgePath(pathname)}>
              <div className="app-route-host" hidden={centerUnavailable}>{!localAvailable && pathname === '/settings' ? <Spin /> : !localAvailable && !['/customers', '/account', '/messages', '/team', '/assistant', '/leads'].includes(pathname) && !pathname.startsWith('/leads/') ? null : <KeepAliveOutlet />}</div>
            </ScrollArea>
          </Content>
        </Layout>
      </Layout>
      <Modal open={welcomeOpen} title={onboardingMode === 'connect' ? '连接已有邮箱' : '欢迎使用 Prospector'} centered okText={onboardingMode === 'connect' ? '连接邮箱' : '配置账号'} cancelText="稍后"
        onOk={openOnboarding} onCancel={skipOnboarding}>
        <p style={{ margin: 0, color: "#666" }}>{onboardingMode === 'connect' ? '同步当前账号已有的客户和邮件往来。' : '是否现在配置邮箱账号？'}</p>
      </Modal>
      <OnboardingWizard prefillEmail={onboardingEmail} openSignal={onboardingSignal} />
      <InterruptedBatchPrompt />
    </div>
  );
}
