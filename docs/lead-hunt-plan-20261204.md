# 多渠道拓客方案（Codex 定时任务 + 子 agent 并发）

状态：方案定稿，定时任务已建。产物直接是 Prospector 可导入的 Excel。

## 1. 目标与验收

每个工作日 08:30 自动跑一轮，产出 `leads-YYYY-MM-DD.xlsx`，直接拖进 Prospector 导入。

验收门槛：

- 每条线索必须有公司名 + 国家；至少一个联系方式（邮箱/电话）或官网，否则不进表。
- 七条航线（东南亚、中印红、欧地、黑以、美加、拉美、非洲）每轮合计新增 ≥ 60 条，其中 ≥ 1/3 带邮箱。
- 与公海/客户库去重后重复率 < 20%；超过就说明渠道枯竭，需要换关键词或换国家。
- 人工抽查 10 条：公司名、国家、官网、邮箱至少 9 条对得上。

## 2. 渠道矩阵

2026-12-04 修订：**cron 不读中心公海与缓存**（原 A 档删除），线索全部来自外部渠道；中心库只在人工导入后承担去重。

分三档：自动、半自动（agent 出清单，人执行）、只登记不做。

| 渠道 | 方式 | 产出 | 自动化 |
|---|---|---|---|
| 外贸公社采购商/供应商分析 | 中心已接，按国家 × 品类查 | 公司 + 公司邮箱 + 票量 | 全自动 |
| FIATA 会员名录 | 中心已接，分片轮询 | 公司 + 邮箱 + 地址 + 官网 + 负责人 | 全自动 |
| Freightnet sitemap | 已接适配器，公司池 | 公司名 + 国家（少数带电话/官网） | 全自动 |
| 展会参展商名单（Transport Logistic、LogiMAT、Canton Fair、TIL 等） | 公开参展商页抓取 | 公司 + 官网 + 展位联系人 | 全自动（页面结构变了要修） |
| 公司官网 | 由上面各源的域名出发，抓首页/联系页 | 图标、mailto 邮箱、电话、社交链接 | 全自动，受 403/SPA 限制 |
| 公开搜索 | Codex 内置检索（`site:`、行业词 + 城市 + 国家） | 官网、LinkedIn 公司页、Facebook/Instagram 主页 URL | 全自动检索，不做页面深抓 |
| LinkedIn | 只取公开公司页 URL 和岗位关键词，人工查看 | 公司名、主页 URL、在招岗位 | 半自动（自动抓取违反条款，不做） |
| Instagram / Facebook | 关键词与 hashtag 清单（#freightforwarder + 国家/城市），Meta 广告库公开检索 | 公开主页 URL、正在投广告的货代名单 | 半自动（不自动抓页面内容） |
| 招聘信号（Indeed/LinkedIn Jobs 等公开搜索） | 搜"货代销售/操作/海外销售"+ 国家 | 正在扩张的公司名单 | 全自动检索，产出候选公司 |
| WCA / JCtrans / Globalia / NCBFAA | 需登录 | — | 只登记，人工站内查 |

明确不做：登录态抓取社媒、绕过验证码、批量抓 Google/Bing 结果页、伪造或猜测邮箱。

## 3. 每轮流水线

### 执行层：source-hub（2026-12-10 整合）

外部线索采集统一由 `tools/source-hub` 负责，结果写入 Prospector 中心公海，Excel 从同一份公海导出。FIATA 与 Freightnet 是现有免费源；定时任务不得另跑 `tools/lead-hunt` 发现逻辑。

Apify 及其他按次/按额度计费通道当前暂停，不得调用或主动重试 402。只有用户明确恢复后才重新启用。完整整合说明见 `docs/lead-acquisition-consolidation-20261210.md`。

Hugging Face 上没有可用的商业名录抓取组件：它是模型和数据集仓库，不是实时商家数据源，也没有开通即用的 Google Maps / 社媒主页抓取。这条路线放弃，不用再评估。

