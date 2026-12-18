# Prospector 自动 QA 闭环

一条可重复执行的链路：功能清单 -> 自动生成契约用例 -> 跑全量测试与门禁 -> 失败分组归因 -> 隔离工作区修复 -> 回归原失败用例。

## 怎么跑

```powershell
npm run qa:loop            # 全量：契约 + 架构门禁 + typecheck + vitest
npm run qa:loop -- --fast  # 跳过 typecheck，只跑契约 + 架构 + vitest
npm run qa:loop -- --no-tests --fast  # 只验证契约与架构，几十秒出结果
npm run qa:loop:status     # 查看本次分组、下一步
npm run qa:loop:repair     # 为待修分组建隔离工作区和修复单
npm run qa:loop:catalog    # 只刷新功能清单、覆盖率和用例补写任务
```

运行产物都在 `.work/auto-qa/`（已 gitignore）：`state.json`、`report.md`、`coverage.md`、`evidence/`、`fix-requests/`、`agent-tasks/`。

## 用例从哪来

1. **契约用例（自动生成）**：从 `src/main/contract.ts` 读出全部 IPC 通道，从 `router.tsx` 读出全部路由，逐条检查处理器唯一、路由存在、没有重复注册。重复注册会让主进程启动即崩，是最值得自动盯的一类回归。
2. **回归用例（已有测试）**：`tests/` 下全部 `*.test.ts(x)` 按功能归属，结果由 vitest JSON 报告回填到每条用例。
3. **门禁用例**：`npm run check` 架构边界、`npm run typecheck` 类型检查。
4. **补写用例（缺口）**：`npm run qa:loop:catalog` 会生成 `.work/auto-qa/agent-tasks/<功能>.md`，列清该功能的页面、路由、测试文件与未被测试直接引用的通道。Codex 按任务读源码后写到 `tests/auto-qa/<功能>.test.ts`，下一轮自动纳入执行。

## 每天必须新增用例

`npm run qa:loop:daily` 生成当天的计划，默认 6 条，覆盖顺序是：没被测过的 IPC 正常路径 → 非法参数 → 下游失败 → 路由打开/空态/深链 → 重复提交、取消、断网、切换账号、空数据、超长输入、无权限等行为场景。功能按覆盖面轮转，不会一直只测同一个页面。

写好的用例必须带一行 `// qa-daily:YYYY-MM-DD`。`npm run qa:loop` 会数当天标记：不够 6 条，闭环就不过（`gate:daily-new-cases`），不会显示完成。只写 `it` 不算，断言必须验证真实返回值或状态变化。

日门禁只数强断言：用例块里必须出现 `toEqual`、`toMatchObject`、`toContain`、`toBe` 等对返回值的真实比对；只有 `toBeDefined`/`toBeTruthy` 或纯 `toHaveBeenCalled*` 的块不计入当天数量，并会在门禁摘要里标成“弱断言未计”。

闭环现在按结果退出：有失败、待执行或 open 分组时 `ok:false` 且退出码为 1；全跳过/待执行的测试文件记为 blocked，不再算通过。运行 JSON 会带 `gap`，无失败但仍有缺口时 `next.action` 是 `backlog` 而不是 `done`。

默认每天 12 条（补缺口期），可以用 `npm run qa:loop:daily -- --quota 6` 临时降速（上限 50）；当天门禁按计划里的配额判，不会卡死在某个固定数。

`npm run qa:loop:gap` 会列出还剩多少条、各功能缺口和按不同速度要跑多少天，结果写到 `.work/auto-qa/gap.md`。排期按缺口从大到小走，每轮仍在功能间轮转，小功能不会被挤掉。

## 用例快照与回滚

当天第一批新用例通过后会自动存档到 `docs/auto-qa/cases/<日期>/`：计划、完整测试文件、每条用例的标题和内容指纹。归档只写一次，之后不再覆盖。

归档目录在 `vitest.config.ts` 里排除：快照文件的相对导入按归档路径解析必然失败，而且 `npx vitest run tests/auto-qa` 的路径子串会误匹配到 `docs/auto-qa/cases/<日期>/files/tests/auto-qa`。排除只影响快照副本，正式用例仍在 `tests/auto-qa/` 正常执行。

- 历史用例被改内容、改标题或删除，闭环报 `用例历史完整性`，不通过。
- 确认是合理修改，用 `node scripts/auto-qa/daily.mjs approve --date <日期> --file <文件> --reason <原因>` 记录新指纹和原因。
- 改错了，用 `npm run qa:loop:rollback -- --date <日期>` 按当天快照恢复测试文件；同文件里更晚加的用例也会一起回退，执行前先看清提示。
- 查当前有没有历史漂移：`npm run qa:loop:history`。

## 失败怎么分

- `baseline`：`.work/auto-qa/baseline.json` 里已记录的签名，视为已知问题，不计入本次回归。
- `env`：端口/网络/数据库/模块缺失等环境问题，只记录，不改产品。
- `script`：导入解析、选择器、超时等测试脚本问题，改测试脚本。
- `product`：其余可复现失败，进入修复。

同一根因归为一组，组内保留全部失败用例。分类、根因、证据、尝试次数都在 `state.json`，不要手改。

## 修复边界

- `npm run qa:loop:repair` 默认从 `HEAD` 建隔离 worktree，并把当前工作区的已跟踪改动和 `src/server/tests/scripts/docs` 下的未跟踪文件复制进去，所以不会动你正在改的目录。
- 修复者在 worktree 里按 `fix-requests/G*.md` 操作：一次只处理一个根因，不改断言、不跳用例、不加依赖、不做迁移。
- 修完执行 `node scripts/auto-qa/loop.mjs verify --group G1 --worktree <隔离目录>`；只有原失败用例回归通过才算关闭。两次仍失败转人工，按 `upload-test-bugs` 提交。
- 修复只在隔离区生效，是否合并回主工作区由人决定。

## 定时执行

用 Codex 自动化每天跑一次：执行 `npm run qa:loop`，有 `product` 分组就 `repair`、修复、`verify`，最后只汇报新增失败、修复结果和未解决分组。没有新增失败时保持安静，不发日常问候。

## 不做什么

- 不把局部测试通过说成业务验收；真实邮箱、真实外发、生产写入仍按原边界单独验证。
- 不自动推送、不自动发布 `pr`/`pro`。
