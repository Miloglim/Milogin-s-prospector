# 拓客工作簿生成器

> 已整合：外部线索发现与采集统一由 `tools/source-hub` 负责，结果进入 Prospector 公海并由 source-hub 导出 Excel。本目录不再作为第二条拓客流水线；其中 `lanes.mjs`、`qualify.mjs` 仅作为航线/分档兼容模块，定时任务不再调用 Apify 发现。

外部拓客流水线三个脚本，全程只写文件，不碰数据库：

> 2026-12-10 起按用户要求暂停 Apify 及其他按次/按额度计费通道。没有非额度自动发现源时，定时任务应直接报 0 产出，不调用 `maps`/`crawl`，不主动重试 402。只有用户明确恢复后才重新启用下列命令。

| 脚本 | 作用 |
|---|---|
| `lanes.mjs` | 七条航线的城市清单、搜索词、工作日轮转（纯数据） |
| `qualify.mjs` | 中国贸易意图分档（A 合格 / B 待补证 / C 丢弃）、邮箱抽取 |
| `apify.mjs` | 跑 Apify actor：`verify` 查 token 与余额，`maps` 抓公司，`crawl` 补官网 |
| `make-workbook.mjs` | 多个 JSONL 合并成 Prospector 可导入的 Excel |

```bash
node tools/lead-hunt/apify.mjs verify
node tools/lead-hunt/apify.mjs maps --lane sea --max-cities 1 --cap 30 --dry-run
node tools/lead-hunt/apify.mjs maps --lane sea --max-cities 1 --cap 30
node tools/lead-hunt/apify.mjs crawl --file .work/lead-hunt/2026-12-05/sea-candidates.jsonl
node tools/lead-hunt/make-workbook.mjs .work/lead-hunt/2026-12-05/*-leads.jsonl --out .work/lead-hunt/2026-12-05/leads.xlsx
```

`APIFY_TOKEN` 放 `%USERPROFILE%\.codex\apify.env`，一行 `APIFY_TOKEN=...`；也可用 `--token-file <path>` 指定。密钥永不进入仓库、日志和对话。

`maps` 输出两个文件：`<lane>-leads.jsonl` 是 A 档，直接进 Excel；`<lane>-candidates.jsonl` 是 B 档，只匹配货代身份但还没中国证据，交给 `crawl` 升档。`.work/lead-hunt/seen.json` 是跨天公司+域名去重索引，别删。

把子 agent 产出的 JSONL 合并成 Prospector 可直接导入的 Excel。

```
node tools/lead-hunt/make-workbook.mjs a.jsonl b.jsonl --out .work/lead-hunt/2026-12-05/leads.xlsx
```

输入一行一条 JSON：

```json
{"companyName":"...","country":"VN","website":"https://...","name":"","title":"","phone":"+84 ...","email":"...","sourceLevel1":"搜索","sourceLevel2":"VN freight forwarder","evidence":"https://..."}
```

规则：

- 公司名 + 两位国家代码必填，否则丢弃；
- 邮箱只接受页面/接口真实取到的地址，不合法直接留空；
- 同名同国会合并（忽略 Ltd/Limited/GmbH 等后缀），保留信息更全的一条；
- 没有邮箱、电话、官网三者之一的公司不进表；
- 输出两个 sheet：「线索」是导入格式，「渠道说明」记录条数与来源分布。

表头固定为：companyName, country, customerType, website, name, title, phone, email, sourceLevel1, sourceLevel2。
