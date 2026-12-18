# 拓客链路分阶段落地计划（2026-12-04）

## 0. 现状核对（先说清楚哪些已经做了）

报告里写「领取未做」是错的。`src/renderer/pages/leads/LeadPoolPage.tsx` 已经有：

- 行内「加入候选」按钮（第 174 行）
- 多选后底部批量「加入候选库」（第 202-207 行）
- 状态筛选：全部 / 重复 / 客户库同名 / 已在候选库 / 唯一

真正缺的是三块，按依赖顺序排：

| 阶段 | 缺口 | 影响 |
|---|---|---|
| P0 | 航线维度缺失 | 销售无法按自己航线筛，主管无法统计覆盖率 |
| P0 | 外部来源未纳入契约 | `SOURCES` 白名单只有 tradesparq/fiata/directory，按来源筛 'custom-csv' 会报 INVALID_INPUT；UI 来源标签不认识它 |
| P1 | 国家冲突无拦截 | 越南业务、加州地址的公司被当成 VN 线索 |
| P2 | 领取代价与回流缺失 | 谁领的没留痕，回复/退信/成单不回写线索质量 |

## 阶段一（P0）：航线维度 + 外部来源入契约

### 涉及区块

| 区块 | 文件 | 改什么 |
|---|---|---|
| 契约 | `server/core/lead-source-pool.ts` | 新增 `lane` 过滤与行字段；`SOURCES` 加 `external`；导出 `LEAD_SOURCE_LANES` |
| 目录行类型 | `server/core/lead-directory.ts` | `LeadDirectoryRow` 增加 `lane?: string` |
| 仓储 | `server/adapters/postgres/lead-source-pool-repository.ts` | 迁移加 `lane` 列；BASE_SQL 选出 lane；筛选加 lane；写入带 lane |
| 导入器 | `tools/source-hub/lib/runner.mjs` | CSV 支持 `lane` 列；写库时带 lane |
| 界面 | `src/renderer/pages/leads/LeadPoolPage.tsx` | 航线筛选下拉；来源标签补 `external → 外部采集` |

### 契约细节

```ts
export const LEAD_SOURCE_LANES = ['', 'sea', 'mir', 'eu', 'bsi', 'na', 'latam', 'af'] as const;
// filter 增加 lane: string；row 增加 lane?: string
const SOURCES = new Set(['', 'tradesparq', 'fiata', 'directory', 'external']);
```

规则：`lane` 为空表示未归类，筛选 `''` 返回全部。非法值返回 `INVALID_INPUT`，与现有 status/segment/source 校验保持同一风格。

### 迁移

```sql
ALTER TABLE crm_lead_source_pool ADD COLUMN IF NOT EXISTS lane text;
CREATE INDEX IF NOT EXISTS crm_lead_source_pool_lane ON crm_lead_source_pool(lane, country_key);
```

ON CONFLICT 时 `lane = COALESCE(EXCLUDED.lane, crm_lead_source_pool.lane)`，不让空值覆盖已有航线。

### 测试

- `tests/unit/lead-source-pool-contract.test.ts`：合法 lane 通过；非法 lane 报 INVALID_INPUT；`source=external` 通过；空 lane 不过滤。
- 仓储：插入两条不同 lane，按 lane 过滤只回一条；重复导入同公司时旧 lane 不被空值覆盖。
- 界面：`LeadPoolPage` 渲染测试，选航线后请求参数带 lane；`custom-csv` 行显示「外部采集」。

### 冒烟

1. `npm run typecheck`、`npm run build`
2. 源 hub 用 `.work/lead-hunt/2026-12-04/pool-import.csv`（补 lane 列）重跑一次，期望 `updated 43`
3. `/api/pool?lane=sea` 只回东南亚线索；不带 lane 回全量 5,580
4. 打开公海页面，选「东南亚」，列表条数与接口一致

## 阶段二（P1）：国家冲突拦截

**执行结果（2026-12-04，已完成并验收）**

