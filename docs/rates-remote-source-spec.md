# 运价库远程源规范（Navigator Partner API）

日期：2026-10-10，2026-12-16 更新。询价与回信查价已改为 Navigator Partner API 直连，不再要求销售登录 Navigator；来源图片已补 Partner 鉴权接口，旧个人 OAuth 只作为兼容回退。

## 数据与身份链路

钉钉自动采集 → Navigator 校验、人工放行 → Prospector 用当前中心身份领取本人 Partner `nav_sec_` 密钥 → 主进程直连 `/api/partner/v1/rates` 查价 → 询价卡、运价页或 AI 展示。采集流程不改为手动导入。

- 唯一业务真源是 Navigator。运价页、AI 查价、回信报价和定向报价计划不读旧本地运价镜像；连接失败明确报错，不用旧价格替代。
- Partner 密钥由 Navigator 按中心用户签发并绑定 Navigator 业务身份；Prospector 不保存用户密码，不建立另一份账号数据库。密钥用 Electron `safeStorage` 按当前用户保存，可撤销和重新领取。
- 不再启动 `startAutoSync`；旧 `rates:sync` 返回退役说明。历史本地表保留，不能作为在线价格依据。

## 授权契约

中心通过内网 `PROSPECTOR_NAVIGATOR_URL` 调用 Navigator `/api/prospector/partner-key`，验证当前中心身份和 Navigator 产品准入后返回本人专用 `nav_sec_` 密钥。桌面端再直连公开 Partner API；不在浏览器打开 Navigator 登录页。

- 密钥只在主进程使用，并用 Electron safeStorage 加密保存、绑定 Navigator origin。Token、密钥和密码不经过渲染端或日志。
- 访问、领钥和查询均验证当前账号；停用、强制改密码、Navigator 产品撤权或密钥撤销立即失效。
- 身份 epoch 用于拒绝旧账号的在途结果；旧密钥失败不能冒充空运价或回退个人登录。

## 查询与来源

查价主链使用 `POST /api/partner/v1/quote-search` 和本人 Partner 密钥；该入口在 Navigator 内聚合群聊运价/舱位、公司内询、船司线上和现舱，并返回每个来源的 `ok/pending/error/timeout/skipped`。所有有效 Partner Key 都可调用，普通 Key 只得到公开候选和来源状态；`prospector` Key 额外得到来源溯源。来源图片使用 `GET /api/partner/v1/source-images/{basename}`，要求 `prospector` 或 `source:read` 权限，只返回受大小和 MIME 限制的 `data:image/...`，不接受路径穿越。旧的 `GET /api/partner/v1/rates` 继续保留为稳定单源接口。

- 过滤和计数在 Navigator 执行，分页共享查询标识。数组参数 `terms/lanes/podExtra/polExtra` 为 JSON 数组；返回实际行与服务端 total。
- 每次用户主动查价生成一个 `query_id` UUID；分页、重试和附带舱位复用此 ID。Navigator 按用户加 ID 去重，来源固定为 Prospector，客户端不能伪造用户或来源。
- 运价按价格升序、空价最后，再分页；已被覆盖记录不能成为当前报价，即使有效期未到。有效期和舱位时效条件独立处理。
- 复用既有纯映射和清洗器，保留消息原文、来源群、发送人、有效期、价格及柜型。查询时刻不能冒充入库时刻。缺失目的港的异常响应应失败，不能偷偷丢行造成条数与表格不一致。
- 来源对象使用 `group/message_time/message_text/image_url/remark`；Prospector 内部凭证可读取完整来源原文（最多 4000 字），普通外部 Partner 凭证仍只返回公开字段。截图名称仅为 basename；主进程授权取图片，页面收到 data URI。AI 不使用无鉴权裸图片 URL。
- 普通 Partner Key 的 `quote-search` 只返回公开候选、来源状态和选择结果；`prospector` 内部凭证才返回群聊台账原文/截图等内部证据。公司内询/船司线上/现舱按 Navigator 当前账号的业务凭据与映射查询。来源为 `skipped` 时只能显示“条件不足”，不能显示成“0 条”或“已查”。
- 初次查价缺少船司时，船司线上默认查询 `MSK / COSCO / OOCL / CMA / CNC` 五家；缺少柜型时，先用同航线群聊运价/舱位候选反推柜型；重量单位统一换算为 KG。`skipped` 只用于仍无法补齐的硬条件，上游调用失败必须显示 `error`。

## 配置与部署

来源为 `RATES_REMOTE_URL` 或 `config.rates.url`；私有 IP / 本机地址仍允许 HTTP，公网 HTTP 拒绝、公网使用 HTTPS。2026-12-11 起默认运价库入口为 `https://pro-22125.iyunquna.com`；旧 `http://192.168.190.244:8795`、`rates-office` 和 `rates` 入口在加载配置时迁移，用户仍可在设置中覆盖。

Navigator 支持原生 TLS 证书和私钥配置；证书、私钥或其他敏感值由管理员手动写在机器上的配置或环境变量，不能粘贴到 Agent 对话。客户端不关闭证书校验，服务端不信任任意 `X-Forwarded-Proto`。

上线按服务端先、客户端后；中心与 Navigator 必须能通过部署模板中的内网地址互访。本机开发可用显式 `NAVIGATOR_TOKEN_FILE` 导入自己的受保护 Partner 凭证完成只读验收，但不得把 Token 写进仓库、配置样例、日志或对话。
