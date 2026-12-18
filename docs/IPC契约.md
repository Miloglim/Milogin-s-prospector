# IPC 契约

## 2026-12-17 销售 Agent 任务卡

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `ai:salesGuide` | `{ question:string, context?:object, currentTaskId?:string }` | `{ ok:true, data:{ summary:string, tasks:SalesTaskCard[] } }` 或 `{ ok:false, error:string }` | 主进程使用当前中心会话调用 `POST /api/ai/sales/guide`；renderer 不接触中心或 KB Token。 |

中心路由使用当前用户 Bearer 会话，动态调用本人已发布的 `qyn-os-sales` Agent，并从 `assistant.final` 提取严格 JSON。任务卡只返回建议动作，不直接发信、写客户、改商机或创建中心任务；`open_mail` / `open_customer` 仅用于导航。结果限制问题、上下文、证据、报价和动作数量，拒绝秘密字段、非法动作、越界置信度与伪造身份字段。

本通道已在开发端预加载白名单和任务页实际加载。2026-12-17 已重建并重启本机 `55847` 开发中心，`/api/ai/sales/guide` 已在线可达；实测调用已通过中心路由进入 KB，但当前绑定返回 `YQN OS 登录已失效：会话已被顶号或已登出`，需重新连接 YQN OS 后才能完成真实 Agent 任务卡验收。22124 尚未部署本路由。

## 2026-12-16 发信任务按卡片启动

`send:resumeQueue` 接受可选的 `ResumeSendQueueRequest`：`{ campaignId?: string, batchId?: string }`，仍兼容旧的字符串 `batchId`。传入 `campaignId` 时只恢复该任务在当前 `live/test` 账本中的待发组；未传时保留原有按整个账本恢复的兼容行为。任务卡“开始发送”调用时同时把对应 campaign 置为运行，并只提交该任务的 campaignId。

## 2026-12-15 Navigator Partner Key 中心代领

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `POST /api/navigator/partner-key` | 当前中心 `Authorization: Bearer <center access token>` | `{ ok:true, data:{ secret:'nav_sec_…' } }` | 中心先校验当前用户的 Navigator 产品准入，再通过 `PROSPECTOR_NAVIGATOR_URL` 内网调用 Navigator `/api/prospector/partner-key`。密钥只返回当前已认证桌面请求，不写日志、不缓存到中心。 |

Prospector 主进程随后把密文写入 Electron `safeStorage`，查价只调用 Navigator `/api/partner/v1/rates`。Partner API 失败不会回退个人 Navigator OAuth，也不会把失败解释成 0 条运价。桌面端可显式使用受保护的 `NAVIGATOR_API_TOKEN` 或 `NAVIGATOR_TOKEN_FILE` 完成本机只读验收。

## 2026-12-15 助手统一完成与删除

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `assistant:complete` | `{ followupId: string }` 或 `{ messageId: number }` | 最新的 `AssistantReminder[]` 队列 | 本地询价跟进把同一 `inbox_quote_followups` 行置为 `done`；普通邮件项把 `inbox_todo_states` 置为 `done`。渲染端随后按需完成关联的中心任务 |
| `assistant:delete` | `{ messageId?: number, followupId?: string, signature: string }` | 最新的 `AssistantReminder[]` 队列 | 带 `followupId` 时只把该本地跟进置为 `done`，不关闭原邮件；纯邮件项把 `inbox_todo_states` 置为 `done` 并删除标签；所有删除项写 `assistant_queue_dismissals`，30 天内不再出现 |

删除后的队列直接返回，渲染端无需二次拉取；同时失效 `inbox` 和 `inbox-analysis` 缓存，收件箱标签随刷新消失。

## 2026-11-27 线索网站导航内嵌浏览器

新增 `IPC.WEBSITE_BROWSER` 域，共 14 个 invoke 通道。所有通道统一返回 `{ ok: true, data }` 或 `{ ok: false, error: { code, message } }`，不使用旧 `Result` 的 `success` 字段；除 `readContacts` 的固定联系人抽取外，该域不连接中心 HTTP、不读写 CRM。

| 通道 | 入参 | 输出 | 说明 |
|---|---|---|---|
| `websiteBrowser:open` | `{ siteId, bounds: { x, y, width, height } }` | `WebsiteBrowserState` | 同 `siteId` 已有标签就激活，否则新开并激活；超过 `WEBSITE_MAX_TABS` 返回 `TAB_LIMIT`。打开/恢复不得重置渲染层已设置的可见意图 |
| `websiteBrowser:activateTab` | `{ tabId }` | `WebsiteBrowserState` | 切换当前激活标签；非激活视图保留在内存但隐藏 |
| `websiteBrowser:closeTab` | `{ tabId }` | `WebsiteBrowserState` | 关闭指定标签；关闭当前标签时优先激活右侧邻居，没有则左侧；关闭最后一个回到未打开状态 |
| `websiteBrowser:setBounds` | `{ x, y, width, height }` | 规范化后的 bounds | 主进程取整并夹在主窗口内容区内 |
| `websiteBrowser:setVisible` | `{ visible: boolean }` | `{ visible }` | 可见意图的唯一来源；只控制当前激活标签，后续标签打开/激活继续按该意图同步；窗口隐藏或恢复时同步所有视图 |
| `websiteBrowser:command` | `{ command: 'back' \| 'forward' \| 'reload' \| 'home' \| 'stop' }` | `WebsiteBrowserState` | 只接受固定浏览命令，作用于当前激活标签 |
| `websiteBrowser:close` | 无 | `data=undefined` | 路由离开时休眠：隐藏全部视图、停止联系探测并同步落盘，不销毁标签；真正的销毁由 `dispose(true)`、应用退出或 `closeTab` 关闭最后一个标签触发 |
| `websiteBrowser:openExternal` | `{ siteId }` | `data=undefined` | 主进程从目录解析 URL，只把 `https:`、不含 userinfo 的站点交给系统浏览器 |
| `websiteBrowser:readContacts` | `{ siteId }` | `CapturedContactList` | 主进程在当前激活标签执行写死的抽取脚本；只接受 `CAPTURE_SITE_IDS` 内站点，renderer 不能传脚本。错误码 `NOT_SUPPORTED` / `VIEW_NOT_READY` / `CAPTURE_FAILED` |
| `websiteBrowser:startContactWatch` | `{ siteId }` | `data=undefined` | 仅对当前激活标签且 `siteId` 在 `CAPTURE_SITE_IDS` 内生效；每 6 秒读取页面内容签名，换公司后自动重新抽取。切标签停旧启新，同一时刻只保留一个监听 |
| `websiteBrowser:stopContactWatch` | `{ siteId }` | `data=undefined` | 停止当前监听；视图销毁、切标签、身份变化和 dispose 也会主动停止 |
| `websiteBrowser:loginStatus` | `{ siteId }` | `WebsiteLoginCredentialStatus` | 只返回是否已保存、站点主机、账号和更新时间，绝不返回密码；只对 `LOGIN_AUTOFILL_SITE_IDS` 生效 |
| `websiteBrowser:saveLogin` | `{ siteId }` | `WebsiteLoginCredentialStatus` | 主进程在当前激活标签执行固定的登录表单读取脚本，密码只在主进程内转存，不经过 renderer；要求当前主机属于目录站点。未填账号密码返回 `LOGIN_NOT_FOUND`，安全存储不可用返回 `SECURE_STORAGE_UNAVAILABLE` |
| `websiteBrowser:clearLogin` | `{ siteId }` | `WebsiteLoginCredentialStatus` | 删除该中心账号下该站点的本机登录信息；不影响网页 Cookie 会话 |

主进程推送事件 `websiteBrowser:state`，载荷为完整 `WebsiteBrowserState`，不额外套 `{ ok }`。状态包含 `tabs: WebsiteTab[]`（顺序即界面顺序）、`activeTabId`、`maxTabs`，以及当前激活标签的 `siteId`、`loading/ready/failed`、`title`、仅 origin + pathname 的 `displayUrl`、前进/后退可用性、单调递增的 `revision` 和可选的 `blockedHost/message`。不新增事件通道。

主进程还推送 `websiteBrowser:contacts`，载荷为 `{ siteId, capture: CapturedContactList }`。只在页面内容签名变化且探测到邮箱时推送；签名相同、探测为 0 条或上一轮读取未完成时不推。事件必须登记在 `src/main/events.ts` 的 `EVENTS` 白名单。

登录信息保存在 `<userData>/website-login-<identityKey sha256>.enc`，整份 JSON 由 Electron `safeStorage`（Windows 为 DPAPI）加密，按中心身份分文件、按站点分条目。登录页（`did-stop-loading`、单页路由变化）加载后如存在凭据且当前主机属于该站点，主进程执行固定填充脚本；只填空白账号/密码框，不覆盖用户已输入内容、不自动提交。`safeStorage` 不可用或为 `basic_text` 后端时拒绝保存和读取，不落明文。

错误码包括 `UNAUTHORIZED`、`INVALID_INPUT`、`NOT_AVAILABLE`、`INTERNAL`、`INVALID_URL`、`UNSAFE_URL`、`UNKNOWN_SITE`、`BLOCKED`、`NOT_OPEN`、`NAVIGATION_FAILED`、`OPEN_EXTERNAL_FAILED`、`NOT_SUPPORTED`、`VIEW_NOT_READY`、`CAPTURE_FAILED`、`TAB_LIMIT`（文案“最多同时打开 5 个标签页”）。通道必须登记在 `src/main/contract.ts`，事件必须登记在 `src/main/events.ts` 的 `EVENTS` 白名单；`desktop-local.ipc.ts` 必须排除 `WEBSITE_BROWSER`，避免锁定资料阶段用失败处理器覆盖真实通道。

## 2026-11-24 样例邮件（临时，无 IPC）

不新增任何 IPC 或页面入口。普通版本内置，但只有白名单账号 `daisy_chend@yqn.com` 登录后由主进程后台一次性上传最多 1000 封未传邮件（每批 100 封、单封正文 64 KB、单包 20 MB），完成后在 `sample-mail-sync.json` 写 `done=true`，不再执行；其他账号跳过。中心接口为 `POST /api/crm/sample-mail/upload`（另有只读列表/下载/删除供人工取回）；每个账号保留最近 10 包，30 天过期。

## 2026-11-18 收件箱左栏汇总

| 通道 | 入参 | 输出 | 说明 |
|---|---|---|---|
| `inbox:summary` | `InboxSummaryRequest { accountId?, startAt?, endAt? }` | `InboxSummary` | 只读汇总全部邮件、未读、分类、日期、账号、文件夹、置顶和会话级指标；不受当前分类或搜索影响 |

`InboxSummary` 同时返回 `allTotal` 作为「全部账号」总数；`conversations` 只含每个会话的最新邮件，并沿用 `_analysis`、`_todoState`、`_conversationState` 和中心联系人链接。左栏计数、日历和账号总数读取该通道，邮件列表仍使用 `inbox:list` 的游标分页；汇总只读当前账号本地 SQLite，不写入中心或邮件事实。

## 2026-11-18 客户状态命令

| 通道 | 入参 | HTTP 路由 | 返回/边界 |
|---|---|---|---|
| `online:customer-status` | `customerId` | `GET /api/crm/customer-status/:customerId` | `CustomerStatusView`，包含当前投影和最多 50 条状态事件 |
| `online:customer-status-correct` | `{ customerId, contactId?, expectedVersion, status, reason, idempotencyKey }` | `POST /api/crm/customer-status/:customerId/correct` | `CustomerStatusState`；必须填写原因，成功后锁定自动来源 |
| `online:customer-status-resume` | `{ customerId, expectedVersion, idempotencyKey }` | `POST /api/crm/customer-status/:customerId/resume-ai` | `CustomerStatusState`；解除人工锁定并记录 `ai_resume` |

三个通道都返回统一 `Result`。`expectedVersion` 使用当前投影版本；无投影首次纠正传 `0`。人工锁定只阻止 `ai/system/import` 自动覆盖，不隐藏历史事件，也不删除邮件、商机或销售 Case。

## 2026-11-18 助理提醒整理（本地 IPC）

- `assistant:snapshot`：返回当前提醒、整理设置、上次完整整理时间、AI 是否可用和是否到期；不触发模型调用。
- `assistant:queue`：返回任务工作台的全量源队列，不调用模型、不受“最多 4 条”限制；顺序为报价、到期的本地询价跟进、需回复邮件、收件箱待办、中心到期待办、停滞跟进，每项带 `kind/facts`。同一封邮件只保留一条队列行（按 `messageId` 去重，越接近具体后续动作越优先）；收件箱待办与左侧「待办」使用同一准入规则，`my_role=cc`、同域内部邮件和已处理项不计入，`priority`、置信度和 `requiresAction` 不参与准入。
- `assistant:run`：参数 `force?: boolean`。未到期且非强制时不调用模型；到期后汇总本地待回复邮件、今天到期待办、待确认报价和停滞线索，最多选 3 条。模型不可用或返回不可解析时退回规则排序，不影响提醒展示。
- `assistant:dismiss`：按 `reminderId` 忽略一条提醒，72 小时内同一签名不再重新出现。
- `assistant:settingsUpdate`：更新启用开关、模型整理间隔（5–1440 分钟，界面提供 30/60/120/240）、四类提醒来源和系统通知开关。
- 主进程推送 `assistant:updated` 全量快照；除运行、忽略和设置变化外，收件、邮件分析、待办及中心任务/报价/Case 写入也会经 `assistant-bus` 去抖后触发刷新。通道必须同时存在于 `src/main/events.ts` 白名单，否则渲染端订阅会被拒绝。
- 新增主进程推送 `assistant:openTarget`：点击系统通知后把目标字符串交给渲染端，复用现有 `inbox:<id>` / `customers:<customerId>:<contactId>` 深链。系统通知发送前按 `assistant_notification_delivery` 去重，一批新增事项只显示最优先一条并注明其余数量。
- 来源事件刷新先使用规则候选，模型只按设置的间隔或手动强制运行参与改写；渲染端 60 秒 snapshot 仅作漏事件和离线恢复兜底。