| 项目 | 结果 |
|---|---|
| 检测规则 | `server/core/lead-country.ts`：地址出现他国国名，或「美国州名 + 5 位邮编」「加拿大省名 + 邮编」与声明国家冲突时标记 |
| 契约 | `LeadSourcePoolFilter.review`（'' / 'country-mismatch'）、`LeadSourcePoolRow.reviewFlag` |
| 仓储 | `review_flag` 列迁移；导入时自动计算；筛选支持；UPDATE 条件纳入标记变化，保证幂等 |
| 采集台 | `/api/pool` 支持 `review` 参数，并返回 `reviewFlag` |
| 界面 | 「待确认」复选框筛选 + 行内警示标签（子 agent） |
| 测试 | 18 项通过（新增 6 项检测规则用例 + 2 项界面用例） |
| 静态 | `tsc --noEmit` 0 错误；架构检查 340 文件通过 |
| 冒烟 | 43 家重导：首次 `updated 1`（仅 BACHVIETGROUP 被标），再次运行 `updated 0 / unchanged 43`；`review=country-mismatch` 精确返回 1 家 |

已知边界：只在地址里能识别出国家（或美国州+邮编、加拿大省+邮编）时才判定；地址完全不含国家信息的保持不标记，宁可漏判不误判。

### 设计

导入时比较「地址里的国家」与「目标国家」。不一致时不丢数据，标记待确认：

- `LeadDirectoryRow` 增加 `reviewFlag?: 'country-mismatch'`
- 池表增加 `review_flag text`
- 公海页面新增筛选「待确认」，并在行上显示标记

国家识别用地址尾段匹配国家名表（英文 + 常见本地写法），匹配不到则不标记，避免误伤。

### 测试

- 单测：`938/180 Nguyễn Thị Định, Hồ Chí Minh, Vietnam` + country=VN → 不标记；
  `Anton Blvd, Costa Mesa, California, 92626` + country=VN → 标记 country-mismatch。
- 冒烟：重跑导入，BACHVIETGROUP 那类行在公海上出现「待确认」标记，条数不变。

## 阶段三（P2）：领取留痕与回流

**执行结果（2026-12-04，上半段已完成；下半段回流未做）**

核对后发现候选库表已有 `owner_user_id` / `created_by` / `created_at`，领取留痕的数据本来就存在，缺的是「冲突不可见」和「时间不展示」。因此没有新增列：

| 项目 | 结果 |
|---|---|
| 契约 | `LeadCandidate.mine?: boolean`（false = 已被其他账号先领） |
| 仓储 | `add` 用 `RETURNING (xmax = 0)` 区分新增/命中已有，并按当前账号计算 `mine`；list 同样带 `mine` |
| 公海页 | 冲突计入单独计数，提示改为「已加入 N 家，M 家已被他人领取」，不再用成功提示掩盖（子 agent） |
| 候选页 | 列表新增「领取时间」列，直接用 `createdAt` |
| 测试 | 19 项通过，含冲突提示用例 |
| 静态 | `tsc --noEmit` 0 错误；架构检查通过 |
| 数据层验证 | 事务内 A 账号插入 → B 账号 upsert：`inserted=false`、归属仍为 A、`mine=false`；已回滚，未留测试数据 |

**下半段（回流）执行结果（2026-12-04，已完成）**

核对后发现中心已有全部事实：`crm_contact_mail_events`（kind = sent/replied/bounced/autoreply）和 `crm_customers.relationship_stage`。因此不建新表、不写新事件，读取时派生：

```sql
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE m.kind = 'replied') AS replies,
         count(*) FILTER (WHERE m.kind = 'bounced') AS bounces
  FROM crm_contact_mail_events m
  WHERE lower(btrim(m.from_email)) IN (SELECT lower(e.value) FROM jsonb_array_elements_text(p.emails) e)
) mf ON true
```

`heat = 回复×3 + (在报价/试单/合作/赢单 ? 10 : 0) − 退信×2`，只在读取时计算。客户与联系人通过 `company_id` 关联（`contacts` 没有 `customer_id` 列，这是踩到的第一个坑）。

