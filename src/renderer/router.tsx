import { lazy } from "react";
import { createRootRoute, createRoute, createRouter, createHashHistory, redirect } from "@tanstack/react-router";
import { AppLayout } from "./components/layout/AppLayout";
import { CONTACT_AUTODEV_EDITION, PRODUCT_EDITION, productEditionAllowsPath } from './lib/product-edition';
import { teamSectionSearch } from '../shared/team-workspace';
const AssistantTasksPage = lazy(() => import("./pages/assistant/AssistantTasksPage").then(m => ({ default: m.AssistantTasksPage })));
const LegacyCustomersPage = lazy(() => import("./pages/customers/LegacyCustomersPage").then(m => ({ default: m.LegacyCustomersPage })));
const InboxList = lazy(() => import("./pages/inbox/InboxList").then(m => ({ default: m.InboxList })));
const RateBoard = lazy(() => import("./pages/rates/RateBoard").then(m => ({ default: m.RateBoard })));
const SendCenter = lazy(() => import("./pages/campaigns/SendCenter").then(m => ({ default: m.SendCenter })));
const SettingsPage = lazy(() => import("./pages/settings/SettingsPage").then(m => ({ default: m.SettingsPage })));
const AccountProfilePage = lazy(() => import('./pages/settings/AccountProfilePage').then(m => ({ default: m.AccountProfilePage })));
const TeamWorkspace = lazy(() => import('./pages/team/TeamWorkspace').then(m => ({ default: m.TeamWorkspace })));
const MessagesPage = lazy(() => import('./pages/messages/MessagesPage').then(m => ({ default: m.MessagesPage })));
const WebsiteBrowserPage = lazy(() => import('./pages/leads/WebsiteBrowserPage').then(m => ({ default: m.WebsiteBrowserPage })));
const WebsiteDirectoryPage = lazy(() => import('./pages/leads/WebsiteDirectoryPage').then(m => ({ default: m.WebsiteDirectoryPage })));
const LeadQueryPage = lazy(() => import('./pages/leads/LeadQueryPage').then(m => ({ default: m.LeadQueryPage })));
const LeadPoolPage = lazy(() => import('./pages/leads/LeadPoolPage').then(m => ({ default: m.LeadPoolPage })));
const LeadCandidatePage = lazy(() => import('./pages/leads/LeadCandidatePage').then(m => ({ default: m.LeadCandidatePage })));

const rootRoute = createRootRoute({
  component: () => <AppLayout />,
  beforeLoad: ({ location }) => {
    if (!productEditionAllowsPath(PRODUCT_EDITION, location.pathname)) throw redirect({ to: '/customers' });
  },
});

const homeRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => { throw redirect({ to: '/assistant' }); },
});

const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/assistant",
  component: AssistantTasksPage,
});

const customersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/customers",
  component: LegacyCustomersPage,
  validateSearch: (search: Record<string, unknown>) => ({ customerId: typeof search.customerId === 'string' ? search.customerId : undefined, taskId: typeof search.taskId === 'string' ? search.taskId : undefined, opportunityId: typeof search.opportunityId === 'string' ? search.opportunityId : undefined }),
});

const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/team",
  component: TeamRoutePage,
  validateSearch: teamSectionSearch,
});

function TeamRoutePage() {
  const search = teamRoute.useSearch();
  return <TeamWorkspace requestedSection={search.section} />;
}

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  component: InboxList,
});

const leadsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads",
  beforeLoad: () => { throw redirect({ to: '/leads/navigation' }); },
});

const leadsNavigationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads/navigation",
  component: WebsiteDirectoryPage,
});

const leadsQueryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads/query",
  component: LeadQueryPage,
});

const leadsPoolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads/pool",
  component: LeadPoolPage,
});

const leadsCandidatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads/candidates",
  component: LeadCandidatePage,
});

const leadsBrowserRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leads/browser/$siteId",
  component: LeadsBrowserRoutePage,
});

function LeadsBrowserRoutePage() {
  const { siteId } = leadsBrowserRoute.useParams();
  return <WebsiteBrowserPage siteId={siteId} />;
}

const ratesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rates",
  component: RateBoard,
});

const campaignsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/campaigns",
  component: CONTACT_AUTODEV_EDITION ? SendCenter : AssistantTasksPage,
});

const templatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/templates",
  beforeLoad: () => { throw redirect({ to: CONTACT_AUTODEV_EDITION ? '/campaigns' : '/assistant', search: { tab: 'templates' } }); },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/messages', component: MessagesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/account', component: AccountProfilePage }),
  homeRedirectRoute,
  assistantRoute,
  customersRoute,
  teamRoute,
  inboxRoute,
  leadsRoute,
  leadsNavigationRoute,
  leadsQueryRoute,
  leadsPoolRoute,
  leadsCandidatesRoute,
  leadsBrowserRoute,
  ratesRoute,
  campaignsRoute,
  templatesRoute,
  settingsRoute,
]);

/** 冷启动默认页 = 新对话：地址里没有路由（无 hash 或裸 "#/"）时，先把地址定到 /assistant 再建 router。
 *  只改首屏落地——深链（#/inbox?… 等）照旧直达；旧的 #/ 入口另由 homeRedirectRoute 兼容跳转。
 *  用 replaceState 而非改 location：不新增历史记录、不触发 hashchange（此刻 router 还没挂）。 */
const bootHash = window.location.hash;
if (bootHash === "" || bootHash === "#" || bootHash === "#/") {
  window.history.replaceState(null, "", "#/assistant");
}

export const router = createRouter({ routeTree, history: createHashHistory() });

/** 路由级 keep-alive 注册表（AppLayout 消费）：页面切走后保持挂载、只隐藏。
 *  只保留发送中心：发送任务在后台运行时页面离开不能重建大选人树；客户页改为离开即卸载，依靠查询缓存恢复。
 *  治的实测问题：发送中心每次从别的页面回来整树重挂 —— 8634+ 行选人表重新初始化、
 *  队列页查询回到 loading 态闪「正在发送」转圈，而真正的发送一直在主进程后台跑着。 */
export const KEEPALIVE_ROUTE_COMPONENTS: Record<string, React.ComponentType> = {
  "/campaigns": CONTACT_AUTODEV_EDITION ? SendCenter : AssistantTasksPage,
};

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