## 2026-11-16 团队负责人字段与顺序

`online:team-monitoring` 返回的 `TeamMonitoringMemberSummary` 新增 `role: 'leader' | 'member'`。中心成员聚合同时包含负责人和普通成员；成员查询先按负责人优先，再按最近活动、姓名和账号 ID 排序。团队画布、组织视角、工作视角和团队分析共同消费 `compareTeamMemberOrder` / `orderTeamMembers`，负责人必须稳定出现在账号列表第一位。

本变化只扩展现有团队分析返回字段，不新增 IPC、HTTP 路由、数据库表或写权限。用户可见的“群主”和团队内“主管”角色文案统一为“负责人”；持久化角色值仍为 `leader`。

## 2026-11-16 团队页面导航查询

团队路由 `#/team` 新增本地导航查询参数 `section`，用于侧栏团队内嵌子菜单与页面状态同步。合法值由 `src/shared/team-workspace.ts` 的 `TEAM_SECTIONS` 单一来源定义：

| section | 页面 |
|---|---|
| `workspace` | 我的 |
| `overview` | 团队 |
| `monitoring` | 团队管理（团队分析页） |
| `team` | 团队详情（由团队分析页按钮进入） |
| `performance` | 绩效 |
| `setup` | 创建 / 加入 |

`teamSectionSearch` 只保留合法值，未知值从路由搜索参数中剔除。侧栏菜单、`TeamWorkspace` 和路由校验共同消费该契约；不在组件里另写字符串白名单。该查询只控制本地页面，不改变 IPC、HTTP、权限或持久化数据。

## 2026-11-13 团队一对一私聊

团队协作新增成员私聊，不提供团队群聊。三个通道统一返回 `Result`，团队、成员、消息正文和分页上限由服务层再次校验：

| 通道 | 输入 | HTTP 路由 | 输出/边界 |
|---|---|---|---|
| `online:team-conversations` | `{ teamId, limit }` | `GET /api/crm/team-conversations?teamId&limit` | `TeamDirectConversationPage`；返回对端、最后消息、`lastMessageId`、`lastReadAt`、`unreadCount` 和 `presence`，由当前账号视角计算 |
| `online:team-messages` | `{ teamId, memberUserId, limit, beforeMessageId? }` | `GET /api/crm/team-messages?teamId&memberUserId&limit&beforeMessageId` | `TeamDirectMessagePage`；只返回一对一会话，按 `created_at+message_id` 游标向更早分页，返回 `hasMore/nextCursor`，GET 不修改已读状态 |
| `online:team-message-send` | `TeamDirectMessageSend` | `POST /api/crm/team-messages` | 支持 `text/attachment/email_ref`；`email_ref` 只接收主题、发件人、收件人、时间和摘要快照，不接收完整邮件正文或附件 |
| `online:team-message-read` | `TeamMessageReadCommand` | `POST /api/crm/team-messages/read` | `TeamMessageReadReceipt`；显式标记到指定消息已读，返回 `lastReadAt/unreadCount` |
| `online:team-message-unread` | `TeamMessageUnreadCommand` | `POST /api/crm/team-messages/unread` | `TeamMessageReadReceipt`；把指定消息重新标为未读，游标回退到它之前 |
| `online:team-file-upload` | `TeamFileUpload` | `POST /api/crm/team-files` | `TeamFileMeta`；单文件 8 MiB 内，中心鉴权、MIME 白名单、SHA-256 去重 |
| `online:team-file-open` | `fileId` | `GET /api/crm/team-files/:fileId` | 主进程下载到临时目录并打开系统默认程序；不向 renderer 暴露服务器路径 |
| `online:team-archive` | `TeamConversationArchiveInput` | `POST /api/crm/team-conversations/archive` | 读取双方聊天记录，按时间范围生成 gzip JSONL 归档文件；返回 `TeamArchiveMeta`，不改写消息事实 |
| `online:team-events-start` | 无 | `GET /api/crm/team-events` | 主进程建立单条 SSE，推送 `message.created/read/unread` 轻量事件；断线由 renderer 回退到可见轮询 |
| `online:team-events-stop` | 无 | 无 | 关闭当前团队事件连接，不改变消息事实 |
| `online:team-presence` | `{ teamId, memberUserId }` | `POST /api/crm/team-presence` | `TeamPresenceView`；返回 `online/unread/offline`、最近在线时间和本会话是否有未读消息。客户端 `online:status` 轮询刷新当前账号在线心跳。 |
| `online:team-message-send` | `{ teamId, recipientUserId, body, idempotencyKey }` | `POST /api/crm/team-messages` | `TeamDirectMessage`；正文最多 2000 字符，`operation_key` 幂等重放，不提供群聊广播 |

运营管理员和超级管理员可从组织树向任意团队成员发起私聊；普通成员可与同团队成员私聊。管理员通常不属于销售团队名册，因此成员只能基于已有的一对一会话回复这类管理账号；服务端同时校验团队成员关系、管理身份和历史会话，不能借私聊向任意管理员发送新消息。界面每 5 秒仅在团队页可见时刷新会话与当前对话，发送成功后立即刷新，不等待用户再次交互。

## 2026-11-13 分配查询统一状态

`ContactAssignmentQuery.status` 与 `ContactAssignmentGroupQuery.status` 扩展为六个生命周期状态或 `all`。`online:assignment-groups` 使用 `status=all` 一次返回包含待接受、已接受、已拒绝、已撤回、已过期和转交待确认的分配组；每个组仍返回各状态计数。`online:assignment-list` 保留同一契约，使用 `requestId/groupId` 定位时继续返回记录当前状态，不受历史通知中的旧状态限制。

分配界面不再用生命周期状态页签拆分多套页面；状态只在组和联系人条目上展示。该变化只扩展现有查询值，不新增 IPC 通道或写接口。

## 2026-11-12 收件箱置顶与文件夹

收件箱把用户可见的“标签”统一改为“文件夹”，内部继续复用本地标签关联，避免两套数据重复。新增通道统一返回 `{ success, data?, error? }`：

| 通道 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `inbox:folderSuggest` | `InboxFolderSuggestionRequest` | `{ created: number }` | 保存按公司名称聚合出的 AI 建议文件夹；同建议幂等，用户删除后会记录忽略项 |
| `inbox:folderConfirm` | `InboxFolderConfirmRequest` | `{ labelId, assigned }` | 将 AI 建议转为正式文件夹，并把候补邮件写入文件夹关联 |
| `inbox:pinMessage` | `InboxPinMessageRequest` | `{ pinned: boolean }` | 置顶或取消置顶一封本地邮件 |
| `inbox:setReadState` | `InboxReadStateRequest` | `{ updated: number }` | 批量设置本地已读/未读；标为已读会继续写 IMAP Seen outbox，标为未读只改本地界面状态 |

`inbox:labels` 的 `InboxLabel` 新增可选 `source=user|ai`、`status=active|suggested` 和 `candidateCount`。建议文件夹只在本地保存，确认前不会写入普通文件夹关系；`inbox:list` 的邮件附加字段新增 `_pinned`。这些通道只写当前账号 SQLite，不修改中心 CRM、邮件分类、已读状态或联系人标签。

## 2026-11-12 任务列表仅本人过滤

`TaskQuery` 增加可选 `mine?: boolean`，经 `online:task-list` 转成 `GET /api/crm/tasks?...&mine=true|false`。`mine=true` 只能在账号原有可见范围内进一步筛选当前负责人，不能扩大授权；非法值返回 `INVALID_INPUT`。个人工作台固定使用 `mine=true`，管理页原有任务读取不传该字段。

当前中心未加载此参数时，桌面端会收到 `INVALID_INPUT` 并临时降级为单页 100 条读取后按 `responsibleUserId` 客户端过滤；这条兼容路径只用于中心升级过渡，不能替代服务端范围裁剪。

## 2026-11-12 联系人团队可见

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `online:contact-share-team` | `ContactTeamShareCreate { contactId, customerId, expectedVersion, idempotencyKey }` | `ContactTeamShareReceipt` | 当前联系负责人一次性为本团队有效销售建立只读共享；重复请求幂等 |

服务端路由为 `POST /api/crm/contact-shares/team`。团队可见不会授予编辑、跟进或改阶段能力；逐人共享继续使用 `online:contact-share-create/decide/update`。两者都返回统一 `Result`，共享事件写入中心 outbox。

## 2026-11-09 个人收件 AI 分析

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `inbox:analysisStatus` | 无 | `InboxAnalysisStatus` | 返回本地分析开关、待处理、完成、失败数量；只读 |
| `inbox:analysisRun` | `messageId?: number` | `{ queued: number }` | 不传时回填最近 200 封；传单封时重试该邮件；只写本机 SQLite |
| `inbox:analysisUpdated` | 推送 `{ messageId }` | 无 | 分析落库后通知收件箱刷新；批量结果按 500ms 合并推送，不逐封触发全列表刷新 |

`inbox:list` 的本地分析附加字段为 `_analysis: InboxAnalysisView | null`。分析结果不改变中心联系人、线索归属、任务或发件队列；个人邮件分析不调用中心邮件分析接口。

`inbox:analysisUpdated` 已登记在 `src/main/events.ts` 的统一 `EVENTS`，由 preload 白名单自动放行；业务模块不能只用独立事件常量声明主进程推送。

## 2026-11-09 换机数据连续性（0.72.0-alpha.1 工作区）

换机相关通道统一返回当前在线契约的 `{ ok, data?, error? }`。Handoff token、登录密码和 refresh token 不进入日志或普通页面状态；renderer 只持有 handoff token 和公开的换机状态。

| IPC | 输入 | 输出 | 服务端路由 |
|---|---|---|---|
| `online:handoff-begin` | `OnlineHandoffBegin { baseUrl,email,password,remember,autoLogin?,requestKey }` | `OnlineHandoffBeginResult { handoffToken,state }` | `POST /api/auth/desktop/handoff/begin` |
| `online:handoff-status` | `{ handoffToken }` | `DeviceHandoffState` | `POST /api/auth/desktop/handoff/status` |
| `online:handoff-complete` | `{ handoffToken,remember,autoLogin? }` | `Identity` | `POST /api/auth/desktop/handoff/complete` |
| `online:handoff-takeover` | `{ handoffToken,reason,remember,autoLogin? }` | `Identity` | `POST /api/auth/desktop/handoff/takeover` |
| `online:handoff-cancel` | `{ handoffToken }` | `void` | `POST /api/auth/desktop/handoff/cancel` |

主进程内部还使用 `POST /api/auth/desktop/handoff/pending` 查询旧电脑待处理请求，使用 `POST /api/auth/desktop/handoff/prepare` 上报盘点摘要；这两个路由不开放 renderer IPC。旧电脑在有窗口可见时通过既有 `online:status` 轮询发现请求，随后暂停自动发送和后台任务、补传客户数据并上报摘要。请求结束、取消或失效后恢复后台工作。

`DeviceHandoffState.status` 为 `waiting_old_device / ready / blocked / completed / cancelled / expired`。普通完成只接受 `ready`；`blocked` 或等待超时只能由用户明确选择“旧电脑不可用，继续接管”后调用 takeover，且中心记录原因与审计。新登录流程不得恢复 `replaceActiveDevice:true` 的直接替换路径。

## 2026-11-06 收件箱自定义标签

新增本地收件箱标签通道，统一返回 `{ success, data?, error? }`：

| 通道 | 输入 | 输出 |
|---|---|---|
| `inbox:labels` | 无 | `InboxLabel[]`，包含标签 ID、名称、颜色、邮件数和时间戳 |
| `inbox:labelSave` | `InboxLabelSaveRequest` | 新建或更新后的 `InboxLabel` |
| `inbox:labelDelete` | `InboxLabelDeleteRequest` | `{ deleted: boolean }` |
| `inbox:messageLabels` | `InboxMessageLabelsRequest` | 保存后的 `{ labelIds: number[] }` |
| `inbox:functionalFolders` | 无 | `InboxFunctionalFolder[]`：只含查询定义、分组方式、排序和时间戳 |
| `inbox:functionalFolderSave` | `InboxFunctionalFolderSaveRequest` | 新建或更新后的功能文件夹定义 |
| `inbox:functionalFolderDelete` | `InboxFunctionalFolderDeleteRequest` | `{ deleted: boolean }` |

功能文件夹不写 `inbox_message_labels`，不保存邮件成员索引；`conditions`、`matchMode`、`groupBy` 只定义实时查询。默认提供“待回复 / 异常 / 今天到期 / 报价中”，其判断复用收件箱分析和待办状态。按邮箱地址聚合只改变展示分组，不复制邮件或建立静态目录。