Apify 有现成 actor，价格和输入结构已于 2026-12-04 通过 Apify Store 公开 API 核对（`https://api.apify.com/v2/store`、`/v2/acts/{actor}/builds/default` 的 inputSchema）：

| 用途 | Actor ID | 实测价（USD / 1,000） |
|---|---|---|
| 公司发现（关键词 + 城市） | `compass/crawler-google-places` | 地点 $4.00，联系人补全（邮箱/社媒）$2.00 |
| 官网正文抓取（找邮箱、判断中国货源） | `apify/website-content-crawler` | 免费 actor，只算计算单元，约 $0.35 |
| 官网联系人补全（备用） | `vdrmota/contact-info-scraper` | $2.00，走住宅代理再 +$2.00 |
| 公开页检索（`site:linkedin.com/company` 等） | `apify/google-search-scraper` | 结果 $4.50 |
| LinkedIn 公司页补全 | `logical_scrapers/linkedin-company-scraper` | 公司 $5.99 |
| Instagram 公开主页/话题 | `apify/instagram-scraper` | 记录 $2.70 |
| Facebook 公开主页 | `apify/facebook-pages-scraper` | 主页 $12.00 |

三个必须先知道的接口事实：

1. **LinkedIn actor 只吃 `companyUrls`，不能按关键词搜公司。** 要发现就得先用 `apify/google-search-scraper` 跑 `site:linkedin.com/company <关键词> <国家>`，拿到 URL 再补全。Facebook 同理（只吃 `startUrls`）。
2. **`compass/crawler-google-places` 有一个 $100/1,000 的 "lead-scraped" 计费项**（决策人补全）。必须把 `maximumLeadsEnrichmentRecords` 设为 0，只用 `scrapeContacts`（$2/1,000）拿官网邮箱，否则单轮成本会翻几十倍。
3. **`apify/website-content-crawler` 本身免费**，只耗计算单元。用它在官网正文里找邮箱和「China desk / import from China」证据，性价比最高。

Token 只放本机受保护文件 `%USERPROFILE%\.codex\apify.env`（一行 `APIFY_TOKEN=...`），不进仓库、不进对话、不进客户端。脚本只从环境变量或该文件读取，任何日志都不打印值。

每轮硬上限：地图 120 个地点（两条航线 × 1 城 × 2 词 × 30），官网 240 页，单轮花费上限 $2。按此配置单轮约 $0.72，20 个工作日约 $15/月。

### 合格线索判定：A / B 两档（2026-12-04 修订）

**首轮实测后修正（2026-12-04）**：最初要求「必须出现 China 字样」，胡志明市 40 家公司里只有 3 家过关（3/34 有官网正文）。海外代理官网基本不写中国，写的是 `import` / `FCL` / `consolidation`。A 档条件改为：**货代/报关身份 + （中国字样 或 国际进口能力）二者之一**，并用 `intentWhy` 记录是 `role+china` 还是 `role+import`。改完后同一批数据 A 档从 3 条升到 15 条。

「有效客」= 货代/报关行身份 + 中国货源证据 + 至少一条真实联系方式。Google Maps 的文本通常只写业务类别，不写中国，因此必须分档，不能一刀切：

| 档 | 条件 | 去向 |
|---|---|---|
| A | 命中货代类角色词，且出现中国信号（china、china desk、shenzhen/ningbo 等） | `<lane>-leads.jsonl` → Excel |
| B | 只命中货代类角色词，暂无中国证据 | `<lane>-candidates.jsonl` → 交给官网抓取升档 |
| C | 命中学校/酒店/招聘/地产/保险等噪声词，或根本不是货代 | 丢弃 |

官网抓回来仍停在 B 档的不进 Excel。这样表里每一条都能回答「他为什么会从中国出货」，而不是一堆名字。

