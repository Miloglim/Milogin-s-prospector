# 中心 KB Agent 接入

中心作为 KB Agent 的代理，产品只跟中心说话，KB 令牌不出中心。

## 路由

- `GET /api/ai/kb/agents`：可用助手列表
- `POST /api/ai/kb/bind/start`：生成 KB 钉钉登录地址
- `GET /api/ai/kb/bind/status?state=`：轮询绑定结果
- `POST /api/ai/kb/chat`：SSE 转发 KB `chat/stream`
- `POST /api/ai/qyn-os/email/analyze`：调用当前员工的 YQN OS 销售 Agent 做结构化邮件分析

除绑定/状态外均使用中心 Bearer 会话；`POST /api/ai/kb/chat` 返回 `text/event-stream`。

邮件分析接口接收邮件正文、最近往来和最小客户上下文，只返回校验过的分类、优先级、摘要、下一步、置信度和证据。服务端从 `assistant.final` 提取 JSON，拒绝 Markdown 外文本、非法枚举和越界置信度；原始思考、工具过程和令牌不会返回产品端。

邮件分析路由单独使用 130 秒 socket 生命周期，仍保留中心其他普通接口的短超时。产品端收到 401 时会先续期中心会话并重试一次；用户未绑定 KB 返回 `CONFLICT`，不再误报成“中心登录失效”。

## 助手

- `navigator` → `223e4620-7cfe-4850-b50f-ac342f357317`
- `prospector` → `1d3d7eb6-f34f-40d1-85c5-862b5ee24c56`
- `qyn-os-sales` → 当前登录用户在 KB 中已发布的 `sell-agent-navigator`，由 `/me/agents` 动态解析，不写死个人 Agent ID。

`qyn-os-sales` 不使用服务令牌替代用户绑定。中心用当前用户刷新得到的临时 access token 读取 `/me/agents`，再用该用户自己的测试令牌调用 Agent。默认 Agent 名称可由 `CENTER_QYN_OS_AGENT_NAME` 覆盖；同名多个或未发布时直接失败，不猜测选择。

钉钉绑定链接会附加公司 `corpId`，默认使用 YQN 企业 ID；可用 `CENTER_DINGTALK_CORP_ID` 覆盖。缺少 `corpId` 时钉钉会显示“应用不存在”。

开发端设置页“服务与助手”提供“连接 YQN OS”入口：主进程生成绑定链接、打开系统浏览器并轮询绑定状态；页面和日志均不接触 KB Token。

## 凭证

`public.ai_kb_credentials` 保存每用户 refresh token 和 24h 测试令牌，均用 `ai-secret` AES-GCM 加密。令牌剩余不足 2 小时时自动续期；续期失败返回 `kb_login_required`。

`CENTER_KB_SERVICE_TOKEN` 仅用于联调或兜底，不替代用户绑定。

## 用量

调用记入现有 `ai_usage_events`，`feature=agent`，`product=navigator|prospector`，`model=kb-agent`。

## Prospector 邮件接入

本地收件箱先执行广告、退信、自动回复、抄送副本和内部运价更新等确定性规则。需要理解的邮件优先走中心 `/api/ai/qyn-os/email/analyze`，成功结果写入现有 `inbox_mail_analyses`，标记 `source=qyn-os`、`analyzer_version=qyn-os-email-v1`。QYN OS 不可用时才走原有中心模型降级，并继续标记 `source=ai`，不会把降级结果冒充成 YQN OS 结果。

发送前会按契约限制主题、邮箱和正文长度，并移除完整正文中可能存在的 `NUL` 控制字符；这些清洗只影响传输字段，不改变用户看到的正文和本地事实。

## 端到端验收

`tests/integration/qyn-os-mail-e2e.test.ts` 默认跳过，避免日常测试依赖在线 Agent。测试中心与本机 YQN OS 绑定就绪时，可用 `QYN_OS_E2E=1` 显式运行；它在隔离目录启动真实 Electron SQLite，登录受控测试中心，向收件箱注入询价邮件，调用真实 Prospector 分析服务，并断言数据库最终记录为 `source=qyn-os`、`analyzer_version=qyn-os-email-v1`、`category=quote_request`。

真实开发邮箱联调已于 2026-12-15 完成：开发库有 11,500+ 封邮件、最近 24 小时约 285 封；最近真实业务邮件批次最终产生 63 条 `qyn-os` ready 结果、0 条 waiting/failed。首封最慢约 1 分 44 秒，验证了长超时、自动续期和完整正文清洗链路。
