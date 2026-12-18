import { RouterProvider } from "@tanstack/react-router";
import { Button, ConfigProvider, App as AntApp, Modal } from "antd";
import { AppProvider } from "./AppContext";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateDomain } from "./lib/cacheDeps";
import { router } from "./router";
import { brandTheme } from "./lib/brand-theme";
import { IdentityProvider, useIdentity } from './IdentityContext';
import { NotificationProvider } from './NotificationContext';
import { ProductLogin } from './components/ProductLogin';
import { DiamondLogo } from './components/DiamondLogo';
import { subscribeWorkspaceDark, workspaceDarkEnabled } from './lib/workspace-preferences';
import { CONTACT_AUTODEV_EDITION, PRODUCT_EDITION, productEditionOfflineEntryPath } from './lib/product-edition';
import { AssistantPulseProvider } from './hooks/useAssistantPulse';
import { EMPTY_UPDATE_STATE, type UpdateState } from './lib/update-status';
const DevOverlay = import.meta.env.DEV
  ? lazy(() => import('./components/DevOverlay').then(module => ({ default: module.DevOverlay })))
  : null;
import './components/ProductLogin.css';

function AppEmptyState() {
  return <div className="app-empty-state">
    <span className="app-empty-mark"><DiamondLogo size={18} state="static" /></span>
    <span>暂无数据</span>
  </div>;
}

function RestartRequestDialog() {
  const session = useIdentity();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!session.identity || session.identity.mustChangePassword) return;
    return window.api.on('app:restartRequest', () => setOpen(true));
  }, [session.identity?.userId, session.identity?.mustChangePassword]);
  useEffect(() => {
    if (!session.identity || session.identity.mustChangePassword) setOpen(false);
  }, [session.identity?.userId, session.identity?.mustChangePassword]);
  const respond = (confirmed: boolean) => { setOpen(false); void window.api.invoke('system:restartConfirm', confirmed); };
  return <Modal open={open} title="重启应用" centered closable={false} maskClosable={false}
    okText="重启应用" cancelText="取消" onOk={() => respond(true)} onCancel={() => respond(false)}>
    <p className="restart-dialog-copy">未保存的内容将丢失，正在执行的任务将中断。</p>
  </Modal>;
}

function UpdateAvailableDialog() {
  const session = useIdentity();
  const [state, setState] = useState<UpdateState>(EMPTY_UPDATE_STATE);
  const [visible, setVisible] = useState(false);
  const [pathname, setPathname] = useState(() => router.state.location.pathname);
  const dismissed = useRef(new Set<string>());

  useEffect(() => {
    const syncPath = () => setPathname(router.state.location.pathname);
    return router.subscribe("onResolved", syncPath);
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.resolve(window.api.invoke("update:status")).then((result: unknown) => {
      const reply = result as { success: boolean; data?: UpdateState };
      if (alive && reply?.success && reply.data) setState(reply.data);
    }).catch(() => { /* 主进程未就绪时等下一次状态推送 */ });
    const off = window.api.on("update:status", (value: unknown) => {
      if (value && typeof value === "object") setState(value as UpdateState);
    });
    return () => { alive = false; off?.(); };
  }, []);

  useEffect(() => {
    if (!session.identity || session.identity.mustChangePassword || !state.version) { setVisible(false); return; }
    if (pathname === "/settings") { setVisible(false); return; }
    // 后台自动下载；只有下载完成才打断用户。
    const key = `${state.version}:ready`;
    if (state.phase === "ready" && !dismissed.current.has(key)) setVisible(true);
  }, [pathname, session.identity?.userId, session.identity?.mustChangePassword, state.phase, state.version]);

  const later = () => {
    if (state.version) dismissed.current.add(`${state.version}:${state.phase}`);
    setVisible(false);
  };
  const install = () => { void window.api.invoke("update:install"); };

  const footer = [
    <Button key="later" onClick={later}>稍后</Button>,
    <Button key="install" type="primary" onClick={install}>重启软件完成更新</Button>,
  ];

  return <Modal open={visible} title={`v${state.version} 更新已准备好`} centered
    footer={footer} onCancel={later}>
    <div className="space-y-2 text-[12px] text-gray-600">
      <p>新版本已在后台下载完成。点击「重启软件完成更新」只会重启 Prospector，不会重启电脑；未保存的编辑内容请先处理。</p>
      {state.notes && <p className="whitespace-pre-line leading-relaxed text-[11px] text-gray-500">{state.notes}</p>}
    </div>
  </Modal>;
}
function IdentityGate() {
  const session = useIdentity();
  const enteredUser = useRef<string | null>(null);
  useEffect(() => {
    if (!session.identity || session.identity.mustChangePassword) { enteredUser.current = null; return; }
    if (!session.localAvailable) { void router.navigate({ to: '/customers', replace: true }); return; }
    if (enteredUser.current === session.identity.userId) return;
    enteredUser.current = session.identity.userId;
    if (session.status === 'offline') void router.navigate({ to: productEditionOfflineEntryPath(PRODUCT_EDITION), replace: true });
  }, [session.identity?.userId, session.localAvailable, session.identity?.mustChangePassword, session.status]);
  if (!session.ready) return <div className="login-restore-screen"><DiamondLogo size={32} state="running" /><span>正在恢复登录…</span></div>;
  if (!session.identity || session.identity.mustChangePassword) return <ProductLogin />;
  const permissionKey = JSON.stringify([
    session.identity.identityAdmin,
    session.identity.crmRoles.slice().sort(),
    session.identity.crmCapabilities?.slice().sort() ?? [],
  ]);
  return <div className="identity-app-shell" key={`${session.identity.userId}:${permissionKey}`} style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <AssistantPulseProvider enabled={!CONTACT_AUTODEV_EDITION}>
      <Suspense fallback={<div className="app-route-fallback" aria-busy="true"><DiamondLogo size={20} state="idle" /></div>}><RouterProvider router={router} /></Suspense>
    </AssistantPulseProvider>
  </div>;
}

function BusinessEvents() {
  const session = useIdentity();
  const qc = useQueryClient();
  useEffect(() => {
    if (!session.identity || session.identity.mustChangePassword) return;
    const inbox = window.api.on('inbox:newMail', () => { void invalidateDomain(qc, 'inbox'); });
    const send = window.api.on('send:progress', () => { void invalidateDomain(qc, 'send'); });
    return () => { inbox(); send(); };
  }, [qc, session.identity?.userId, session.identity?.mustChangePassword]);
  return null;
}

function ApplicationTheme() {
  const [workspaceDark, setWorkspaceDark] = useState(workspaceDarkEnabled);
  useEffect(() => subscribeWorkspaceDark(setWorkspaceDark), []);
  return (
    <ConfigProvider
      renderEmpty={() => <AppEmptyState />}
      theme={brandTheme(workspaceDark)}>
      <AntApp message={{ maxCount: 1, duration: 1.4 }}>
        <NotificationProvider><RestartRequestDialog /><UpdateAvailableDialog /><BusinessEvents /><IdentityGate /></NotificationProvider>
        {DevOverlay && <Suspense fallback={null}><DevOverlay /></Suspense>}
      </AntApp>
    </ConfigProvider>
  );
}

export function App() {
  return (
    <AppProvider>
      <IdentityProvider><ApplicationTheme /></IdentityProvider>
    </AppProvider>
  );
}