1. **分派**：按航线拆 3 个子 agent（中印红+东南亚 / 欧地+黑以 / 美加+拉美+非洲），各自跑本航线的搜索与展会源。
2. **检索**：每个 agent 用统一关键词模板（见第 5 节），每个国家至少 3 组词，产出带证据 URL 的候选。
3. **补全**：候选进入官网轻抓（首页 + 联系页最多 3 页），抽取邮箱/电话/图标。
4. **去重**：与中心公海（name_key + country + 邮箱）比对，重复的只更新，不进表；agent 之间按公司名+国家去重。
5. **打分**：邮箱 3 分、官网 2 分、负责人 1 分、航线匹配 2 分；< 3 分不进表。
6. **出表**：写 `leads-YYYY-MM-DD.xlsx`，附一页"渠道说明"记录每个源抓到多少、被去重多少。
7. **复盘**：把本轮条数、重复率、来源分布写进 `runs.jsonl`，连续三天低于门槛就在提示里报警。

## 4. 输出表头（Prospector 导入格式）

| 列 | 必填 | 说明 |
|---|---|---|
| companyName | 是 | 公司名，保留原语言 |
| country | 是 | ISO2，如 VN / AE / BR |
| customerType | 否 | 代理 / 直客；拓客默认填"代理" |
| website | 否 | 官网，带协议 |
| name | 否 | 联系人姓名，没有就留空，不猜 |
| title | 否 | 岗位，来自页面原文 |
| phone | 否 | 公司电话，保留国家区号 |
| email | 否 | 必须是从页面/接口真实取到的地址，不推测 |
| sourceLevel1 | 是 | 渠道：外贸公社 / FIATA / Freightnet / 展会 / 官网 / 搜索 / 招聘信号 |
| sourceLevel2 | 否 | 细分：国家+关键词，或展会名 |

下游：导入后走现有线索分配与去重网关，不新增写入口。

## 5. 关键词模板

- 英文通用：`freight forwarder <city> <country>`、`customs broker <country>`、`NVOCC <country>`、`project cargo forwarder <country>`、`air freight agent <country>`。
- 航线补充：中印红加 `red sea shipping agent`、`india customs clearance`；黑以加 `black sea forwarding`、`israel customs broker`；拉美加 `agente de carga <country>`、`despachante aduaneiro`；非洲加 `clearing and forwarding <country>`。
- 社媒：`#freightforwarder`、`#logistics`、`#shipping` + 国家名；LinkedIn 搜 `<country> freight forwarder` 公司页。
- 展会：Transport Logistic（慕尼黑/上海）、LogiMAT、Canton Fair、TIL（拉美）、Breakbulk。

## 6. 子 agent 契约

每个子 agent 只做本航线，返回 JSON Lines，一行一条：

```json
{"companyName":"...","country":"VN","website":"https://...","name":"","title":"","phone":"+84 ...","email":"...","sourceLevel1":"搜索","sourceLevel2":"VN freight forwarder","evidence":"https://..."}
```

硬约束：没有 evidence 的行不要；没有真实邮箱就留空；不确定的字段留空；单轮单 agent 最多 120 条。

## 7. 定时任务

- 时间：工作日 08:30（Asia/Shanghai）。
- 范围：七条航线轮转，每天重点 2–3 条，避免每天全量重复。
- 主攻优先：拉美、欧地每个工作日至少安排一条；周二同时安排两条主攻，次攻和观察只补剩余名额。
- 产物目录：`.work/lead-hunt/YYYY-MM-DD/`，含各 agent 原始 JSONL 与合并后的 xlsx。
- 失败策略：单渠道失败不阻塞其它渠道；全部失败才在通知里报警。

## 8. 合规与频率

- 只访问公开页面与公开检索；登录墙后的内容不抓。
- 单域名每秒不超过 1 个请求，单轮单域名不超过 50 页；遵守 robots。
- 社媒只产出链接和关键词清单，页面内容由销售人工查看。
- 线索里保留 evidence URL，可追溯到原始页面。