写请求必须携带 `idempotencyKey`。`inbox:list` 的邮件附加字段新增 `_labelIds: number[]`；标签只用于本地邮件分类，不修改联系人标签、邮件分类、已读状态或中心 CRM 事实。

新增本地内联待办状态通道，统一返回 `{ success, data?, error? }`：

| 通道 | 输入 | 输出 |
|---|---|---|
| `inbox:todoState` | `InboxTodoStateRequest`：`messageId`、`state=open/done`、`idempotencyKey` | `InboxTodoStateResult`：`messageId`、`state`、`changed` |
| `inbox:todoStateBatch` | `InboxTodoBatchRequest`：`messageIds`、`state=open/done`、`idempotencyKey` | `InboxTodoBatchResult`：`messageIds`、`updated`、`state` |
| `inbox:taskRef` | `messageId: number` | `{ customerId, contactId, messageKey, messageKeys?, threadKey, title }` | 解析该本地邮件对应的中心联系人、全部关联 message key 和跟进任务标题；首页完成/删除邮件待办时用它在主进程之外关闭中心任务。未匹配中心联系人返回失败，不伪造任务 |

## 2026-12-04 线索编排

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `leadPlan:get` | 无 | `LeadPlan` | 只读当前中心身份可开发的联系人镜像，按客户已回复、任务逾期、从未触达、跟进停滞、阶段推进五组返回；不读取公海或候选库。每项含中心 contact/customer 引用，供页面创建任务或进发送中心 |
| `leadPlan:draft` | `{ refs: {contactId,customerId}[] }` | `LeadPlanDraft`：`subject/body/language/sampleCount` | 对当前授权联系人生成一封可复用首次开发信模板，保留 `{{company}}/{{firstName}}/{{country}}`；只生成文本，不发送。refs 最多 50，联系人必须仍在当前授权镜像内 |

`leadPlan:get` 内部读取中心 `GET /api/crm/tasks/open-customers` 获取当前账号全部开放任务客户集合，用于排除已安排线索；旧中心无此路由时回退最多 500 条任务分页。
| `inbox:conversationStateBatch` | `InboxConversationStateBatchRequest`：`messageIds`、`state=todo/needs_reply/waiting_other/important/null`、`idempotencyKey` | `InboxConversationStateBatchResult`：`messageIds`、`updated`、`state` |
| `inbox:messageLabelsBatch` | `InboxMessagesLabelsBatchRequest`：`messageIds`、`labelIds`、`idempotencyKey` | `{ messageIds, updated, labelIds }` |
| `inbox:pinMessageBatch` | `InboxMessagesPinBatchRequest`：`messageIds`、`pinned`、`idempotencyKey` | `{ messageIds, updated, pinned }` |

`inbox:list` 的邮件附加字段新增 `_todoState: 'open'|'done'|null` 和会话级 `_conversationState: 'todo'|'needs_reply'|'waiting_other'|'important'|null`。会话状态按“联系人邮箱+规范化主题”保存，只挂在该会话最新邮件；拖拽写入的四种分类优先于 AI 派生判断，`null` 表示清除手动分类。`inbox:conversationStateBatch`、`inbox:messageLabelsBatch` 和 `inbox:pinMessageBatch` 去重后最多接收 5000 个邮件 ID，renderer 按 200 封分片调用，每个主进程请求在一个本地 SQLite 事务内写入。文件夹批量写入保留既有“移动到文件夹”语义，AI 建议文件夹 (`status=suggested`) 不可作为目标。待办状态与 `isRead` 独立；`done` 会让邮件同时退出待办队列和派生“待回复”文件夹，但仍保留在全部邮件、不删除邮件、不修改 AI 分析，也不修改中心 CRM 事实。`open` 表示用户手动把邮件加入待办，不需要 AI 分析、业务分类、置信度或 `requiresAction`；它只影响待办，待回复仍要求 AI 分析为 `ready`、`requiresAction=true` 且状态不是 `done`。重复批次请求使用幂等键或最终状态合并，不重复改写；renderer 先乐观更新当前 inbox 缓存，失败回滚，成功后失效刷新事实源。

拖到文件夹区空白处时复用 `inbox:functionalFolderSave` 创建功能文件夹：联系人类文件夹使用 `senderEmail` 条件显示该联系人的全部邮件；会话增量文件夹使用 `conversationKey` 与 `receivedAfter` 条件，只显示创建时点之后的新邮件。功能文件夹不写 `inbox_message_labels`，不会复制或搬移邮件。

## 2026-11-03 联系人导入大文件与稀疏 Excel（0.71.0-alpha.16）

`online:preview` 的 `ImportFileContent` 形状不变，但不再设置 10 MiB 文件字节上限；CSV/XLS/XLSX 内容仍只在主进程解析，返回原 `ImportPreview`。单表预览最多 100000 行。Base64 上传必须使用线性字符校验，不能对多兆字节字符串应用重复分组正则。解析只遍历工作表真实非空单元格，不使用可能包含巨大空白矩形的 `!ref.e.c` 推导有效列；表头取第一个非空行，表头范围外的孤立单元格忽略，表头为空但有数据的列以 `未命名列N` 返回。

进入联系人预览时，多邮箱单元格取首个有效地址，其余地址随原始行进入备注；同一公司在后续行留空时，公司、国家、客户类型、业务类型和网站续接当前公司，遇到新公司值立即重置。货代等业务同义词归一到代理/直客，原始值写入备注。`online:import` 请求形状不变。

同名公司按公司名和国家共同区分；无联系人身份的行在 renderer 本地标记为跳过，中心请求不再包含这些行。预览删除同样只传递本地跳过索引，不新增 IPC 或 HTTP 字段。

`online:import` 返回无候选的 `restricted_conflict` 时，客户端将对应行计为跳过并继续处理回执中的其他行；只有有候选、可进入冲突处理的回执才打开冲突抽屉。该行为不扩大权限，也不修改受限记录归属。

`online:import` 不改请求结构，继续按既有中心契约把预览行拆成每批最多 200 行、约 1 MiB 的请求，并复用原批次幂等键。取消文件大小限制不改变冲突处理、字段校验、权限或失败回执。

`online:import` 回执行增加可选 `overlapCount`：跨范围命中同邮箱或同公司国家时仍返回 `created`，同时记录重叠并由客户端提示数量。通知 feed 新增事件 `crm.deal.overlap_detected`，只在 `closed_won` 后发给其他范围负责人；不新增导入 IPC/HTTP 路由。

## 2026-10-30 团队解散

`online:team-dissolve` 接收 `teamId + { expectedVersion, idempotencyKey }`，对应 `POST /api/crm/teams/:teamId/dissolve`。服务端只允许公司根之外的 primary leader、运营管理员或超级管理员执行；有活动下级时返回冲突，要求先移动或解散下级。未知传输结果必须复用同一个幂等键，成功后返回新的 `TeamContext`。

`TeamSnapshot.canDissolve` 由服务端派生。负责人入口只在 `canDissolve=true` 时显示危险确认；普通成员或非 primary leader 不显示操作。解散不会删除联系人、当前归属或来源组织快照，只结束组织关系并保留审计。

## 2026-10-30 邮件首次同步状态（0.69.0 工作区）

| IPC | 输入 | 返回 | 边界 |
|---|---|---|---|
| `inbox:syncState` | 无 | `InboxSyncSnapshot` | 只读当前活跃收信账号的本地同步窗口、累计扫描/新增/匹配、剩余数、首次完成时间和错误；允许离线读取本机状态 |
| `inbox:syncHistory` | `InboxHistoryRequest { accountId?, months? }` | `Result<InboxMessageRow[]>` | 仅在对应账号完成首次同步后开放；`months` 限 1-12，默认 3，按当前最早窗口继续向更早时间推进；仍需联网 |

`inbox:fetchProgress` 增加可选 `processedCount`、`requiredCount`、`currentSubject`。新字段表示整个首次同步目标中的累计已处理量和总量；原 `scanned/total` 继续表示当前 500 封单批进度，不能拿它冒充整个同步任务。关闭进度弹窗不取消后台同步。

## 2026-10-30 CRM 核心 CP1-CP7 通道（工作区实现，未部署验收）

本节以 `src/shared/online-crm.ts`、`server/core/*` 和 `server/transport/*-http.ts` 的当前代码为准。所有通道仍只返回 `Result<T>`；主进程只转发公开 DTO，Bearer token 不出 renderer。写操作必须在未知传输结果后复用同一个 `idempotencyKey`，服务端以操作者、动作和幂等键重放首次回执。

### 组织与团队

| IPC | 主要输入 | HTTP | 事实边界 |
|---|---|---|---|
| `online:team-context` | 无 | `GET /api/crm/team-context` | canonical 公司树、当前团队摘要、可管理团队、邀请 |
| `online:team-detail` | `teamId` | `GET /api/crm/teams/:teamId` | 按服务端可见范围裁剪成员；普通销售只拿本人成员行 |
| `online:team-candidates` | `search,limit,offset,role?,unitType?,purpose?` | `GET /api/crm/team-invite-candidates` | 负责人/成员候选按数据库角色和现有关系过滤；`purpose=create` 仅用于尚未加入销售团队的创建者搜索首批成员，普通邀请不得使用该用途绕过负责人权限 |
| `online:team-create` | `{name,parentTeamId,unitType?,leaderUserId?,inviteeUserIds,idempotencyKey}` | `POST /api/crm/teams` | `company/operations_group/sales_team`；管理角色必须显式给有效负责人 |
| `online:team-invite` | `teamId,{userIds,idempotencyKey}` | `POST /api/crm/teams/:teamId/invitations` | 邀请有 7 天到期；撤回保留历史 |
| `online:team-invitation-accept` / `decline` / `cancel` | `invitationId,{expectedVersion,idempotencyKey}` | `POST /api/crm/team-invitations/:id/{accept,decline,cancel}` | 迟到操作被拒绝；按钮只信服务端 `canAccept/canDecline/canCancel` |
| `online:team-move` | `teamId,{parentTeamId,expectedVersion,idempotencyKey}` | `POST /api/crm/teams/:teamId/move` | 运营组在公司根下、销售团队为叶子；循环和跨类型父节点拒绝 |
| `online:team-leader` | `teamId,{leaderUserId,expectedVersion,idempotencyKey}` | `POST /api/crm/teams/:teamId/leader` | 每个单元最多一个 primary leader；同一负责人可管理多个团队 |
| `online:team-member` | `teamId,{userId,action:add/remove,expectedVersion,idempotencyKey}` | `POST /api/crm/teams/:teamId/members` | 普通成员全公司最多一个团队；成员不能同时是其他团队负责人 |
| `online:team-group-save` / `team-group-delete` | 组名、成员、版本、幂等键 | `POST /api/crm/teams/:teamId/groups[/:groupId/delete]` | 仅展示分组，不改变归属、监督或数据权限 |

普通销售可看到当前团队完整在职成员并用于协作，但不能枚举其他团队或执行管理动作；负责人只看到所管理团队；运营管理员共享运营组织治理；超级管理员看公司全树但不成为组织成员。`TeamSnapshot.memberCount` 是完整人数，服务端裁剪后的 `members` 不代表团队规模。已有跨团队管理私聊通过 `online:team-conversations` 单独投影，不把管理员伪装成销售团队成员。

### 分配与监督

| IPC | HTTP | 说明 |
|---|---|---|
| `online:assignment-list` / `assignment-groups` | `GET /api/crm/contact-assignments[/groups]` | 六状态或 `all`，支持请求或组定位 |
| `online:assignment-create` | `POST /api/crm/contact-assignments` | `ContactAssignmentCreate` 不含任意通知人；服务端从 canonical 直属关系派生接收人和主管 |
| `online:assignment-accept` / `reject` / `cancel` | `POST /api/crm/contact-assignments/:requestId/{action}` | `expectedVersion + idempotencyKey`；接受后写 ownership 历史 |
| `online:assignment-transfer` | `POST /api/crm/contact-assignments/:requestId/transfer` | 原负责人立即失去写权，新接收人接受前保持 `pending_transfer` |
| `online:assignment-expire` | `POST /api/crm/contact-assignments/expire` | 运营管理员专用有界批量扫描；后台也有 30 秒不可重入调度器 |
| `online:assignment-group-accept` / `reject` / `cancel` | `POST /api/crm/contact-assignments/groups/:groupId/{action}` | 组级决定只处理 pending 成员并保持事务原子性 |
| `online:contact-monitor-detail` | `GET /api/crm/contact-monitor/:contactId?customerId=...` | 直属主管专用只读监督 DTO；每次读取写审计，不能编辑、跟进、发信或导出 |

### 统一入口、邮件与关注项

| IPC | HTTP | 说明 |
|---|---|---|
| `online:lead-ingress-decision` | `GET /api/crm/lead-ingress/decision?source=...&idempotencyKey=...` | 读取同一次导入/创建的冲突裁决和最小候选 |
| `online:lead-ingress-resolve` | `POST /api/crm/lead-ingress/resolve` | 只允许 `create_new/attach_company/restore`；邮箱精确冲突先阻断，域名/公司名候选人工决定 |
| `online:contact-mail-analysis` | `GET /api/crm/contact-mail-analyses` | 读取当前分析和可选历史；输入邮件定位键，不接受正文 |
| `online:contact-mail-analysis-ai` / `correct` | `POST /api/crm/contact-mail-analyses/{ai,correct}` | AI 与人工共用追加式分析；人工永久优先，迟到 AI 只进历史 |
| `online:contact-mail-analysis-queue` | 主进程内部队列 | 可选 AI 提供方、超时、重试和稳定幂等键；未配置时默认关闭且不影响规则分析 |
| `online:team-attention-list` / `create` | `GET/POST /api/crm/team-attention` | 成员看本人，负责人看直属成员，运营/超管只读监督；原因、优先级和状态由服务端校验 |
| `online:team-attention-acknowledge` / `dismiss` / `resolve` | `POST /api/crm/team-attention/:itemId/{action}` | 成员完成必须给结果；负责人可确认/驳回；服务端返回 `can*` |