| 项目 | 结果 |
|---|---|
| 契约 | `replyCount / bounceCount / inDeal / heat` 四个可选字段 |
| 仓储 + 采集台 | 两处 SQL 同步加 LATERAL 聚合与在谈判断 |
| 界面 | 公海列表新增「热度」列，正负配色，悬停显示构成（子 agent） |
| 测试 | 20 项通过（新增 1 项热度渲染用例） |
| 静态 | `tsc --noEmit` 0 错误；340 文件架构检查通过 |
| 真实验证 | 对 ANF 临时插入 1 条 replied + 1 条 bounced：热度 0 → 1（+3−2），删除后回到 0，行已删净 |
| 性能 | 单页 5 行 256ms，50 行 115ms；5,580 行全库统计未变慢到不可用 |

**环境更正**：采集台实际写入的是 `C:\ProgramData\MiloginCenter` 指向的本地中心（127.0.0.1:55846 / milogin_center），界面 `/api/center-check` 标注为「生产中心」，不是此前以为的测试库（55843 / prospector_crm_test）。43 家线索与 `lane`、`review_flag` 两列的迁移都落在这个库上。迁移是 `ADD COLUMN IF NOT EXISTS`，可空，属增量改动。

### 设计

1. 领取留痕：候选库 `add` 已绑定 owner，补 `claimed_at` 与 `pool_com_id` 两个字段，用于「谁在什么时候从公海领了哪家」。不改归属规则。
2. 回流：退信 / 回复 / 成单三类事件写 `crm_lead_quality_events`（com_id、event、occurred_at、source），再派生出线索质量分：
   `score = 回复×3 + 成单×10 − 退信×2`，只在读取时派生，不存冗余状态。
3. 公海行增加「热度」列，按 score 排序可选。

### 测试

- 事件幂等：同一封邮件重复回调只记一次。
- 派生正确：退信 2 次 + 回复 1 次 → score = 3 − 4 = −1。
- 冒烟：手动写入 3 条事件，公海列表热度列随之变化，不改公司原始字段。

## 执行分工

## 阶段四：航线权重与主次拓客（2026-12-06）

**首次自动化实跑（2026-12-07 08:30）**：欧地（汉堡 39 + 鹿特丹 49）+ 东南亚（胡志明 12 + 海防 24），成品 36 条，30 条有邮箱（83%），免费邮箱仅 1 条。质量抽查：Blue Water Shipping、FPS Famous Pacific、Oceanair、Codirex、APL Logistics、KWR Customs 等均可对上。

二次审查发现的问题与处理：

1. **城市总是从清单第一位开始**：胡志明被连续命中，产出降到 12 家（上限 40）。改为按日期偏移轮换城市窗口（`rotateCities`），并保留「近 30 天新公司占比低于 20% 即跳过」的枯竭判断。次日计划自动变为安特卫普/勒阿弗尔，下周一海防之后轮到曼谷/林查班。
2. **5 条邮箱域名与官网不一致**（Cross Freight、Ozer、NEAT、T-WAY、NTC 用 gmail）。判断为集团域名或本地服务商，按「不能收太窄」保留，不做过滤，也不自动删除。
3. 关键词堆砌名与建站程序邮箱（typo3@coding.ms）已在此前修复。

验证：typecheck 0 错误、340 文件架构检查通过、航线优先级一致性测试 3 项通过（含轮换用例）。

业务前提：主做海外代理、约 80% FOB，美加航线属另一个团队。

| 优先级 | 航线 | 每词条数 | 城市数 |
|---|---|---|---|
| 主攻 1 | 欧地 eu、拉美 latam | 30 | 2 |
| 次攻 2 | 东南亚 sea、中印红 mir、黑以 bsi | 20 | 2 |
| 观察 3 | 非洲 af | 15 | 1 |
| 不投 4 | 美加 na | 0 | 0（不抓） |

