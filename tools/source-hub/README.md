# 信息源采集控制台

独立于 Prospector 界面的采集工具：配置信息源、检测连通性、按计划定时拉取，结果写进中心公海 `crm_lead_source_pool`。

这是外部线索采集的唯一入口。定时任务、页面采集和 Excel 都使用同一套 source-hub 配置与同一份 Prospector 公海，不再另跑一条独立拓客流水线。

## 启动

```
npm run hub
```

默认打开 http://127.0.0.1:8791 ，只监听本机。端口被占用时自动顺延到 8800，也可 `node tools/source-hub/server.mjs --port=8795` 指定。

依赖两个前提：

- `npm run crm:pg:build` 已执行（复用 `dist-server` 的名录解析、归一与写库代码，保证与 Prospector 同一口径）。
- 中心库配置存在：自动跟随桌面端实际连接的中心（`assets/center.json` 或 `PROSPECTOR_CENTER_URL`），按中心 Origin 匹配 `C:\ProgramData\MiloginCenter\deployment.json`（安装版中心）或 `.work/pg-crm/online.json`（测试中心），再读取对应数据库配置。这样采集结果和 Prospector「公海线索」落在同一张表。也可用环境变量 `SOURCE_HUB_PG` 显式指定配置文件，支持测试格式和安装版 `postgres.json` 格式。

## 命令行

定时任务使用同一采集引擎，不再调用 Apify 或 `tools/lead-hunt` 的发现逻辑：

```bash
# 免费 FIATA：按航线国家拉取，写入公海，再从同一公海导出 Excel
node tools/source-hub/cli.mjs pull --source fiata --lane latam --countries PE,CL --out .work/source-hub/2026-12-10/latam.xlsx

# 只拉取，不导出
node tools/source-hub/cli.mjs run --source fiata --countries PE --dry-run

# 只从当前公海导出
node tools/source-hub/cli.mjs export --lane eu --out .work/source-hub/2026-12-10/eu.xlsx
```

`pull` 的 Excel 来自刚写入同一中心公海的数据，不是第二份名单；Prospector 页面看到的是同一批线索。

## 界面

- 顶部两个页签：「采集源」管采集，「公海线索」直接调取 Prospector 公海（关键词/国家/来源/只看有邮箱，点行展开全部邮箱、电话、负责人、地址与贸易信息）。列表为续页加载：滚到底自动加载下一页，单次会话最多自动加载 1,000 条，之后点底部提示继续加载，避免一次渲染上万行。
- 采集源表：启用开关、类型、计划（间隔 + 下次运行）、最近运行、抓取数、有邮箱数、操作。
- 试跑：抓取并解析，不写库；需登录/待适配的源只做地址连通性检测。
- 立即拉取：抓取并写入公海。
- 配置：改名称、间隔小时、国家范围、CSV 地址。
- 运行记录与实时日志：每次运行的时间、结果、耗时、抓取数；失败原因直接写在行内。
- 公海线索页新增“导出 Excel”，导出当前筛选结果，字段直接使用 Prospector 导入表头。

## 计划任务

控制台进程在跑时才会按间隔执行；进程退出即停止。需要常驻时用 Windows 任务计划程序在开机时执行 `npm run hub`（工作目录为本仓库）。

## 增量与去重

- 分片：`shardDays`（FIATA 默认 7）把国家列表切成 N 份，每次只抓一份，游标自动前进，N 次轮完全部；`--full` 或把 shardDays 设为 1 才是全量。
- 页面级：解析结果哈希与上次相同就整页跳过，不写库。
- 行级：每行存 `content_hash`，只更新真正变化的行；未变的行连时间戳都不动。

## 加新源

1. 在 `lib/sources.mjs` 的 `DEFAULT_SOURCES` 加一条（id、kind、默认间隔、说明）。已存在的 `data/sources.json` 会自动补齐缺失条目，不会覆盖你改过的配置。
2. 在 `lib/runner.mjs` 的 `runSource()` 加一个 `kind` 分支，返回 `{ fetched, written, withEmail, withPerson, steps }`。
3. 写库统一走 `writeRows()` → `PostgresLeadSourcePoolRepository.importDirectory()`，不要另写 upsert。

## 数据边界

- 只抓公开可匿名访问的页面；登录后才有内容的源标为“需登录”，不自动抓。
- 名录行自带 `source`，公海按来源筛选；同名同国会合并成一条，重复导入只更新。
- 不保存整页 HTML，只保存归一后的字段。