内部、供应商、通知、垃圾邮件和无关邮件不改联系状态、不建客户待办、不进绩效。行动建议与业务标签分离；硬规则或人工确认才进入待办，同一负责人、联系人、线程、动作只保留一个未完成任务。

### 监控与绩效

| IPC | HTTP | 说明 |
|---|---|---|
| `online:team-monitoring` | `GET /api/crm/team-monitoring?teamId&memberUserId&limit&offset&unitLimit&unitOffset` | 负责人看所管子树；运营看全部运营池；超管看全局；普通销售拒绝 |
| `online:team-monitoring-member` | `GET /api/crm/team-monitoring/members/:memberUserId` | 分页读取成员近期动作、关注项、邮件摘要和最多 4 条客户跟进；客户跟进带 `customerId/contactId`，只读打开客户摘要 |
| `online:team-monitoring-contact` | `GET /api/crm/team-monitoring/contacts/:contactId?customerId=...` | 先写监控审计再返回联系人摘要 |
| `online:team-monitoring-mail` | `GET /api/crm/team-monitoring/mail/:eventId?contactId=...&customerId=...` | 只返回结构化邮件摘要和信号，不返回正文/附件 |
| `online:sales-performance` | `GET /api/crm/sales-performance` | 实时查询首动作、有效回复、成交耗时、复购等分位指标；初期仅管理员、超管可读，销售本人和销售负责人返回无权限 |
| `online:sales-performance-grades` | `GET /api/crm/sales-performance/customer-grades` | A/B/C 为查询派生；销售只看本人，负责人看团队子树，运营看运营来源，超管看全局 |
| `online:sales-performance-grade-set` / `clear` | `POST/DELETE /api/crm/sales-performance/customer-grades/:customerId/override` | 人工覆盖单独存原因、版本和追加审计；销售不能覆盖等级 |

当前监控概览没有文本搜索参数，不能在 renderer 只过滤当前页冒充服务端搜索。绩效视图嵌入团队页，初期只对管理员及以上显示；客户分级继续嵌在联系人详情，销售只读本人范围。

## 2026-10-29 Prospector 单活跃设备（0.67.0）

`online:login` 的 renderer 输入 `OnlineLogin` 新增可选 `replaceActiveDevice:boolean`。设备产品、持久设备 ID、设备名、平台和应用版本由主进程补入中心登录请求，不进入 renderer，也不写日志。首次换机返回统一错误 `DEVICE_REPLACEMENT_REQUIRED`；用户点击“退出原电脑并登录”后，同一 `online:login` 再携带 `replaceActiveDevice:true`。成功数据仍是 `Identity`，不新增 IPC 通道。

`online:status`/`online:restore` 遇到已替换会话返回 `DEVICE_REPLACED`，IdentityContext 清空公开身份、查询缓存和本地工作区。批量发送在 SMTP 前复用主进程内部设备检查；本节点未新增 renderer 可调用的设备或会话管理通道。完整流程见 [单活跃设备交付](desktop-single-device-delivery-20261029.md)。

## 2026-10-29 团队关系与邀请

`ONLINE_CHANNELS` 新增 13 项，均返回统一 `Result<T>`，桌面 preload 白名单与 `IPC.ONLINE` 自动同源：

| IPC | 输入 | 输出 | HTTP |
|---|---|---|---|
| `online:team-context` | 无 | `TeamContext` | `GET /api/crm/team-context` |
| `online:team-detail` | `teamId` | `TeamDetail` | `GET /api/crm/teams/:teamId` |
| `online:team-candidates` | `TeamMemberCandidateQuery` | `TeamMemberCandidatePage` | `GET /api/crm/team-invite-candidates` |
| `online:team-create` | `TeamCreateInput {name,parentTeamId,unitType?,leaderUserId?,inviteeUserIds,idempotencyKey}` | `TeamCreateReceipt {teamId,context}` | `POST /api/crm/teams` |
| `online:team-invite` | `teamId`, `TeamInviteInput` | `TeamContext` | `POST /api/crm/teams/:teamId/invitations` |
| `online:team-invitation-accept` | `invitationId`, `TeamInvitationDecision` | `TeamContext` | `POST /api/crm/team-invitations/:id/accept` |
| `online:team-invitation-decline` | `invitationId`, `TeamInvitationDecision` | `TeamContext` | `POST /api/crm/team-invitations/:id/decline` |
| `online:team-invitation-cancel` | `invitationId`, `TeamInvitationDecision` | `TeamContext` | `POST /api/crm/team-invitations/:id/cancel` |
| `online:team-move` | `teamId`, `TeamMoveInput {parentTeamId,expectedVersion,idempotencyKey}` | `TeamContext` | `POST /api/crm/teams/:teamId/move` |
| `online:team-leader` | `teamId`, `TeamLeaderInput {leaderUserId,expectedVersion,idempotencyKey}` | `TeamContext` | `POST /api/crm/teams/:teamId/leader` |
| `online:team-member` | `teamId`, `TeamMemberAdjustmentInput {userId,action:'add'|'remove'|'leave',expectedVersion,idempotencyKey}` | `TeamContext` | `POST /api/crm/teams/:teamId/members` |
| `online:team-group-save` | `teamId`, `TeamMemberGroupInput {groupId,name,memberIds,expectedVersion,idempotencyKey}` | `TeamContext` | `POST /api/crm/teams/:teamId/groups` |
| `online:team-group-delete` | `teamId`, `groupId`, `TeamMemberGroupDeleteInput {groupId,expectedVersion,idempotencyKey}` | `TeamContext` | `POST /api/crm/teams/:teamId/groups/:groupId/delete` |

`TeamSnapshot.memberCount` 是服务端派生的完整人数；本团队成员可读取本团队完整名册，但不能枚举其他团队。`add` 只发送待接受邀请，不能直接写成员关系；`remove` 仅负责人或管理角色可用；`leave` 仅普通成员退出自己，负责人必须先转交负责人或解散团队。`TeamMemberGroup.version` 可用于后续更新和删除。负责人可管理多个销售团队，普通成员只能属于一个叶子团队；邀请的 `canCancel` 只对当前主负责人、组织管理员或超级管理员为真，取消保留历史状态。未知结果重试必须复用同一 `idempotencyKey`，相同请求会重放首次缓存结果。完整字段、权限和数据库表见 [团队中心交付](team-foundation-delivery-20261029.md)。

## 2026-10-27 消息留档、联系人分组与分配组

`online:contact-groups`：`CenterContactGroupQuery {dimension,scope,search,limit,offset}` → `Result<CenterContactGroupPage>`，对应 `GET /api/crm/contact-groups`。`online:contact-list` 的 `CenterContactQuery` 增加可选且成对的 `groupDimension/groupKey`，用于一级卡片进入原联系人表。

`online:assignment-groups`：`ContactAssignmentGroupQuery` → `Result<ContactAssignmentGroupPage>`，对应 `GET /api/crm/contact-assignments/groups`。`online:assignment-list` 的查询增加可选 `groupId`，用于读取整组明细；原 `requestId` 精确定位保留且两者互斥。

新增 `online:assignment-group-accept/reject/cancel`：`ContactAssignmentGroupDecision {groupId,idempotencyKey}` → `Result<ContactAssignmentReceipt>`，对应 `POST /api/crm/contact-assignments/groups/:groupId/(accept|reject|cancel)`。组级决定只处理当前 pending 成员，统一返回组内当前明细。

`online:feed {reset:true}` 读取最新 100 条并写入相同设备游标；单条和全部已读仍写中心 `crm_notification_reads`。`OnlineNotification` 增加可选 `assignmentGroupId/assignmentGroupCount`，打开组通知定位 `groupId` 而不是任一成员请求。

## 2026-10-22 发送任务自动命名

`send:campaignCreate` 与 `send:campaignUpdateDraft` 的 `CreateCampaignInput.name` 改为可选；空字符串或纯空白表示自动命名。主进程按现有 `send_campaigns.name` 使用 `src/shared/campaign-name.ts` 生成首个未占用的 `任务N`。成功结果新增 `name`：创建返回 `{id,name,eligible,excluded}`，草稿编辑返回 `{name,eligible,excluded}`；原字段保留。

## 2026-10-21 本地发信账号配置

`accounts:list` 返回本机发信账号投影，永远省略 `encryptedPass`。`accounts:upsert` 由设置页明确提交 `email`、`smtpHost`、`smtpPort`、可选 `imapHost/imapPort`、`displayName`、`signature` 和可选 `password`；新增必须带密码，编辑密码为空表示保留原凭据。编辑可修改邮箱，主进程按账号 ID 更新并拒绝与另一账号重复。

中心登录成功不会调用 `accounts:upsert`，中心账号资料接口也不承载 SMTP/IMAP、邮箱密码或授权码。`accounts:validate` 只验证已保存账号，`accounts:delete` 和 `accounts:resetCircuit` 保持原通道。该行为不改变统一返回结构。

## 2026-10-21 收件箱刷新进度事件

复用原 `inbox:fetch` 请求与 `inbox:fetchProgress` 推送，不新增通道。进度载荷唯一类型为 `src/shared/inbox.ts` 的 `InboxFetchProgress`：

```text
accountId, email?, phase, scanned, total, newCount, remaining, message?
phase = connecting | searching | scanning | calibrating | processing | post_processing | complete | failed
```

`scanned/total` 表示当前账号本轮扫描批次，不是邮箱总量，也不保证等于新增数；`newCount` 才是本轮已落库新邮件，`remaining` 是受 500 封单轮上限约束、留待下次刷新的候选量。renderer 按账号合并快照并保留扫描计数；失败账号不得被后续 post-processing/complete 覆盖成成功。原统一返回、健康度 `inbox:health` 与新邮件 `inbox:newMail` 契约不变。

## 2026-10-16 联系人离线命令（0.49）

复用online:contact-update、online:contact-followup及原POST /api/crm/contacts/:id/update、/followups；不增加IPC或HTTP。主进程先持久化命令，再调用原HTTP；返回ok可表示本地已保存，必须用CenterContactDetail.localSync区分中心确认。localSync={pending:number,state:'pending'|'conflict'|'failed',message?:string}仅客户端派生，不能作为服务端权限或版本事实。无localSync表示当前返回为中心确认视图。

复用online:sync-status、online:sync-now、online:sync-resolve，合并旧整客户队列与联系人命令统计；联系人id以contact-command:前缀分流。CrmSyncIssue新增可选contact比较内容（引用、名称、action、fields、note、centralFields），失权时不展示内容。未知pending只原请求重放，禁止保留中心当作撤销；显式conflict可核对后以新键/最新版本重试整组，use-central只移除可安全处理的本地意图，不回滚已保存的中心事实。

## 2026-10-16 联系人协作共享（0.46.0-alpha.1）

新增5个ONLINE_CHANNELS：online:contact-shares（ContactShareQuery→ContactSharePage）、online:contact-share-create（ContactShareCreate→ContactShare）、online:contact-share-decide（ContactShareDecision+action→ContactShare）、online:contact-share-update（ContactShareUpdate→ContactShare）、online:contact-share-members（无业务体→ContactShareMember[]）。统一Result；action只作桌面路由选择，不混入中心严格业务体。

中心GET/POST /api/crm/contact-shares、GET /api/crm/contact-shares/members、POST /api/crm/contact-shares/:shareId/{accept,reject,revoke,update}，共7个HTTP方法/路由组合。类型/常量唯一来源server/core/contact-sharing.ts，经shared重导出、统一preload与transport，未复制详情/字段修改/发信/同步接口。

CenterContact/Detail新增服务端派生permissions与isShared；canEdit只为旧组件兼容，实际逐字段、canFollowup/canChangeStage/canSendMail/canShare分别校验。旧普通字段stage/status写入拒绝，触达/关系阶段走既有followup，邮件结果走既有邮件事实接口；收件箱移除旧CONTACT_UPDATE.status写路。详细输入、表列与限制见[共享交付](contact-sharing-delivery-20261016.md)。

## 2026-10-16 原客户生命周期（0.45.0-alpha.1）

新增 5 个 ONLINE_CHANNELS 常量和对应主进程处理器，preload 白名单与 contract 自动同源；无旧通道增义或删除。公司编辑继续复用原 company-update。

| 通道 | 输入 | data |
|---|---|---|
| online:contact-delete | ContactDelete：contacts[{contactId,customerId,expectedVersion}]，idempotencyKey | ContactDeleteReceipt：deleted[{contactId,customerId,contactVersion}] |
| online:company-list | CompanyQuery：search/scope/limit/offset | CompanyPage：items/total |
| online:company-detail | companyId/scope | CompanyDetail：company/授权 contacts |
| online:company-create | CompanyCreate：name/domain?/idempotencyKey | CompanyDetail |
| online:company-delete | CompanyDelete：companyId/expectedRevision/idempotencyKey | {companyId} |

