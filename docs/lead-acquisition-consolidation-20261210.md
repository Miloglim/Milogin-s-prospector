# 外部拓客链路整合（2026-12-10）

## 单一归属

- 唯一线索池：Prospector 中心公海 `crm_lead_source_pool`。
- 唯一采集入口：`tools/source-hub`。
- Excel 是公海的导出格式，不是第二份线索库。
- `tools/lead-hunt` 不再负责自动发现；Apify 仅保留为未来可选适配器，默认停用。

## 链路

`FIATA / Freightnet / CSV（后续可加其它源） -> source-hub 统一解析与去重 -> Prospector 公海 -> Excel 导出 / Prospector 筛选 -> Agent 背调与分档`

## Skill 借鉴

| 外部 Skill | 借鉴到 Prospector 的能力 | 当前决定 |
|---|---|---|
| [prosyo-ai/gtm-skill](https://github.com/prosyo-ai/gtm-skill) | ICP、账户分级、公司研究、开发信判断 | MIT；可选择性借鉴，不单独建拓客链 |
| [fleixweb/superleads](https://github.com/fleixweb/superleads) | 外贸客户开发、公开证据、待核实标记 | PolyForm Noncommercial；公司商业使用前先核许可，不直接安装 |
| [Atum246/keelead](https://github.com/Atum246/keelead) | 多免费源、邮箱校验、MCP | MIT 但系统过重；只借鉴源适配与校验边界 |
| [eracle/OpenOutreach](https://github.com/eracle/OpenOutreach) | ICP 判定、解释匹配原因、人工发送闸门 | 依赖 licensed data provider 和付费邮箱查询；不接入 |
| [gmapsscraper/google-maps-agent-skills](https://github.com/gmapsscraper/google-maps-agent-skills) | Google Maps 线索流程 | 依赖付费 API；跳过 |

## 实施边界

- 采集器只采集公开数据，不登录、不绕验证码、不伪造邮箱。
- Agent 只处理已经进入公海的线索，输出背调、匹配理由、优先级、待核实项；不另生成名单。
- 真正外发仍必须经过人工确认。
- 后续接入 Skill 时，优先实现“公海线索批量背调/分级”能力，而不是再做一套发现器。
