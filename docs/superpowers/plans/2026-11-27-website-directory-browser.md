# Prospector 外贸导航与站内浏览器实施计划

日期：2026-11-27
状态：已实现并通过定向/桌面烟测；正式包未发布

## 最终实现覆盖

最终需求已覆盖前文早期设计中的 `/websites`、只把网易外贸通内嵌、其余站点交给系统浏览器等说法。实际入口为侧栏一级“线索”下的“导航网站”和禁用的“查询器”；`/leads` 重定向 `/leads/navigation`，所有目录卡片统一进入 `/leads/browser/:siteId`，由程序内 `WebContentsView` 打开，网页会话按 Prospector 账号共享。下文早期设计与本节冲突时，以本节和“实现与验证结果”为准。

## 目标

最终实现为侧栏一级“线索”下的“导航网站”和禁用的“查询器”：`/leads` 重定向 `/leads/navigation`，卡片目录中的全部站点统一进入 `/leads/browser/:siteId`，由 Prospector 内的 `WebContentsView` 打开；网页会话按账号共享，用户自行登录和操作，不建立应用与网页之间的数据通道。

本阶段只做浏览器控制和网站入口，不接线索抓取、页面 DOM 读取、截图、Cookie 导出、联系人缓存、AI 排名、CRM 写入或数据同步。

## 已核对的基线

- 当前仓库版本：`0.74.0-alpha.9`，Electron `37.10.3`，React 18，Ant Design 5。
- 主窗口是无边框单窗口，最小尺寸 `1040x660`，创建位置在 `src/main/index.ts` 的 `createWindow()`。
- 路由是 TanStack hash router，现有全屏路由集合在 `src/renderer/components/layout/AppLayout.tsx`。
- `WebContentsView` 在 Electron 37 可用，支持 `setBounds()`、`setVisible()` 和 `setBorderRadius()`。
- 当前工作区有大量未提交改动，实施时必须做小范围增量修改，不能回退或格式化无关文件。
- 当前全量测试不是全绿基线：`npm test` 为 24 failed / 2233 passed / 229 skipped。本次实现不能把已有失败冒充为功能通过。
- 本轮已验证 `npm run check`、`npm run typecheck`、`npm run test:architecture` 通过，事件契约和全屏布局的现有定向测试通过。

## 保留的取舍

1. 保持主窗口内嵌，不改成独立浏览器窗口。用户可以在 Prospector 内操作，左侧侧栏仍然可作为应用导航。
2. 不把目录网站做成无头抓取器。第一阶段只提供网页登录、导航和刷新。
3. 离开浏览器路由时销毁视图，不长期保留隐藏的原生网页层。登录 Cookie 通过账号级持久分区保留，重新进入时重新加载页面。
4. 目录页和浏览器页分离。目录页是普通可滚动页面，浏览器页是边到边页面。
5. 不新增依赖，不使用 iframe、`<webview>` 或已弃用的 `BrowserView`。

## 页面与导航

### 侧栏

在 `src/renderer/components/layout/Sidebar.tsx` 的 `fullNavItems` 中，在“收件箱”和“我的”之间加入“线索”一级项，并展开两个子项：“导航网站”进入 `/leads/navigation`；“查询器”保留为禁用入口，提示“暂未开放”。

`contact-autodev` 定向版不加入该入口，继续使用现有产品版本限制。

### 路由

在 `src/renderer/router.tsx` 增加：

- `/leads`：重定向到 `/leads/navigation`。
- `/leads/navigation`：`WebsiteDirectoryPage`，普通页面容器和纵向滚动。
- `/leads/browser/$siteId`：`WebsiteBrowserPage`，站点来自静态目录，不接受渲染端 URL。

`WebsiteBrowserPage` 不加入 `KEEPALIVE_ROUTE_COMPONENTS`。离开路由必须卸载并关闭原生视图，避免网页覆盖其他页面。

在 `AppLayout` 中把 `/leads/browser/` 前缀识别为边到边路由。目录页保留现有 `16px 20px` 内边距；浏览器页自行管理工具栏和网页宿主。

### 目录页

页面从上到下：