类型定义唯一来源 server/core/crm-lifecycle.ts，经 shared/online-crm.ts 重导出。统一 Result；联系人最多200条原子删除，服务端复核版本/归属/权限/待接受请求，已分配普通用户不可删。公司只删无任何联系人/客户的空公司，版本为不透明原始PG时间戳。离线拒写；未知结果保持原幂等键重试，切换账号不应用旧结果。删除回执同步失效当前账号投影、详情和邮件匹配；保留历史及阻塞待传事件，不回退旧 SQLite。

详见 [交付与边界](crm-lifecycle-delivery-20261016.md)。

## 2026-10-15 AI联系人复用原契约（0.41.0-alpha.1）

ONLINE仍43项，无新/删IPC或HTTP路由。AI search_contacts读取同账号镜像，update_contact/record_followup调用既有online adapter确认写；不向旧SQLite传中心数字ID。CenterContactUpdate.fields新增preferences?:string[]，最多10个非空唯一项，每项<=200字符，经原contact-update通道/POST update写现有extra.preferences，保留其余extra；拒绝任意extra对象。跟进不再用stage覆盖tags，关系阶段来自活动时间线。尚未适配AI导入/删除/草稿/入队/建任务/旧提醒明确UNAVAILABLE，原发送中心保留。冻结请求仅运行期，见agent-contact-review-20261015.md。


## 2026-10-15 详情/确认写端口统一（0.38.0-alpha.1）

ONLINE仍43项，无新增/删除IPC、HTTP路由或第二套查询协议。

| 原通道 | 共享输入/输出 | 当前正式主进程执行链 |
|---|---|---|
| online:contact-list | CenterContactQuery → Result<CenterContactPage> | 原transport/service → adapter.contacts → ContactLocalReadService → 完整授权mirror |
| online:contact-detail | CenterContactRef → Result<CenterContactDetail> | 原transport/service → adapter.contactDetail → ContactDetailReadService → mirror基础+已下载详情；在线按需requestLive GET原路由 |
| online:contact-update | CenterContactUpdate → Result<CenterContactDetail> | 原transport/service → adapter.contactUpdate → ContactWriteService → requestLive POST原/update → 校引用/版本/成员 → 本地确认快照 |
| online:contact-followup | CenterContactFollowup → Result<CenterContactDetail> | 原transport/service → adapter.contactFollowup → ContactWriteService → requestLive POST原/followups → 同一回执保存 |
| contacts:listForMatch | 原success/data及centerReference | 原transport → 当前账号同一mirror；有效离线授权可读，已观察拒绝不可回退旧contacts |

CenterContactDetail新增可选supplementAvailable:boolean：false只表示离线基础响应，company/history未下载；缺省是原中心完整响应。反馈复用原详情两处位置，外观保持。save回执若本地落盘失败返回DATABASE_ERROR、保留原幂等请求可重试；可能中心已提交，不能暗示中心必未写入。已知撤除成员不被迟到回执重新加回。

内部端口不是新IPC：ContactDetailReadPort / ContactWritePort / ContactMirrorStore.detail/saveDetail/forgetContact / ContactMailSyncPort.contains及invalidate。真实运行接线在contact-mail-runtime.adapter.ts；离线生命周期关闭同时拆除端口。独立旧port测试兼容fallback保留，正式adapter不会绕回路径JSON详情缓存。发送/Agent旧数字ID契约仍未接中心，不可复用中心整数ID。

## 2026-10-14 多账号记忆凭证

`online:logout` 输入增加可选 `OnlineLogout { switchAccount?: boolean }`，无参数仍撤销当前凭证；`switchAccount: true` 保留已记忆的系统加密凭证，清除自动恢复所用的选择并回到登录页。未勾选记忆时仍正常撤销。通道数不变，统一 Result 返回；renderer → service → adapter 同源传递。移除账号、失效和改密不适用此保留策略。

## 2026-10-14 联系人分配接受（0.35.0-alpha.1）

ONLINE_CHANNELS为唯一常量源；纯中心类型由shared重导出，main transport、契约清单和preload白名单同源。新增8、移除无调用的online:assign/online:claim，共43个ONLINE通道；统一Result，不引入第二套通知/登录协议。旧HTTP整客户assign/claim显式拒绝，不能绕过等待接受流程。

| IPC | 输入 | 中心路径与data |
|---|---|---|
| online:contact-detail | CenterContactRef：contactId/customerId | GET /api/crm/contacts/:id?customerId=；CenterContactDetail含完整联系人、同联系人活动、只读公司背调、能力与mailAvailable=false |
| online:contact-update | CenterContactUpdate：关联、expectedVersion、幂等键及字段 | POST /api/crm/contacts/:id/update；CenterContactDetail |
| online:contact-followup | CenterContactFollowup：关联、expectedVersion、幂等键、联系状态/阶段/活动 | POST /api/crm/contacts/:id/followups；CenterContactDetail |
| online:assignment-list | ContactAssignmentQuery：incoming/outgoing、status、分页/搜索、可选requestId | GET /api/crm/contact-assignments；ContactAssignmentPage |
| online:assignment-create | ContactAssignmentCreate：选中联系人关联/版本、targetUserId、notifyUserIds、幂等键 | POST /api/crm/contact-assignments；ContactAssignmentReceipt |
| online:assignment-accept | ContactAssignmentDecision：requestId、expectedVersion、幂等键 | POST /api/crm/contact-assignments/:id/accept；ContactAssignment |
| online:assignment-reject | 同上 | POST /api/crm/contact-assignments/:id/reject；ContactAssignment |
| online:assignment-cancel | 同上 | POST /api/crm/contact-assignments/:id/cancel；ContactAssignment |

联系人列表原online:contact-list增加scope、assignment、followupOnly、crmStage，授权在计数/分页前执行。发送stage不等于CRM relationshipStage；最后实际联系日期/备注由同联系人非商机真实联系活动派生。请求待接受仅返回摘要，不授予详情/开发权；通知requestId精确读取当前状态，定位模式要求空搜索与offset=0，不能因历史pending提示隐藏已接受请求。通知已读不改变请求。

中心写操作和正式导入需真实在线回执；联系人/请求写后失效当前账号缓存，权限拒绝清相应缓存，版本防止写后在途旧响应重新缓存。原客户级离线队列兼容保留，不把中心contactId交旧SQLite协议。API参数和类型细节以server/core/contact-assignments.ts及对应无IO service为准；验收范围见contact-assignment-delivery-20261014.md。

## 2026-10-14 中心完整联系人列表（0.34.0-alpha.2）

新增唯一通道ONLINE_CHANNELS.CONTACT_LIST=`online:contact-list`，输入CenterContactQuery，返回Result<CenterContactPage>，对应唯一GET `/api/crm/contacts`。src/shared/online-crm.ts导出常量/类型，main引用同一对象，transport单handler，preload自动白名单。原contacts:list、crm:listPipeline、online:list用途不变。

search默认空，limit默认50/上限100，offset默认0；可选发送stage、邮件status、精确tags、clientType、联系人country。额外/重复HTTP参数和非法分页拒绝，不接受客户端owner。输出完整联系人items及授权范围total，显式contactId/customerId/customerVersion，无旧本地id。权限、缓存及未切正式入口范围见[交付说明](center-contact-read-delivery-20261014.md)。

## 2026-10-13 账号预设与自动登录（0.33.0-alpha.1）

共享ONLINE_CHANNELS仍是唯一常量源，main/contract.ts直接引用，生产preload白名单与transport自动对应；三个新增通道各单一用途，统一Result，不新增HTTP认证端点。

| IPC | 输入 | data |
|---|---|---|
| online:account-list | 无 | LoginAccountQuery：accounts与selectedAccountId；仅邮箱、中心地址、账号标识、记住/自动选项与最近使用时间，禁止密码或Token |
| online:account-login | {accountId,autoLogin:boolean} | OnlineSessionSnapshot；main解密选定续期凭据，复用原refresh，签名离线授权仍按原期限验证 |
| online:account-remove | accountId:string | void；只移除本机预设，正在登录的该账号须先退出，不删除中心用户或SQLite业务资料 |

OnlineLogin新增可选autoLogin，与remember分离：自动登录必须remember=true；旧调用不传autoLogin仍兼容原“记住即自动恢复”。新页面明确传两个选项。普通启动只恢复所选账号且autoLogin=true；手动选择可使用记住但未开启自动登录的凭据。失效/撤销/改密只清所选凭据，不尝试其他账号；mustChangePassword仍停在改密页。STATUS不会偷偷登录未开启自动登录的其他预设。


## 2026-10-13 跟进看板入板条件与详情复刻（0.32.2-alpha.1）

上一轮将“未触达客户不能入板”误读为“普通用户不得使用看板”，该身份限制已全部撤回。crm:listPipeline恢复旧服务查询；原全局中心身份、账号目录隔离与权限边界保留，不新增管理角色检查。

在线列表继续使用online:list与GET /api/crm/leads，LeadQuery新增可选followupOnly:boolean，严格解析true/false，公共池不支持此筛选。中心count和page使用相同的有效触达联系人EXISTS条件，在分页前排除未触达客户。`ContactTouchStatus` 为 `uncontacted/contacted/replied/bounced/autoreply`；`hasContacted` 对后四者为 true。收件箱回复、退信、自动回复和人工详情修改统一走该字段，公共池不返回 `hasContacted`。已触达且客户阶段cold的客户只在看板归入reaching，不修改中心阶段。

离线查询用同一core触达口径与联系人缓存派生筛选，计数和分页在筛选后计算；联网同步仍走原投影/outbox协议。普通用户、管理员、超级管理员按既有可见范围使用看板；未触达客户在普通客户列表和详情保留，但行内入板快捷按钮禁用。无新增IPC、HTTP路径、表、角色字段或依赖。

## 2026-10-13 离线客户同步（0.32.0-alpha.1）

真源：src/shared/online-crm.ts 的 ONLINE_CHANNELS / CrmSyncStatus / CrmSyncResolve。返回均为中心 Result：{ok:true,data} / {ok:false,error:{code,message}}。

| 通道 | 输入 | 成功数据 |
|---|---|---|
| online:sync-status | 无 | connection、syncing、pending、failed、conflicts、lastSyncedAt、lastError、issues（本地/中心对比与导入回执） |
| online:sync-now | 无 | 同步后的 CrmSyncStatus；离线保留待同步队列 |
| online:sync-resolve | {id,action:'retry'\|'use-central'} | void；须联网，无正在同步的同账号任务；冲突重试显式基于核对后的中心版本 |

BOOTSTRAP/LIST/DETAIL 离线可读授权缓存；CREATE_CUSTOMER/UPDATE_CUSTOMER/FOLLOWUP/IMPORT 的成功表示本地事务已保存，中心完成情况读取 SYNC_STATUS，不能当作中心已提交。PREVIEW 离线也可本地解析文件。操作体类型保持既有中心契约；本地临时客户 ID 为 UUID、联系人 ID 为安全整数，上传依赖映射到中心 ID。

WORKBOOK_PREVIEW/WORKBOOK_IMPORT 桌面通道和 `WorkbookImportPanel` 已于 2026-12-15 删除；当前桌面只使用 PREVIEW/IMPORT 单表入口。服务端历史工作簿路由未删除，供旧中心 API 兼容。

## 2026-10-12 B1分表导入（历史，桌面入口已删除）

| 通道 | 输入 → 输出 | 消费链 |
|---|---|---|
| online:workbook-preview | 已删除桌面通道；服务端历史数据格式保留 | 不再有桌面调用方 |
| online:workbook-import | 已删除桌面通道；旧中心 `POST /api/crm/workbook-imports` 保留兼容 | 不再有桌面调用方 |

唯一类型在server/core/customer-import.ts，经shared导出。原PREVIEW/IMPORT保持平面格式；未知响应原键重试，已知参数拒绝可修正。来源引用非授权ID；≤200行/1MiB。主档可选businessType/developmentRestriction/sourceCreatedAt；CustomerCreate/Update允许contacts=[]，无邮箱联系人email=''，中心存NULL并兼容字符串投影。基础ContactDraft邮箱仍必填。22个在线常量/处理器/preload白名单对等；无新配置键。见[交付](crm-business-fusion-b1-delivery-20261012.md)。

## 2026-10-11 R1全局身份补充（0.15.0-alpha.1，工作区未发布）

新增online:status、online:restore、online:password三个IPC，沿用online:login/logout与十个CRM通道。ONLINE_CHANNELS是唯一来源，IPC.ONLINE及preload共用，15个声明对应15个处理器，注册测试检查缺失/重复。login输入OnlineLogin新增remember?:boolean；status/restore输出OnlineSessionSnapshot（identity/remembered/baseUrl/localAvailable）；password仅接受currentPassword/newPassword，返回统一Result<void>。

桌面认证五个HTTP真源为server/core/desktop-session.ts：POST /api/auth/desktop/login、refresh、logout、password与GET /api/auth/desktop/me。login/refresh的token与refreshToken仅主进程持有，renderer仅见公开身份。旧/admin-api Cookie与/api/auth原接口仍有调用方，保留且不作为生产桌面第二登录入口。007绑定已有session_id以保证管理会话撤销与桌面续期一致。详情与限制见[R1交付](r1-global-identity-delivery.md)。

## 2026-10-10 强制改密HTTP补充（0.13.0-alpha.1，待发布）

