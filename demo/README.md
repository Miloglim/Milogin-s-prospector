# Prospector 交互演示

给领导验收用的纯前端演示，复用 Prospector 渲染层真实页面、布局和交互，只把 Electron IPC 与中心接口替换为内存 Mock 数据。

## 范围

- 任务、收件箱、线索编排、外贸导航、查询器、公海线索库、候选库、联系人/公司/分配线索、我的工作台/团队、运价库、发送中心、消息中心、账号资料、设置。
- 数据均为示例：12 位联系人、10 封邮件、12 条运价、3 个开发任务、4 条消息等。
- 不接生产数据库、不发真实邮件、不打开外部网站、不读取真实凭据。

## 本地运行

```powershell
npm run demo:dev
```

打开 `http://localhost:5190/`。

## 今日工作布局 Demo

打开 `http://localhost:5190/?surface=workbench`。

演示包含任务筛选、当前任务详情、Navigator 报价选择、钉钉消息、上下文助手、智能回复、黑名单规则和发送确认；数据均为内存 Mock，不会发信或写入 CRM。

## 构建

```powershell
npm run demo:build
```

产物在 `demo-dist/`，可直接放到任意静态目录。

## Navigator 承载

已部署到 Navigator 的 `Database/web/prospector-demo/`，并由 `manual_server.py` 提供只读静态路由：

```
/prospector-demo/
```

生产域名示例：`https://rates-office.47.96.159.26.sslip.io/prospector-demo/`

路由只允许读取 `web/prospector-demo/` 目录内的文件，并拒绝目录穿越。

## 冒烟检查

```powershell
node demo/scripts/smoke.mjs
```

可通过 `DEMO_BASE` 指向其他静态地址。

今日工作 Demo 的桌面、窄屏和交互截图检查：

```powershell
node demo/scripts/workbench-shot.mjs .work/demo-workbench
```
