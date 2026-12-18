# 询价待补充一站式工作区

## 目标

- 在当前待办详情内核对完整邮件原文。
- 对照 AI 提取的运输信息并允许修正、重新查价。
- 以 Navigator 风格列表直接选择候选运价，不再跳回收件箱。
- 保持正文继续使用 `inbox:getBody`、`buildMailBodyDocument` 和现有报价 IPC，不改收件箱主链路。

## 非目标

- 不新增报价持久化字段、数据库迁移或新依赖。
- 不替换收件箱自己的询价卡，不改变真实外发和主管确认权限边界。
- 不为性能牺牲正文、主题或内嵌图片的可靠性。

## 实现

1. 将 `QuoteDetail` 改为左右两栏：左侧运输信息与完整邮件正文，右侧候选运价表。
2. 复用 `inbox:quoteRequery` 修正字段并刷新候选；复用 `inbox:quoteSelect` 原地选择。
3. 选价成功后刷新待办队列，保持在当前工作区；Mock 路径保持同样表现。
4. 抽成收件箱与报价工作区共享的正文缓存，合并并发请求并缓存短期失败结果。
5. 增加正文加载、失败重试、候选选中态与窄窗口纵向布局。
6. 移除报价详情独立标题栏，将删除、打开邮件收为底部小图标。
7. 修复空格对齐 `Pol / Pod / Commodity / Cntr type` 与 `DC/DV` 干柜解析，并自动重识别旧的核心字段为空的报价卡。

## 验证

- `npm run typecheck`
- `npx vitest run tests/unit/mail-body-cache.test.ts tests/integration/assistant-workspace-renderer.test.tsx tests/integration/inbox-center-renderer.test.tsx tests/integration/inbox-quote-card-renderer.test.tsx tests/unit/mail-body-document.test.ts`
- `npm run build`
- 启动现有开发端，检查报价详情正文、字段重查、选价不跳转和窄窗口布局。

## 风险与回滚

- 风险集中在待办详情的布局和 IPC 调用顺序；收件箱正文渲染仍使用原接口与原 body document helper。
- 回滚只需撤销 `AssistantTaskWorkspace`、对应样式和选价回调改动，不涉及数据库或中心迁移。