无桌面IPC增删。server/core/admin.ts 新增 POST /admin-api/password，输入 currentPassword/newPassword，返回 { ok, data?, error? }。须同源browser Cookie、CSRF及当前密码；新密码至少12字符且不可复用当前密码。成功撤销全部会话并清Cookie，必须重新登录。identity DTO 增加 mustChangePassword；标记为true时只允许本人会话检查、退出及改密，其他管理/原API路径拒绝（PASSWORD_CHANGE_REQUIRED）。完整约束见 [管理工作台](management-platform.md)。

管理中心新增只读 `GET /admin-api/data`，仍使用浏览器 Cookie 会话。无 `table` 返回该管理员可浏览的表目录；`table`、`search`、`sort`、`direction`、`limit`、`offset` 返回服务端分页数据。`table` 和 `sort` 必须在服务端白名单及当前表安全列内，`limit` 为 1–100、`direction` 为 `asc/desc`；仅为 `identityAdmin` 开放，不提供 POST、任意 SQL、原始凭据表或导入原始行。统一返回 `{ ok, data?, error? }`，桌面 IPC 无增删；完整字段和边界见 [管理工作台](management-platform.md)。

## 2026-10-10 管理HTTP补充（0.12.0-alpha.1，待发布）

本节点无桌面IPC通道增删。新增浏览器HTTP路由由 `server/core/admin.ts` 唯一定义，完整请求/权限/数据见 [管理工作台M1](management-platform.md#http-契约)。浏览器Cookie session与API Bearer session按client资源分别鉴权；管理返回 `{ ok, data?, error? }`，不混用桌面旧返回类型。

## 2026-10-10 收件箱深链兼容（待发布）

`inbox:list` 接受可选 `InboxListRequest = { includeId?: number }`（`shared/inbox.ts`）。旧调用不传参数时行为不变；指定正整数邮件 ID 时，如果目标超出常规分类列表上限，则额外返回该行并复用账号/联系人关联信息。不存在的 ID 不制造占位邮件，非法 ID 返回失败。通道及 `{ success, data?, error? }` 返回形态保持原契约。

## 全局搜索（0.9.0-alpha.1）

| 通道 | 参数 | 返回 | 约束 |
|---|---|---|---|
| `search:global` | `{ query: string, limit?: number }` | `Result<GlobalSearchData>` | 只读；query 最多 200 字；limit 为每组上限，默认 20，范围 1–50。按 email/note/contact 分组，结果含 kind/sourceId/contactId/title/snippet；达到上限时 truncated=true。 |

摘要中的 U+0001/U+0002 标记匹配词的起止，renderer 用安全的 React `<mark>` 展示，不执行 HTML。英文使用字面词前缀匹配（多个词 AND），中文使用 LIKE，`%`/`_` 作为字面字符转义。未缓存正文只能检索预览；结果链接跳至 `#/inbox?detail=id` 或已有客户详情深链。

`crm:listPipeline` / `crm:getDetail` 的联系人对象新增 `overdueDays/warnDays`，返回格式与原数组/详情结构兼容；`system:updateConfig` 增加 CRM 阈值校验与嵌套合并，不新增设置通道。

## 模型服务商档案

`ai:profileUpsert` 的档案参数增加可选 `wireApi: "chat_completions" | "responses"`；省略时新档案默认 Chat Completions，编辑旧档案保持原类型。`ai:endpointStatus` 的 `profiles` 和 `endpoint` 返回生效类型。`ai:profileTest` 按档案类型走对应 API，并继续返回 `{ success, data?: { ok, latencyMs, model, preview?, kind?, error? }, error? }`，不会返回密钥。通道名称不变。

## 发送中断批次

| 通道 | 参数 | 返回 | 约束 |
|---|---|---|---|
| `send:getInterruptedBatch` | 无 | `{ success, data: InterruptedBatchStatus \| null }` | 只读；返回原批次标识、开始时间、可恢复组数和收件人数。 |
| `send:resumeInterruptedBatch` | 无 | `{ success, data?, error? }` | 只恢复本机保存的中断批次。渲染端不能传入批次 ID，成功后清除中断标记。 |

`send:resumeQueue` 保持原有“恢复全部待发队列”的人工操作语义，不用于启动后中断恢复。

## Navigator 授权 IPC（2026-10-10）

- rates:navigatorStatus / rates:navigatorLogin 返回 `{ok,data?:{authenticated,user?,baseUrl},error?}`；login 等待系统浏览器授权完成、拒绝或超时。
- rates:navigatorLogout 返回 `{ok,error?}`；即使远端撤销失败，本机凭据与在途授权已清除。
- rates:image 接收图片 basename，返回 `{ok,data?:dataURI,error?,code?}`，禁止路径与令牌传入渲染端。
- navigator:identityChanged 事件仅携带 `{epoch}`，用于清除报价缓存、草稿和会话现场，绝不携带凭据。
- rates:list 保留 `{success,data?:QuoteDto[],error?}` 旧渲染契约，实现改为当前授权用户的实时 API 查询；不读取旧镜像。rates:sync 为退役失败通道。rates:status 与 navigatorStatus 同为授权状态 `{ok,data?:NavigatorStatus,error?}`，不再返回镜像数量；旧外部调用方需升级。
# Navigator 匹配候选补充（2026-10-10）

`rates:options` 无参数，返回 `NavigatorResult<NavigatorOptions>`；data 仅含 Navigator `ports / portGroups / carriers / routes` 的规范候选，通过只读设备授权获取。身份变化清除候选缓存。桌面 `rates:list` 的 `match: "web"` 配合 `pol/pod` 逗号多值、`carrier/route/ctype` 精确筛选，查询路径与网页共用；未设置该模式的 AI 请求保留关键词规则。

## M2在线协作（0.14.0-alpha.1，2026-10-11）

IPC.ONLINE引用src/shared/online-crm.ts的ONLINE_CHANNELS，避免重复字符串。全部返回Result；主进程发中心HTTP，renderer不获得令牌；在线失败无SQLite回退。

| 通道 | 输入 → 输出 |
|---|---|
| online:login | OnlineLogin → Identity |
| online:logout | 无 → 退出结果 |
| online:bootstrap | 无 → LeadBootstrap |
| online:preview | 无，系统选择CSV/XLSX → ImportPreview |
| online:import | ImportRequest → ImportReceipt |
| online:publish | batchId, PublishRequest → PublishReceipt |
| online:list | LeadQuery → LeadPage |
| online:detail | customerId → LeadDetail |
| online:claim | LeadCommand → LeadDetail |
| online:followup | FollowupRequest → LeadDetail |
| online:feed | 无，adapter维护本会话游标 → OnlineFeed |
| online:read | notificationId → 已读结果 |

具体HTTP、授权、幂等、消息与回退见[M2交付](m2-lead-collaboration.md)，冻结的公开类型以server/core和shared导出为准。

## 2026-10-23 消息中心一键已读

| 通道 | 输入 → 输出 |
|---|---|
| online:read-all | 无 → NotificationReadAllReceipt {marked:number} |

HTTP 为 `POST /api/crm/notifications/read-all`。接口使用当前登录会话，只给当前用户的现有通知投递写入已读记录；SQL 以 `(user_id, delivery_id)` 冲突忽略保证幂等，`marked` 是本次新增的已读数量。批量已读不返回客户、联系人、任务或通知正文，也不改变业务对象状态。新增通道已同步共享常量、主进程处理器和 preload 白名单。

## 2026-10-12 自助注册增量

新增online:register，输入OnlineRegistration {email,password}，输出统一Result<RegisteredAccount>（仅email）。链路为POST /api/auth/desktop/register；拒绝角色、identityAdmin或范围参数，成功不签发令牌，回现有登录链路。

在线常量/处理器/白名单16个，桌面认证路由6个；15/5为R1历史交付。注册只写中心，不写SQLite、不新增身份缓存。地址不在登录页展示，沿用全局配置；部署时统一切换中心地址。

## 2026-10-12 R2 客户中心访问层

新增 online:customer-create（CustomerCreate → LeadDetail）和 online:customer-update（CustomerUpdate → LeadDetail），对应 POST /api/crm/leads 与 POST /api/crm/leads/:customerId/update。18 个 ONLINE 常量、处理器与 preload 白名单一一对应。新建不接收归属／角色字段；更新必须带原联系人 ID、expectedVersion 和 idempotencyKey，不移除已有联系人、不修改来源归属。

## 更新状态（2026-11-26）

- `update:status`（invoke）：只读返回 `UpdateState`：`phase`（idle/checking/available/downloading/ready/error）、当前版本、目标版本、发布说明、百分比、已下载/总字节、速度、剩余秒数、错误、上次检查与下载完成时间。设置页和全局更新提示都从这里取同一份快照，离开页面不会丢失下载进度。
- `update:status`（事件）：主进程状态变化时推送同一结构；`update:available`、`update:download-progress`、`update:downloaded`、`update:error` 保留兼容，但新界面只订阅状态快照。
- 更新是单轨发布：内部清单 `latest.json` 固定 `channel=stable`，客户端不再提供正式/预览切换，`latest.json/latest.yml` 始终指向同一最新包。`update:listVersions`、`update:setChannel`、`update:getChannel` 已移除。
- 下载继续由 electron-updater 执行，差分/完整包由它按 blockmap 和 Range 支持情况决定；界面展示真实总量、速度和剩余时间，不再只显示一行百分比。
- `update:preview`（仅开发端）：传入 available/downloading/ready/error/idle，写入示例状态并广播，供前端逐种状态检查；正式包直接拒绝。

客户页列表、详情、预览、导入、跟进复用原通道，无页面私有会话、直连 PG 或本地失败回退。LeadQuery.view 增加 personal／assigned／all，operations 收紧到本人运营来源。ImportRequest.kind=personal 创建本人自有客户；operations 仍为本人运营来源草稿。LeadDetail.canEdit／canFollowup 为当前授权派生值，不存第二份权限状态。

新通道使用统一 Result。旧 CONTACTS／COMPANIES／CRM 数字 ID 通道仍供未迁移模块和隔离开发夹具使用，正常桌面受本地资料守卫拒绝；未把 UUID 强塞旧类型。邮箱／AI／发送尚未中心迁移，不能因此解锁旧匿名库。详见 [R2交付](r2-center-customers-delivery.md)。

## 2026-10-12 设置恢复通道边界

本次没有增删IPC/API。正常身份绑定隔离资料目录后复用原system/accounts/ai等个人通道；这些通道不成为中心客户写入口，中心失败不回写本地CRM。个人服务就绪前不挂载设置页，防止拒绝结果进入配置缓存；注销/撤权后主进程guard立即拒绝，随后个人任务进程退出。账号资料读取全局中心身份，未新增独立账号资料真源。

## 2026-10-12 R3 定向分配与全局消息

| 通道 | 输入 → 输出 |
|---|---|
| online:members | MemberQuery {search,limit,offset} → MemberPage {items:[{userId,displayName,assignable}],total} |
| online:assign | AssignRequest {customerId,expectedVersion,idempotencyKey,salesUserId,notifyUserIds} → LeadDetail |
| online:feed | 可选 OnlineFeedRequest {reset?:boolean} → OnlineFeed；不传仍增量补收 |

HTTP为GET /api/crm/members和POST /api/crm/leads/:id/assign。20个在线常量/处理器/preload白名单一一对应。Notification新增crm.lead.assigned和派生canOpen；无详情权限通知空customerId/0版本且不能打开客户。LeadDetail.canAssign仅查询派生。通知不授予客户权限。契约及回退见[R3交付](r3-assignment-delivery.md)。

## CRM界面契约扩展（2026-10-12）

未新增通道（在线总数20）。online:list沿用LeadQuery，增加可选assignment=unassigned/assigned、stage=现有CrmStage/cold；bridge编码至原GET /api/crm/leads，公共池拒绝stage。count/list相同中心授权谓词，非前端当前页筛选。LeadPreview可选ownerName/recentActivityAt、LeadActivity可选actorName；recentActivityAt为ISO字符串。online:feed沿用游标/读状态，Notification可选summary={companyName,actorName?,note?}，受当前canReadLead控制，notify-only不提供。不独立复制shared类型，不新增详情批量或另一消息端点。见[交付](crm-experience-delivery-20261012.md)。

## 2026-10-12 导入预览与修正

online:preview的ImportPreview增加可选rowNumbers:number[]（表格原始行号，含表头，从1开始），缺省兼容旧预览。online:import仍是原ImportRequest/ImportReceipt：可选映射不发空值，修正仅单行、新键、未知响应原命令重试；rawRow.original/corrected/repairOf是非权限来源说明。没有新增IPC/API通道，20个在线处理器/白名单对等；行错误仍用invalid回执，不返回另一账号详情。

## 2026-10-12 离线本地授权

ONLINE仍22个常量/处理器/preload白名单，无新通道或HTTP路由。OnlineSessionSnapshot新增可选connection='online'|'offline'及offlineExpiresAt；STATUS/RESTORE在可验证本地授权下返回ok:true的公开身份投影，localAvailable仍由隔离本地初始化及现场权限派生。登录/续期响应新增可选offlineAccess={payload,signature,publicKey}，仅主进程消费，不进入renderer、不接受为API bearer。

中心UNAVAILABLE/DATABASE_ERROR/TIMEOUT不视为账号撤权；明确UNAUTHORIZED仍清理身份。离线在线CRM请求返回原Result的UNAVAILABLE，未记住/缺签名/过期不离线恢复。本地旧通道沿用success返回契约，具体允许项由offline-local-policy.ts白名单决定，未知通道默认拒绝；无平行身份、CRM、消息或离线写队列。见[交付](offline-local-access-20261012.md)。

## 2026-10-12 B2 原跟进契约扩展

在线通道仍22个，无新增/删除。`online:followup` → `POST /api/crm/leads/:id/followups` 沿用统一 Result；FollowupRequest 由中心 core 直接重导出。新可选 method/occurredAt/contactId/contactStatus；stage 支持 cold。旧调用省略 method 默认 other、省略时间用中心当前时间、省略阶段保持不变。note 类型不允许修改触达；联系人归属由中心验证。LeadDetail 增加 stageNeedsReview、联系人 touchStatus、活动方式/发生及录入时间/联系人等可选投影。旧 createdAt 保留。

授权检查先于同键缓存；版本、活动、指定触达、公司阶段、幂等结果与 outbox 同事务。中心故障不回写 SQLite。新写路不调用基础服务的旧 changeStage/addFollowup；后者仅内部测试/兼容端口，当前 HTTP 未暴露。字段扩展不建立第二套中心接口。详情、列表及通知读同一主档/活动记录。


## 2026-10-13 原有导入组件接入中心（0.29.0-alpha.1，未发布）

客户默认导入复用ImportDrawer，上传/拖拽/粘贴/自动映射/预览/确认沿用原组件；来源、来源说明与导入去向不再手填。管理员身份导入管理员线索，用户导入自有线索，复用中心IMPORT鉴权和幂等提交，不调用contacts:import本地写入。多表工作簿保持次级入口并自动提供来源；未删除旧本地联系人导入入口。缺少来源客户编号时以联系人邮箱作为去重键，不推测公司名称。

同一online:preview通道增加可选ImportFileContent(type,data)内容输入；无参数保留文件选择行为，仍只解析不写库，复用既有parseImportTable。无新增IPC/API/依赖/数据库迁移。账号变更后忽略旧响应，断线重试保留中心批次幂等键。原组件通过可选port注入中心适配，旧使用者行为保持。

21项单元、13项客户渲染回归及1项完整粘贴到中心提交测试通过，桌面类型/构建/193文件架构检查通过。后续隐藏Electron真实IPC/preload/renderer + HTTP/PG隔离回滚验收覆盖粘贴、丢响应重试、UTF16/GB18030/XLSX、部分失败和管理员导入身份7项，页面错误0；未写入真实业务Excel。旧渲染测试中依赖手填来源/公开池入口的3项已重新对齐。checkpoint D:/Agent Basement/checkpoints/prospector-original-import-20261013。

## 2026-10-13 B3 跟进任务与到期提醒（0.30.0-alpha.1，工作区未发布）

新增四个在线 IPC，并与中心 HTTP 保持同一类型契约：

| 通道 | 输入 → 输出 | 中心路由 |
|---|---|---|
| online:task-list | TaskQuery → TaskPage | GET /api/crm/tasks |
| online:task-create | TaskCreate → FollowupTask | POST /api/crm/tasks |
| online:task-reschedule | TaskReschedule → FollowupTask | POST /api/crm/tasks/:taskId/reschedule |
| online:task-complete | TaskComplete → FollowupTask | POST /api/crm/tasks/:taskId/complete |
| online:task-cancel | `{ taskId, expectedVersion, idempotencyKey, reason }` → FollowupTask | POST /api/crm/tasks/:taskId/cancel |

在线通道由22增至26，contract → transport → preload → adapter → HTTP逐层复用同一常量和 Result。任务写入以任务版本、客户版本和幂等键保护；管理员可查看其范围内任务，负责人可完成/延期；任务到期由中心受限批次扫描写入持久 outbox，通知按当前负责人、任务版本、状态和能力再次校验，完成/延期/转交后的旧提醒不再展示。

客户详情的“下一步”支持创建、完成反馈、延期和分页；消息点击会定位到客户详情中的具体任务。原有 ImportDrawer 仍是默认客户导入入口，部分批次失败保留原请求并要求同一文件/映射重试。

每个新增任务表与到期回执表使用017-followup-tasks迁移；无SQLite CRM写回、无自动外发邮件、无新增依赖。验证见 `docs/b3-followup-task-plan-20261013.md` 及 checkpoint `D:/Agent Basement/checkpoints/prospector-b3-backend-20261013`。

## 2026-10-13 B4 商机（0.31.0-alpha.1，工作区未发布）

新增online:opportunity-list/create/detail/stage四通道（共30），声明来自src/shared/online-crm.ts，主进程统一注册、preload动态白名单；均返回Result。列表输入customerId/limit/offset；创建OpportunityCreate带客户版本和幂等键；详情只收opportunityId；阶段OpportunityUpdateStage带商机版本与幂等键。POST阶段路径与body ID一致，金额字符串与币种成对。FollowupRequest/TaskCreate可选opportunityId，必须同客户。消息复用原feed/read，新增created/stage_changed事件及可选opportunityId精准定位，不建第二个通知接口。详见b4-opportunity-delivery-20261013.md。

## 2026-10-14 邮件中心事实接线（0.36.0-alpha.1）

无新增IPC，ONLINE仍43条。contacts:listForMatch沿原success/data返回，但已配置中心时仅返回当前账号结构化授权镜像，附加centerReference{contactId,customerId}/contactVersion；无身份失败不回退旧contacts，有效离线授权允许读取。原contact-detail返回mailAvailable=true、mailEvents、mailEventLimit=200；新增HTTP POST /api/crm/contact-mail-events用纯共享ContactMailEventInput→ContactMailEventReceipt，主进程自动调度、真实回执确认。原联系人数字ID协议仍只处理旧本地历史，不接受中心数字ID混用。状态/阶段沿既有online:contact-followup或contact-update单命令，通知沿原outbox/feed，不设第二入口。详见docs/mail-dataflow-delivery-20261014.md。
## 2026-10-15 联系人列表读取源统一

online:contact-list继续CenterContactQuery→Result<CenterContactPage>，43项ONLINE IPC与preload白名单不变；不新增联系人本地/中心两套查询通道。生产主进程读同账号完整crm_contact_mirror，按原筛选/排序/分页及total返回，首次缺完整快照时经原/api/crm/contacts全量刷新。CenterContact只增加可选assignmentStatus(pending/accepted/null)保存真实分配请求状态；不修改ID类型、写接口或详情接口。新筛选离线读取不依赖此前访问过的JSON页。contacts:listForMatch按同权限指纹投影匹配，已检测权限变化/拒绝时不回退旧contacts。CONTACT_DETAIL暂未切换，本节点不宣称所有读写统一。

## 2026-10-15 N4 发送接口增量（0.39.0-alpha.1）

沿用原SEND通道与白名单，无新增/删减IPC或HTTP，ONLINE仍43项。原send:start/dynamic/preview可选centerContactRefs:CenterContactRef[]；send:test可选centerReference；send:campaignPreview保留number[]旧入参，另支持{contactIds,centerContactRefs?}；campaignCreate/updateDraft复用CreateCampaignInput增加可选centerContactRefs。显式中心引用失败必须拒绝，不解释为旧本地contactIds。原SendItem.recipients可选centerReference，centerScope为中心URL+userId；队列持久化到原recipients/contact_vars JSON。

原send:getPickerStats/history接口合并同账号中心回执展示；已有旧本地调用只兼容未迁移历史/工具，不能声明全功能中心化。SMTP返回accepted/rejected，中心回执只包含实际接受者，结果未知不自动重发。内部center-send Result沿旧success/data边界，中心HTTP保持ok/data/error，禁止新增平行裸返回接口。

HTTP复用POST /api/crm/contact-mail-events：ContactMailEventInput新增可选advanceSendStage:boolean，仅sent/outbound允许。false省略；该标记不改变首次邮件事实摘要digest，021标记保证事务内只推进一次。原GET contact detail发前校权；原outbox/feed提供管理侧互动变化，不增加第二套通知。

内部acknowledgeEvent可携带实际已POST payload做条件ack，防止迟到旧确认消耗尚未上传的新确认事实。原Campaign stoploss使用明确contact/customer/scope，旧本地回调不能停止同号中心任务。详细调用与结构见center-send-delivery-20261015.md。

## 2026-10-15 联系人列表字段统一（0.40.0-alpha.1）

不新增IPC或HTTP路由，`online:contact-list`仍为唯一联系人列表通道，返回格式仍为`Result<CenterContactPage>`。`CenterContactQuery`增加可选`touchStatus`与`language`；既有`crmStage`明确表示客户关系阶段，`stage`仍表示发送阶段，`status`保留邮件/兼容状态，`tags`只表示真实标签。HTTP、主进程本地镜像查询和renderer数据端口使用同一查询对象。

旧联系人表仅保留显示组件，中心适配不再把`relationshipStage`写入`tags`。列表显示分别读取`touchStatus`、`relationshipStage`、`stage`和`tags`，语言筛选使用`language`而非`country`。中心ID仍通过`contactId + customerId`定位，不进入旧SQLite数字ID写接口。
# AI 中心发送接入（2026-10-15，0.42）

- 不增加 IPC/HTTP 通道。`generate_draft`、`send_queue_add`、`campaign_create` 工具入参保留；数字联系人编号只在当前授权中心快照中解析，向发送中心显式传 `{contactId, customerId}` 引用。
- 草稿与动作绑定账号/权限快照；切换、撤权或邮箱变化后不能继续执行旧收件人动作。回复按当前中心邮箱精确匹配，不使用旧 SQLite matchedContactId。
- 入队复用原发送中心且 `autoStart=false`；批量任务确认后先创建草稿 `startNow=false`，由发送中心启动。工具成功不代表真实外发。
- 同进程同会话、同账号、同联系人引用及内容的重复入队/建任务复用回执；不承诺跨重启去重。重启动作卡失效。明确失败允许修复后重试；抛异常产生的未知结果保留本次回执，避免自动重放。

## 2026-10-15 公司资料中心保存

| IPC | 输入 | 返回 | 用途 |
|---|---|---|---|
| `online:company-update` | `CenterCompanyUpdate`：contactId/customerId、expectedRevision、idempotencyKey、fields | `Result<CenterContactDetail>` | 复用授权联系人定位共享公司；只写允许的公司字段，禁止按旧SQLite公司编号写入 |

常量由`ONLINE_CHANNELS.COMPANY_UPDATE`定义，preload沿用统一白名单。HTTP映射为`POST /api/crm/contacts/:contactId/company`。公司版本独立于联系人版本；详情返回company.revision/canEdit及真实country/industry/size。背调生成报告与中心保存分开，AI不可直接写旧本地公司资料。未增加其他IPC，联系人新增/导出/阶段修改复用现有通道。
# 变更记录

## 2026-11-17 收件箱游标分页（0.74.0-alpha.1）

`IPC.INBOX.LIST` 原通道不变。请求增加可选 `limit`、`cursor`、`search`、`classification`、`accountId`、`startAt`、`endAt`，返回 `Result<InboxListPage>`：`items`、授权范围内的筛选后 `total`、不透明 `nextCursor`。`limit` 默认 200、上限 500；搜索最长 200 字符。SQLite 先按筛选条件计数和排序，再以 `(received_at,id)` 游标取下一页，最后只给当前页补账号、联系人、标签、分析、待办和中心邮件关联。

不传 `limit` 的旧 `inbox:list` 调用暂时返回原数组，供未迁移内部入口兼容；正式收件箱界面始终使用分页。深链 `includeId`/`centerMessageKey` 可把目标邮件附加到当前页，不扩大列表。没有新增 IPC/HTTP 路由；新增收到时间与分类索引。

## 2026-10-25 未匹配导入列自动备注（0.58.0-alpha.1）

`online:preview`、`online:import` 与 `POST /api/crm/imports` 的现有结构和通道不变。服务端按最终 `mapping` 找出 `rawRow` 中未映射的非空列，按 `字段名：内容` 逐行生成备注并写入 `contacts.extra.note`；占位值和空值忽略。备注最长 20,000 字符，超限返回单行 `invalid` 回执，不截断。`CenterContact.extra` 继续原样返回备注；联系人搜索可匹配 `extra.note`，联系人导出增加“备注”列。没有新增或删除 IPC/HTTP 路由，没有新增数据库字段或依赖。

- 2026-10-16（0.47）：原 `inbox:classify` 参数和返回不变，手动分类成功表示本账号修改已持久保存，不等于中心已确认。`POST /api/crm/contact-mail-events` 原入参加可选 `correction:{previousEventKey:string|null,classification:'other'|'replied'|'autoreply'|'bounced'}`，返回事件可选 `correctionRevision:number`；仅入站，禁止 `advanceSendStage`。同键同载荷幂等、前驱不符返回CONFLICT。普通事实摘要兼容不变。详情 `LeadActivity` 可选 `mailEventId` / `mailSuperseded` 标识邮件关联及历史失效贡献，保留活动；无新增通道或路由。详见mail-classification-correction-delivery-20261016.md。

- 2026-10-16：新增 `app:restartRequest` 事件与 `system:restartConfirm` 返回通道。托盘重启由渲染层统一展示确认窗，主进程仍负责等待、超时取消和实际重启。


## 2026-10-16 已发回执授权与补传（0.48）

无新IPC，原发送入口和客户端统一返回不变。新增内部HTTP两条：POST /api/crm/send-authorizations（SendAuthorizationInput→SendAuthorization[]），POST /api/crm/send-acceptances（SendAcceptanceInput→SendAcceptanceReceipt）。常量/类型唯一来源server/core/send-acceptance.ts，服务/路由/桌面同源。

授权输入绑定原发送编号、发件邮箱、主题及全组联系人和CC；必须实时有权发送且授权持久写入后才SMTP。接受输入为authorizationId、真实SMTP event、可选observedEvent（仅验证此前IMAP原事实）。输出只含eventId/duplicate/archivedAfterRevocation，不含contact；联系人重读当前授权列表。事前授权不开放通用联系人读写或撤权后新发送。

仅本地QueuedContactMailEvent新增sendAuthorizationId和可选smtpAcceptance；上传适配器拆为专用接受请求，不将本地字段发给原contact-mail-events。原普通POST仍按当前权限鉴权。复用原会话、事务、邮件事件及outbox；无第二份联系人或重复IPC。完整时间/幂等/已撤权语义与数据库字段见late-send-receipt-delivery-20261016.md。

## 2026-10-19 导入字段增补（0.53.0-alpha.1）

原 `ONLINE_CHANNELS.IMPORT` / `POST /api/crm/imports` 保留，ImportRequest 可选 `companyMatching:boolean`，ImportRow 增加 `customerType/businessType/website/whatsapp/sourceLevel1/sourceLevel2`。正式抽屉自动生成 customerKey，按公司名核对授权范围内公司；邮箱可为空但需姓名或电话/WhatsApp。分类输入仅代理/直客，公司分类推导联系人原agent/direct；一二级来源为联系人字段，source/sourceDetail仍为批次追溯。CenterCompanyUpdate允许customerType（代理/直客/null），联系人修改不允许改公司分类/国家；详情/列表带whatsapp和sourceLevel1/sourceLevel2。原返回结构与重试键不变。完整匹配词典见 `lead-import-fields-20261019.md`。无新增通道。

### 2026-10-19 联系人显示与新增字段补齐

原CONTACT_LIST/CONTACT_DETAIL的CenterContact增加可选businessType/website，只读派生companies.industry/domain；字段存储与权限不变。原新增表单通过IMPORT发送companyMatching=true、自动公司键及同一导入词典字段，客户类型使用customerType（代理/直客），不再写联系人clientType。CSV使用中文分类并分列一二级来源与批次来源。无新增IPC/HTTP路径。

## 2026-10-21 中心账号资料摘要（0.54.0-alpha.1，工作区）

新增 `online:account-profile`，无业务参数，统一返回 `Result<AccountProfile>`。类型唯一来源为 `server/core/account-profile.ts`，经 `src/shared/online-crm.ts` 重导出；账号页只读取当前登录会话的资料，服务端按会话用户约束，不接受 renderer 指定其他 userId。中心 HTTP 对应 `GET /api/account/profile`，Bearer 仍只在主进程。头像只接受中心保存的 ID，界面资源随客户端打包；成长缺失返回 null。

本次 ONLINE 通道增加 1 项，旧字段无改名、无删除。`ONLINE_CHANNELS`、`IPC.ONLINE`、preload 白名单和处理器注册继续共用同一常量源。

## 2026-11-17 跨团队私聊与联系人目录（0.74.0-alpha.6，开发端）

新增 `ONLINE_CHANNELS.TEAM_DIRECTORY`（`online:team-directory`），入参 `{ limit }`，返回 `Result<TeamDirectoryPage>`；中心对应 `GET /api/crm/team-directory?limit=`。目录只返回启用中的 CRM 账号，含昵称、邮箱、主要团队、在线状态和未读消息数，不返回密码、会话或成长资料。

私聊不再要求双方属于同一团队：`POST /api/crm/team-messages` 允许任意两个启用 CRM 账号互发，`teamId` 改为可选；缺省时由服务端复用已有会话容器，或依次取对方主要团队、发起人主要团队。会话列表 `GET /api/crm/team-conversations` 的 `teamId` 同为可选，返回当前账号参与的全部会话，并带实际会话容器 `teamId`；消息分页、已读/未读、在线状态按联系人双方校验，不再按团队名册拦截。旧同团队调用保持兼容，未改名、未删除字段。

附件上传仍绑定团队容器，跨团队首次发送附件暂未开放；文本、邮件引用与已读游标已支持跨团队。

## 2026-11-17 AI 销售工作流与报价卡

新增 ONLINE 通道：

- `online:sales-case-list` / `online:sales-case-detail` / `online:sales-case-overview` / `online:sales-case-ensure`
- `online:sales-case-proposal-list` / `online:sales-case-proposal-create` / `online:sales-case-proposal-act`
- `online:quote-case-list` / `online:quote-case-detail` / `online:quote-case-upsert` / `online:quote-case-select` / `online:quote-case-requery` / `online:quote-case-review`
- `online:quote-review-list` / `online:quote-review-decide`：按指定审核人列出待审/已审报价，并通过或退回；退回必须带核对意见时不超过 500 字
- `inbox:quoteAnalyze` / `inbox:quoteSelect` / `inbox:quoteRequery` / `inbox:quoteDraft`
- `online:prepare-imported-leads`：导入全部批次完成后，一次提交新增联系人引用，返回可选的 Campaign 草稿摘要，不启动发送

中心 HTTP 继续使用统一 `{ ok, data?, error? }`：

- `GET /api/crm/sales-cases`、`GET /api/crm/sales-cases/:id`、`GET /api/crm/sales-cases/:id/overview`
- `POST /api/crm/sales-cases/ensure`、`POST /api/crm/sales-cases/:id/transition`
- `GET|POST /api/crm/sales-cases/:id/proposals`、`GET|POST /api/crm/sales-cases/:id/proposals/:proposalId`
- `GET /api/crm/quote-cases`、`GET /api/crm/quote-cases/:id`、`POST /api/crm/quote-cases/upsert`
- `POST /api/crm/quote-cases/:id/select`、`POST /api/crm/quote-cases/:id/requery`、`POST /api/crm/quote-cases/:id/review`
- `GET /api/crm/quote-cases/reviews?status=pending&limit=&offset=`、`POST /api/crm/quote-cases/reviews/:reviewId/decision`

同一份报价已有 `pending` 审核时再次发起返回 `CONFLICT`；通过后报价草稿与 Case 变为 `approved`、销售 Case 下一步改为“发送报价”，退回则变为 `review_rejected` 并提示修改后重新提交。

`inbox:quote*` 是本地主进程到渲染端的业务入口，只接受当前收件箱邮件 ID；报价卡关闭后仍从本地持久缓存恢复，中心报价事实不因界面关闭而丢失。

## 2026-11-19 助手卡片结构化字段（0.74.0-alpha.6，开发端）

`AssistantReminder` 增加可选 `kind: 'mail' | 'quote' | 'task' | 'followup'` 和 `facts`。`facts` 按类型携带：邮件发件邮箱、主题、等待小时、最后动作、AI 分析、邮件摘要；报价客户、航线、船司、柜型、价格、有效期、详情参数、候选条目、选中条目和邮件摘要；待办/跟进聚合条目列表、总数、最早已逾期/停滞天数。`assistant:snapshot` 返回同一结构，`assistant:run` 重新生成。

没有新增 IPC 通道；数据写入当前账号本地 SQLite `assistant_reminders.kind/facts_json`，由 `v0.76-assistant-card-facts` 为旧库补列。报价候选来自本地 `inbox_quote_cards`（Navigator 查询结果已写入）和中心待审核报价；待办与停滞跟进各聚合成一条提醒。卡片“选这条”复用既有 `inbox:quoteSelect`，主按钮跳转既有收件箱详情。

## 2026-11-30 查询器（外贸公社）

| 通道 | 入参 | 出参 | 说明 |
|---|---|---|---|
| `leadSource:tradesparq-search` | `TradesparqQuery`（`kind` 为 `buyers` / `company` / `contacts` / `emails`） | `TradesparqAnswer` | 主进程检查已登录且在线后，调用中心 `POST /api/crm/lead-sources/tradesparq/search`；密钥只在中心，不下发桌面端 |

- `buyers` 使用服务端分页（`page` 1–100，`pageSize` 20–100），至少填写产品词、公司名、行业、国家之一；国家为两位代码。
- `company` 返回企业画像与 `dig`；`contacts` 用 `dig` + 关键词继续挖掘；`emails` 只接受域名。
- 中心限制每账号 20 次/分钟，结果缓存 1 小时；离线、未配置或超限分别返回 `UNAVAILABLE` / `RATE_LIMITED`。
- 保存线索不新增通道，复用 `online:import`：`source=tradesparq`，`sourceLevel1=外贸公社`，走既有冲突检测与归属规则。

### 2026-12-02 切换 cds 并新增候选库

- `leadSource:tradesparq-search` 的 `kind` 改为 `buyerStats` / `companyInfo` / `companyRecords` / `dictionaries`；旧 `buyers/company/contacts/emails` 已删除。
- `buyerStats` 入参：`role`（buyer/supplier）、`logistics`（all/only-log/only-nvl/exclude）、产品词或 HS（HS 至少 2 位）、目的国、原产国、日期 `{start,end}`、数据源、分页；返回 `{hits, items:[{comId,name,count}]}`。
- `companyInfo` 按 32 位 `comId` 返回企业邮箱、电话、地址、国家；`companyRecords` 按 `comId + role(buyer|supplier) + 日期` 返回贸易记录。
- 新增 `online:candidate-list`、`online:candidate-add`、`online:candidate-status`；候选库按当前账号隔离，状态为 `new/converted/ignored`。

### 2026-12-02 海外代理方向与候选类型

- `dictionaries.dataSources` 的每项增加可选 `ie: 'I' | 'E'`；查询页只把 `ie='I'` 的进口数据源放进下拉，缺少该字段时回退到全部数据源以兼容旧缓存。
- `buyerStats` 的「找海外代理（中国出口）」预设固定 `role=buyer`、`logistics=only-log`、`origCountry=CN`，目的国必选；`only-log` 在客户端映射为 `buyer_is_log=true`。对应候选 `segment='overseas-agent'`，不再显示为普通买家。
- `online:candidate-add` 入参增加可选 `segment`（`overseas-agent|buyer|supplier|company`）；中心写入 `crm_lead_candidates.segment` 并由 `online:candidate-list` 原样返回。旧调用不传时按 `role` 回退为 `buyer/supplier`。
- `online:candidate-add` 最多接受 100 个邮箱和 50 个电话；外贸公社企业信息可能返回 40 个以上公开邮箱，客户端提交完整列表，不能因为旧上限把候选保存判成无效。

### 2026-12-02 中心查询缓存与批量联系人

- `TradesparqQuery` 新增 `companyBatch`：`comIds` 为 1–10 个 32 位公司 ID，服务端去重后返回 `{companies, failed, cached, fetchedAt}`；已缓存的公司不再请求外贸公社，未命中的公司逐个补取并回写缓存。
- 所有查询结果写入中心表 `crm_lead_source_cache`（`cache_key / kind / query / payload / fetched_at / expires_at`）。`buyerStats`、`companyInfo`、`companyRecords`、`dictionaries` 都按查询条件命中；`companyInfo` 的缓存键只按 `comId`，不同用户名和不同搜索条件可共享。
- 缓存 TTL：采购商分析 1 小时、公司联系方式 7 天、企业贸易记录 24 小时、字典 24 小时。首次查询未命中会落库，后续相同查询返回 `cached:true` 且不再消耗外贸公社额度。
- 桌面查询页在采购商结果返回后自动调用 `companyBatch` 预取本页公司联系方式，列表无需点击即可显示邮箱；展开后按“每行一个联系人”显示联系人、邮箱、电话和地址。外贸公社企业接口没有联系人姓名，界面用邮箱前缀作为联系人标识，不虚构姓名。

### 2026-12-02 公海线索库

- 新增中心表 `crm_lead_source_pool`：每条外贸公社公司一行，保存公司名、国家、类型、邮箱、电话、地址、票数、最近贸易日期、出现次数和首次/最近出现时间。`buyerStats`、`companyInfo`、`companyBatch`、`companyRecords` 的结果都会回写公海。
- 新增 `online:lead-pool-list` 对应 `GET /api/crm/lead-source-pool`，支持 `search`、`country`、`segment`、`hasEmail`、`status`（`all/duplicates/in-crm/in-candidates/unique`）、`limit`、`offset`。返回 `{items,total,stats}`，每行带 `duplicateCount/inCrm/inCandidates`。
- 2026-12-04 公海新增来源：`online:lead-pool-list` 增加 `source`（`tradesparq/fiata/directory`，空为全部），每行新增 `source`、`website`、`persons[{name,title}]`。名录行 `role='buyer'`、`segment='company'`，`comId` 为 `md5(source|country|name_key)` 32 位十六进制，可直接走既有 `online:candidate-add`。名录行的 `tradeSummary.source` 取行内 `source`，不写死 `tradesparq`。
- 去重口径：公司 ID 全局唯一；同 `name_key + country_key` 的其他公司计为重复；CRM 同公司名或任一邮箱命中标为 `inCrm`；候选库同 `comId`、同公司名或邮箱重叠标为 `inCandidates`。界面标签写“客户库同名”，不把同名误写成已成交或已归属。
- `companyBatch` 返回增加 `statuses`，查询结果行可以直接显示“客户库同名 / 候选库 / 重复 N”。公海页面可多选加入候选库，复用 `online:candidate-add`，不新增写接口。