```text
外贸导航 + 本地搜索
分类：全部 / 客户线索 / 货代与代理 / 船司与追踪 / 外贸平台 / 搜索与背调 / 关务与合规
分类筛选
卡片网格
  卡片：图标/首字块 + 网站名 + 域名
```

- 搜索只过滤本地静态目录，不发起网络请求。匹配网站名、英文别名、域名和标签。
- 目录使用紧凑卡片网格。不要加营销文案、抓取按钮或同步按钮。
- 图标第一版使用本地首字/分类色块，不请求远程 favicon，避免离线失败、第三方跟踪和额外网络依赖。
- 所有卡片点击后进入 `/leads/browser/$siteId`，由主进程从目录解析 URL；外站默认不再直接交给系统浏览器。
- 系统浏览器按钮只接受目录 `siteId`，由主进程校验 `https:` 后打开。
- 所有按钮都有可读名称；图标按钮至少 32px 点击区，文字溢出使用省略号。

### 站内浏览器页

```text
div.website-browser-page
  div.website-browser-toolbar
    back / forward / reload-stop / home / source name / safe origin / open external
  div.website-browser-progress
  div.website-browser-host
    loading skeleton
    failure panel (only when native view is hidden)
```

- 工具栏约 48px，不放 Ant Design 下拉框、Tooltip、Select 等会被原生视图覆盖的 DOM 浮层。
- 不提供地址输入框。标题固定为“网易外贸通”，旁边只显示经过校验的安全域名。
- `host` 是唯一需要测量的区域，四周留出与工作区圆角匹配的间距。
- 首次加载时视图先隐藏，显示骨架；`did-stop-loading` 后显示视图。
- 已加载后的站内跳转显示 2px 加载线，不把工具栏替换成网页。
- 主框架加载失败、渲染进程崩溃或证书失败时隐藏原生视图，显示简短错误和“重试”按钮。
- 刷新、后退、前进、主页和停止均通过 IPC，不在渲染端直接操作网页。

## 目录数据

新增 `src/shared/websites.ts`，作为主进程和渲染端共用的纯 TS 目录与策略模块。字段保持最小：

```ts
type WebsiteCategory =
  | "customer-leads"
  | "freight-agents"
  | "carriers-ports"
  | "trade-platforms"
  | "search-research"
  | "customs-compliance";

interface WebsiteEntry {
  id: string;
  name: string;
  aliases: readonly string[];
  url: `https://${string}`;
  category: WebsiteCategory;
  featured?: boolean;
}
```

模块加载时校验：

- `id` 唯一；
- 所有 URL 为 `https:`；
- 分类在允许集合内。

首批目录只收已核对或由用户提供的站点。全部卡片统一进入程序内浏览器；系统浏览器只作为工具栏兜底。发布前逐条核对域名，不凭猜测添加陌生“海关数据”站点或推广链接。

搜索逻辑放在同一模块或页面内的纯函数中，处理 NFKC、大小写、域名和别名，避免为一张小目录新增搜索依赖。

## 主进程运行时

新增 `src/main/adapters/website-browser.adapter.ts`。这是唯一直接创建操作系统网页视图的模块，负责：

- 创建、复用、定位、隐藏、显示和销毁单个 `WebContentsView`；
- 创建按账号隔离的持久 session；
- 拦截不安全导航、弹窗、下载和不支持权限；
- 向外发出完整状态快照；
- 响应主窗口隐藏、最小化、恢复、关闭和应用退出。

新增 `src/main/transport/website-browser.ipc.ts`，只负责通道注册、参数校验和调用 adapter，不写网页业务。

不新增 service 层或接口抽象。所有站点共用同一个视图和账号会话，纯 URL 和尺寸规则直接放在共享模块和 adapter 中，避免为每个站点建工厂或插件框架。

### 视图生命周期

| 触发 | 行为 |
|---|---|
| 进入 `/leads/browser/:siteId` | `open` 从目录解析站点，创建或复用视图，设置初始 bounds，先隐藏 |
| 页面宿主尺寸变化 | `setBounds` 使用 DIP 整数边界并夹在主窗口内容区内 |
| 加载完成 | 发送 `ready` 状态，在未被遮挡时显示 |
| 加载失败 | 隐藏视图，发送 `failed`，保留 DOM 错误面板 |
| 用户打开账号菜单、Modal、Popover、搜索或向导 | 发送 `visible=false`，关闭后恢复 |
| 窗口最小化/隐藏 | 隐藏视图，不销毁网页 |
| 路由离开 | 隐藏并关闭视图；登录 Cookie 保留在独立 partition |
| 主渲染进程崩溃 | 销毁视图，避免 reload 后原生视图盖住页面 |
| 身份从 A 变为 null/B | 销毁，并清理 A 的站点存储 |
| 切换账号 | 在现有 `accountSwitchLifecycle.begin()` 中销毁并清理，随后由现有逻辑重启 |
| 正常退出 | `before-quit` 销毁，但不清理第三方登录态 |

注意：现有身份切换和失效路径使用 `app.relaunch(); app.exit(0)`，`app.exit` 不触发 `before-quit`。因此清理必须同时放在账号切换、身份变化和 `app.exit` 之前，不能只依赖 `before-quit`。

### 边界规则

- renderer 只发送 `siteId`，不发送 URL。
- `open` 只接受静态目录中的 `siteId`，未知站点拒绝。
- `openExternal` 只接受目录中的 `siteId`，由主进程读取 URL 后交给 `shell.openExternal`。
- bounds 只接受有限数字，拒绝 NaN、负尺寸，并在主进程中取整、夹取。
- 视图永远不加载应用 preload，不执行 `executeJavaScript()`，不截图，不读取页面文本，不导出 Cookie。
- 原生视图隐藏后，错误层和工具栏仍在渲染层可见，不能试图用 CSS `z-index` 覆盖原生视图。

## IPC 契约

新增 `IPC.WEBSITE_BROWSER`，沿用项目现有 Navigator/运价通道的 `{ ok, data?, error? }` 形式，不混入旧 `Result` 的 `success` 字段：

```ts
type WebsiteBrowserErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_INPUT"
  | "NOT_AVAILABLE"
  | "NAVIGATION_BLOCKED"
  | "OPEN_FAILED"
  | "INTERNAL";

type WebsiteBrowserResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: WebsiteBrowserErrorCode; message: string } };
```

通道：

```text
websiteBrowser:open
websiteBrowser:setBounds
websiteBrowser:setVisible
websiteBrowser:command
websiteBrowser:close
websiteBrowser:openExternal
```

事件：

```text
websiteBrowser:state
```

状态快照：

```ts
interface WebsiteBrowserState {
  siteId: "waimao";
  status: "loading" | "ready" | "failed";
  title: string;
  displayUrl: string; // 仅 origin + pathname，不带 query/hash
  canGoBack: boolean;
  canGoForward: boolean;
  revision: number;
  blockedHost?: string;
  message?: string;
}
```

事件只发完整快照，不做增量合并；渲染端只接受当前站点的最高 `revision`。所有 invoke 结果使用 `{ok,...}`，事件载荷不额外套 `{ok}`。

把事件加入 `src/main/events.ts` 的 `EVENTS`，通道加入 `src/main/contract.ts` 的 `IPC`。`src/preload/index.ts` 的白名单由两个常量自动生成，不需要手工新增暴露面。

`src/main/transport/desktop-local.ipc.ts` 必须把 `WEBSITE_BROWSER` 排除在 `localChannels()` 之外。否则锁定资料阶段会先注册失败处理器，随后 `registerGuardedLocalIPC()` 又把它移除，导致浏览器通道永久不可用。

## 叠层处理

`WebContentsView` 位于渲染层之上，CSS 的 `z-index` 不能覆盖它。浏览器页增加一个只观察浮层的 hook：

- 监听 `document.body` 的 `MutationObserver`，合并到 `requestAnimationFrame`。
- 发现可见的 `.ant-dropdown`、`.ant-popover`、`.ant-modal-root`、`.ant-drawer`、`.ob-root` 或显式 `[data-native-view-occlude="true"]` 时，设置 `occluded=true`。
- 元素移除或隐藏后下一帧恢复。
- 不把 `.ant-message`/通知 Toast 纳入遮挡，避免一条短提示让整块网页消失；这是第一阶段的已知边界。
- 路由卸载立即 `close`，不把浏览器页加入 keep-alive。

这样不需要修改现有账号菜单、消息中心、全局搜索、更新弹窗和 Onboarding 的内部实现。

## 安全与会话

### 允许访问

初始只允许以下主框架主机：

```text
waimao.163.com
waimao.office.163.com
```

实际登录重定向到其他网易认证域名时，必须在真实登录验收后补入精确主机。不能预先放行整个 `*.163.com`，也不能放行 `waimao.office.163.com.evil.com`、HTTP、非 443 端口、带 userinfo、`file:`, `javascript:`, `data:` 或 `blob:`。

### WebContentsView 配置

```ts
{
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webviewTag: false,
  devTools: false,
  allowRunningInsecureContent: false,
  spellcheck: false
}
```

不传 preload。嵌入网页不能看到 `window.api`，也不能直接调用应用 IPC。

### 分区

使用 `persist:prospector-website-waimao-<hash>`，hash 来源为主进程中的 `baseUrl + userId`，不把邮箱或原始 token 放进分区名。不同 Prospector 账号使用不同分区；同一账号正常重启保留登录。退出登录、切换账号或身份变化时清理旧分区存储。

如果产品后续要求不把第三方 Cookie 落盘，可改成非 `persist:` 的内存分区，代价是每次重启重新登录，不能在第一阶段悄悄切换。

这里的 Cookie 来自 Prospector 自己启动的 Chromium 会话，不是读取或复用用户电脑上 Chrome 的 Cookie。实现上就是普通浏览器登录后的站点状态，不导出 Cookie，也不把会话交给其他程序。

### 权限与内容行为

- `setPermissionRequestHandler` 和 `setPermissionCheckHandler` 默认拒绝相机、麦克风、定位、通知、USB、串口、HID、蓝牙、文件系统、剪贴板读取和全屏。
- 复制按钮如确实受权限限制，单独验证后再考虑仅放行 `clipboard-sanitized-write`；不能预先放开剪贴板读取。
- `will-download` 直接阻止；第一阶段不做下载管理。
- `setWindowOpenHandler` 一律拒绝新窗口；同源目标可在当前视图内加载，其他目标只记录主机并显示“已阻止站外跳转”。
- `will-navigate` 和 `will-redirect` 使用同一 allowlist；`will-attach-webview` 直接阻止。
- 不伪造 User-Agent，不绕过证书校验，不启用远程调试端口，不在日志记录 Cookie、密码或页面内容。
- 不把 `defaultSession` 的 CSP 套到第三方 partition；嵌入页按自己的响应头运行。

## 测试计划

### 静态和单元测试

- `tests/unit/websites-catalog.test.ts`：id 唯一、URL 全为 HTTPS、分类合法、搜索和别名正常。
- `tests/unit/website-browser-policy.test.ts`：精确主机匹配、恶意后缀、协议、端口、userinfo、边界取整和账号分区稳定性。
- `tests/unit/website-browser-boundary.test.ts`：adapter 不包含 `executeJavaScript`、`capturePage`、`debugger.attach`、`remote-debugging-port`，固定“不抓数据”边界。
- `tests/integration/website-directory-renderer.test.tsx`：搜索、分类、常用、站内跳转、外站只传 `siteId`，页面没有导入或抓取按钮。
- `tests/integration/website-browser-renderer.test.tsx`：打开、订阅状态、ResizeObserver 重发 bounds、遮挡隐藏、恢复显示、失败重试、卸载关闭。
- 更新 `tests/integration/app-layout-fullscreen.test.tsx`：`/leads/browser/waimao` 为边到边，`/leads/navigation` 保持普通内边距。
- 更新 `tests/integration/sidebar-footer-renderer.test.tsx`：存在“外贸导航”，浏览器子路由保持导航高亮。
- 更新 `tests/unit/event-contract.test.ts`：浏览器状态事件在 preload 事件白名单中。

### 桌面验收

使用开发实例，不接真实客户数据：

1. 打开外贸导航，搜索、分类、常用链接都正常。
2. 点击网易外贸通，工具栏可见，官方登录页加载。
3. 用户自行登录；Prospector 日志不出现密码、Cookie 或页面内容。
4. 打开账号菜单、消息中心、全局搜索和 Modal，原生网页消失；关闭后恢复。
5. 1040x660、最大化、还原、侧栏折叠和 125%/150% 缩放下，网页边界不压住工具栏或侧栏。
6. 点击后退、前进、刷新、主页，状态按钮与实际页面同步。
7. 路由离开后没有隐藏网页层，重新进入页面会重新加载但保留登录会话。
8. 系统浏览器只从目录站点打开，不能通过修改渲染端参数打开任意 URL。
9. 断网、域名错误和证书异常时有错误面板与重试，不白屏。
10. 切换账号、退出登录和应用退出后，当前视图消失；新账号不能复用旧账号的网易会话。

### 不可宣称已验证

不使用用户真实网易账号时，以下只能算未验证：

- 网易外贸通真实登录、扫码、短信验证和登录保持；
- 登录重定向链上的最终域名是否还需要扩充 allowlist；
- 1040x660 下登录后的业务页面是否足够可用；
- 不同中心账号的第三方 Cookie 实际隔离效果；
- 正式安装包、企业代理、杀毒软件和清洁 Windows 环境的兼容性。

## 实施顺序

1. 新建共享目录、类型、URL 和 bounds 策略，先写单元测试。
2. 新建主进程 adapter 和 transport，接入 `contract`、`events`、`desktop-local.ipc` 排除规则；完成 mock Electron 测试。
3. 接入 `index.ts` 的会话注册、窗口生命周期、身份切换、渲染崩溃和退出清理。
4. 新建目录页和浏览器页，接入路由、侧栏、边到边布局和遮挡 hook。
5. 运行 `npm run check`、`npm run test:architecture`、`npm run typecheck`、相关 Vitest、`npm run build`。
6. 启动开发端做桌面冒烟；真实账号登录和重启保持必须由用户账号现场验收。
7. 最后才更新 `docs/IPC契约.md`、`docs/架构基底.md`、`docs/版本记录.md`；版本按新功能升至 `0.75.0-alpha.1`。

## 当前不做

- 线索抓取、DOM 解析、截图、OCR、Cookie 导出和自动翻页。
- 外贸公社、WCA、JCtrans、Freightnet、Facebook、LinkedIn 或 Apify 的站内登录。
- 第三方站点自动登录、SSO 桥接、验证码代理和下载管理。
- 客户、联系人、邮件、线索池、CRM、AI、outbox 或数据库中台。
- 收藏同步、访问历史、使用统计、站点健康巡检和后台目录管理。
- 多标签浏览器、地址栏、任意 URL 输入和浏览器扩展。

## 工程发布门槛

- 开发和内部验证不等待网易提供接口或单独授权，按普通浏览器访问方式实现。
- 真实登录测试确认实际重定向域名，不能使用宽泛通配。
- 真实桌面验收覆盖叠层、缩放、退出和账号切换。
- 当前仓库已有失败测试与本次新增测试分开报告，不能把全量测试的既有红灯说成功能验证失败，也不能把定向测试通过说成可发布。
- 如果以后把该功能对外销售、公开推广，或从人工浏览扩展为自动抓取，再按公司合规流程评估平台条款。

已实现，正式包未发布。

## 实现与验证结果（2026-11-27）

- 侧栏一级“线索”下提供“导航网站”和禁用的“查询器”；`/leads` 重定向 `/leads/navigation`，`/leads/browser/:siteId` 使用 `WebContentsView` 在程序内打开目录网站。
- 同一 Prospector 账号共用一个 `persist:` Chromium browser partition，按 `baseUrl + userId` 哈希隔离；工具栏提供后退、前进、刷新/停止、主页和系统浏览器，不提供地址栏。
- `npm run check`、`npm run typecheck`、`npm run build`、`npm run test:architecture` 通过；定向测试 57+ 项通过。
- 真实 Electron 烟测 12 项通过：网易外贸通登录页实际加载，bounds 误差 0px，账号菜单出现时隐藏视图，退出路由后移除视图。
- 全量测试在实现前为 24 failed，实现后为 22 failed；均为此前既有问题，无新增失败。正式安装包未发布，版本号未调整。