2026-12-06 用户更正：拉美、欧地为主攻。轮转同时改为每周至少各出现两次：
周一 eu+sea、周二 latam+mir、周三 eu+bsi、周四 latam+af、周五 eu+latam。

优先级只在 `server/core/lead-source-pool.ts` 定义一次，`lanePriorityCase()` 生成排序 SQL，采集台通过 dist 读取同一份；`tests/unit/lane-priority-consistency.test.ts` 校验 `lanes.mjs` 与它不漂移。

汉堡实测（主攻航线验证）：40 家 → A 档 14 条（13 条有邮箱），入池 37 家，公海首页前 5 条全部为 eu / prio 1，排在东南亚之前。抓到一个脏数据 `ALS Customs Services` 的邮箱是 `typo3@coding.ms`（建站程序作者），已加垃圾邮箱黑名单并从池中清除该值。

落地：

- `tools/lead-hunt/lanes.mjs` 增加 `priority` / `CAP_BY_PRIORITY` / `planFor()`，定时任务改为按它输出的城市与条数执行，不再写死轮转。
- 公海查询排序：航线优先级 → 有邮箱优先 → 有回复优先 → 最近出现。桌面端与采集台两处 SQL 同步。
- 行上新增「主攻 / 次攻 / 观察 / 不投」标签（子 agent）。
- `qualify.mjs` 增加关键词堆砌名过滤（如 `SHIPPING / IMPORT EXPORT / CUSTOMS BROKER...` 判为噪声）。

验证：17 项测试通过；typecheck 0 错误；`lane=sea` 94 条中带邮箱的 43 家排在最前；跨航线时 sea 整体排在其它航线前；周二计划输出 eu+bsi 各 2 城 20 条。

未解决：`Siam Shipping` 邮箱域名是 docshipper.com、公司名与域名不一致，暂未加「邮箱域名与官网域名不符」的校验；带地名前缀的公司名（`Thailand, Bangkok Mainfreight Ocean`）未做清洗。

| 阶段 | 负责 | 写集 |
|---|---|---|
| 一 | 主 agent（契约与迁移先行） | core / repository |
| 一 | 子 agent A | `tools/source-hub/lib/runner.mjs` 及相关测试 |
| 一 | 子 agent B | `src/renderer/pages/leads/LeadPoolPage.tsx` 及相关测试 |
| 二 | 待阶段一验收后派 | 导入器 + 契约 |
| 三 | 待阶段二验收后派 | 候选库仓储 + 新表 |

## 阶段一执行结果（2026-12-04）

已完成并验收。

| 项目 | 结果 |
|---|---|
| 契约 | `LEAD_SOURCE_LANES`、`source=external`、`lane` 过滤与行字段；非法 lane 返回 INVALID_INPUT |
| 目录行 | `LeadDirectoryRow.lane?`，并纳入 `content_hash`（否则只改航线会被判未变） |
| 仓储 | `lane` 列迁移 + `(lane, country_key)` 索引；写入 `COALESCE` 不覆盖已有航线；source 归一 `custom-csv → external` |
| 导入器 | CSV 支持「航线/lane/trade_lane」列，非法值置空不丢行（子 agent A） |
| 采集台 | `/api/pool` 支持 lane，并统一来源归一（原实现是另一套 SQL，缺 lane 也不认 custom-csv） |
| 界面 | 航线下拉 + 外部采集标签 + 航线小标签（子 agent B） |
| 测试 | 10 项通过：契约 4、导入器 3、公海渲染 2、目录渲染 1 |
| 静态 | `tsc --noEmit` 0 错误；`npm run check` 336 文件架构检查通过 |
| 冒烟 | 43 家重导 `updated 43`；`lane=sea` 回 43、`lane=eu` 回 0、不带 lane 回 5,580 |

两个过程中发现的问题，均已修复：

1. `content_hash` 未包含 lane，只修正航线时会被误判为未变化。
2. 采集台的公海查询与桌面端仓储是两套 SQL，单独改仓储不会生效，必须同时改 `listPool`。

子 agent 一律只改自己写集内的文件，不碰契约层；契约以本文件为准。
