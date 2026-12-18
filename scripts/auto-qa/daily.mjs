#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog, REPO_ROOT } from "./catalog.mjs";

const WORK_DIR = path.join(REPO_ROOT, ".work", "auto-qa");
const LEDGER_PATH = path.join(WORK_DIR, "case-ledger.json");
const ARCHIVE_ROOT = path.join(REPO_ROOT, "docs", "auto-qa", "cases");
const DEFAULT_QUOTA = 12;
const TAG = "qa-daily";

const BEHAVIORS = [
  ["idempotent", "重复提交同一操作，第二次不产生重复数据、不重复扣次"],
  ["cancel", "操作中途取消或返回，不残留半成品状态"],
  ["offline", "断网或中心不可达时给出明确错误，恢复后能重新加载"],
  ["account-switch", "切换账号后看不到上一个账号的数据"],
  ["empty", "空列表、空搜索、无结果时的界面与返回结构"],
  ["long-input", "超长输入和特殊字符不崩溃、不静默截断成错误数据"],
  ["permission", "无权限账号直接打开深链被拒绝或回到允许页面"],
];

function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

function slug(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
}

function rel(full) {
  return path.relative(REPO_ROOT, full).replaceAll("\\", "/");
}

function loadLedger() {
  return readJson(LEDGER_PATH, { version: 1, updatedAt: null, scenarios: {}, plans: {}, archives: {} });
}

function testSources() {
  const files = [];
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.test\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(REPO_ROOT, "tests"));
  return files.map(file => ({ file: rel(file), source: fs.readFileSync(file, "utf8") }));
}

function candidates(catalog, ledger, sources) {
  const coveredByReference = channel => sources.some(item => item.source.includes(channel));
  const taken = id => {
    const entry = ledger.scenarios[id];
    if (!entry || entry.status === "open") return false;
    // A plan that was generated but never written must not disappear forever.
    const stale = entry.status === "planned" && entry.date && Date.now() - Date.parse(entry.date) > 3 * 86_400_000;
    return !stale;
  };
  const out = [];
  for (const feature of catalog.features) {
    if (feature.id === "other") continue;
    const target = `tests/auto-qa/${feature.id}-daily.test.ts`;
    for (const channel of feature.channels) {
      const base = `ipc:${channel.channel}`;
      if (!coveredByReference(channel.channel) && !taken(`${base}:happy`)) {
        out.push({ id: `${base}:happy`, feature: feature.id, kind: "ipc-happy", target, title: `${channel.channel} 正常调用`, requirement: `调用真实处理器或核心函数，断言返回 ok:true 和 data 的具体结构；不能只断言函数存在。` });
      }
      if (!taken(`${base}:invalid`)) {
        out.push({ id: `${base}:invalid`, feature: feature.id, kind: "ipc-invalid", target, title: `${channel.channel} 非法参数`, requirement: `传空对象、错误类型或缺失必填字段，断言返回明确错误码（如 INVALID_INPUT），且不抛裸异常、不写脏数据。` });
      }
      if (!taken(`${base}:failure`)) {
        out.push({ id: `${base}:failure`, feature: feature.id, kind: "ipc-failure", target, title: `${channel.channel} 下游失败`, requirement: `让依赖返回失败或抛错，断言调用方把它转成 {ok:false,error}，并保留可理解的原因。` });
      }
    }
    for (const route of feature.routes) {
      for (const [suffix, requirement] of [
        ["open", "直接打开该路由，断言页面关键区域渲染、没有错误边界接管。"],
        ["empty", "数据为空时打开，断言空态可见且不报错。"],
        ["deep-link", "带查询参数或详情 ID 打开深链，断言目标记录被选中或给出明确未找到提示。"],
      ]) {
        const id = `route:${route}:${suffix}`;
        if (!taken(id)) out.push({ id, feature: feature.id, kind: `route-${suffix}`, target, title: `路由 ${route} ${suffix}`, requirement });
      }
    }
    if (feature.pages.length) {
      for (const [key, requirement] of BEHAVIORS) {
        const id = `behavior:${feature.id}:${key}`;
        if (!taken(id)) out.push({ id, feature: feature.id, kind: "behavior", target, title: `${feature.title} ${key}`, requirement });
      }
    }
  }
  return out;
}

function pick(catalog, items, quota) {
  const priority = { "ipc-happy": 0, "ipc-invalid": 1, "ipc-failure": 2, "route-open": 3, "route-empty": 4, "route-deep-link": 5, behavior: 6 };
  // 缺口优先：剩余用例最多的功能先排。每轮仍按功能轮转，小功能不会被饿死。
  const remaining = feature => items.filter(item => item.feature === feature.id).length;
  const order = [...catalog.features]
    .sort((a, b) => remaining(b) - remaining(a) || a.channels.length - b.channels.length);
  const buckets = new Map(order.map(feature => [feature.id, items
    .filter(item => item.feature === feature.id)
    .sort((a, b) => (priority[a.kind] ?? 9) - (priority[b.kind] ?? 9))]));
  const picked = [];
  let round = 0;
  while (picked.length < quota) {
    let added = false;
    for (const feature of order) {
      const bucket = buckets.get(feature.id);
      if (!bucket || !bucket.length) continue;
      picked.push(bucket.shift());
      added = true;
      if (picked.length >= quota) break;
    }
    if (!added) break;
    round += 1;
    if (round > 100) break;
  }
  return picked;
}

function gapReport(quota = DEFAULT_QUOTA) {
  const catalog = buildCatalog();
  const ledger = loadLedger();
  const items = candidates(catalog, ledger, testSources());
  const rows = catalog.features
    .filter(feature => feature.id !== "other")
    .map(feature => {
      const mine = items.filter(item => item.feature === feature.id);
      const byKind = {};
      for (const item of mine) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
      return { id: feature.id, title: feature.title, channels: feature.channels.length, remaining: mine.length, byKind };
    })
    .sort((a, b) => b.remaining - a.remaining || a.id.localeCompare(b.id));
  const total = rows.reduce((sum, row) => sum + row.remaining, 0);
  const days = pace => Math.ceil(total / pace);
  const lines = [
    "# 用例缺口",
    "",
    `剩余 ${total} 条；按每天 ${quota} 条需 ${days(quota)} 天，按每天 12 条需 ${days(12)} 天，按每天 20 条需 ${days(20)} 天。`,
    "",
    "| 功能 | 通道 | 剩余 | happy | invalid | failure | 路由/行为 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const routeOrBehavior = row.remaining - (row.byKind["ipc-happy"] ?? 0) - (row.byKind["ipc-invalid"] ?? 0) - (row.byKind["ipc-failure"] ?? 0);
    lines.push(`| ${row.title} (${row.id}) | ${row.channels} | ${row.remaining} | ${row.byKind["ipc-happy"] ?? 0} | ${row.byKind["ipc-invalid"] ?? 0} | ${row.byKind["ipc-failure"] ?? 0} | ${routeOrBehavior} |`);
  }
  ensureDir(WORK_DIR);
  fs.writeFileSync(path.join(WORK_DIR, "gap.md"), lines.join("\n"), "utf8");
  console.log(JSON.stringify({ ok: true, total, quota, daysAtQuota: days(quota), daysAt12: days(12), daysAt20: days(20), rows }, null, 2));
  return { total, rows };
}

function plan(quota = DEFAULT_QUOTA) {
  const date = today();
  const catalog = buildCatalog();
  const ledger = loadLedger();
  for (const [id, entry] of Object.entries(ledger.scenarios)) {
    if (entry.date === date && entry.status === "planned") delete ledger.scenarios[id];
  }
  const items = pick(catalog, candidates(catalog, ledger, testSources()), quota);
  if (!items.length) {
    console.log(JSON.stringify({ ok: false, error: "没有可生成的场景（全部已排期），请先扩大功能清单或清理台账" }, null, 2));
    process.exitCode = 1;
    return;
  }
  ledger.plans[date] = { quota, createdAt: new Date().toISOString(), items };
  for (const item of items) ledger.scenarios[item.id] = { status: "planned", date, file: item.target };
  ledger.updatedAt = new Date().toISOString();
  writeJson(LEDGER_PATH, ledger);

  const lines = [
    `# ${date} 每日新用例计划`,
    "",
    `今天必须新增 ${items.length} 条用例；每条用例上方写一行 \`// ${TAG}:${date}\`，文件名按下面指定路径。`,
    "",
    "写之前先读对应页面、transport 和 core 源码；只写能验证真实行为的断言，不 mock 被测对象，不重复已有测试。",
    "",
  ];
  items.forEach((item, index) => {
    lines.push(`## ${index + 1}. [${item.feature}] ${item.title}`, "", `- 用例 ID：\`${item.id}\``, `- 文件：\`${item.target}\``, `- 要求：${item.requirement}`, `- 标记：\`// ${TAG}:${date}\``, "");
  });
  const durable = path.join(ARCHIVE_ROOT, date, "plan.md");
  ensureDir(path.dirname(durable));
  fs.writeFileSync(durable, lines.join("\n"), "utf8");
  ensureDir(WORK_DIR);
  fs.writeFileSync(path.join(WORK_DIR, "daily-plan.md"), lines.join("\n"), "utf8");
  console.log(JSON.stringify({ ok: true, date, quota: items.length, plan: rel(durable), items: items.map(item => ({ id: item.id, file: item.target })) }, null, 2));
}

function blockAt(source, index) {
  let depth = 0;
  let started = false;
  for (let cursor = index; cursor < source.length; cursor += 1) {
    const char = source[cursor];
    if (char === "(") { depth += 1; started = true; }
    else if (char === ")") {
      depth -= 1;
      if (started && depth === 0) return source.slice(index, cursor + 1);
    }
  }
  return null;
}

function hash(text) {
  return crypto.createHash("sha256").update(text.trim().replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
}

export function scanTaggedCases(source, date) {
  const cases = [];
  const tag = `// ${TAG}:${date}`;
  const seen = new Set();
  let from = 0;
  while (true) {
    const tagIndex = source.indexOf(tag, from);
    if (tagIndex < 0) break;
    from = tagIndex + tag.length;
    const before = source.slice(0, tagIndex);
    // 标记可以在用例体内，也可以在用例上方；先判断是否落在上一个 it 的块里，否则取标记后面的 it。
    const previous = [...before.matchAll(/\b(it|test)\(\s*(["'`])/g)].pop();
    let start = -1;
    if (previous) {
      const previousStart = previous.index + previous[1].length;
      const previousBlock = blockAt(source, previousStart);
      if (previousBlock && tagIndex <= previousStart + previousBlock.length) start = previousStart;
    }
    if (start < 0) {
      const next = source.slice(tagIndex).match(/\b(it|test)\(\s*(["'`])/);
      if (!next) continue;
      start = tagIndex + next.index + next[1].length;
    }
    const block = blockAt(source, start);
    if (!block) continue;
    const titleMatch = block.match(/\(\s*(["'`])((?:\\.|(?!\1).)*)\1/);
    const blockHash = hash(block);
    if (seen.has(blockHash)) continue;
    seen.add(blockHash);
    // Delegation-only assertions (toHaveBeenCalled*) do not prove behavior by themselves.
    const strong = /\.(toEqual|toMatchObject|toContain|toMatch|toBe|toHaveLength|toBeGreaterThan|toBeNull|toThrow)\s*\(/.test(block);
    cases.push({ title: titleMatch?.[2] ?? "(无标题)", blockHash, line: before.split(/\n/).length, strong });
  }
  return cases;
}

function snapshot(date = today()) {
  const ledger = loadLedger();
  const sources = testSources();
  const files = [];
  const cases = [];
  for (const item of sources) {
    const found = scanTaggedCases(item.source, date);
    if (!found.length) continue;
    const target = path.join(ARCHIVE_ROOT, date, "files", item.file);
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, item.source, "utf8");
    files.push({ path: item.file, sha256: hash(item.source) });
    found.forEach((entry, index) => cases.push({ caseId: `${date}-${cases.length + 1}`, title: entry.title, file: item.file, blockHash: entry.blockHash, line: entry.line, index }));
  }
  ledger.archives[date] = { createdAt: new Date().toISOString(), files, cases };
  ledger.updatedAt = new Date().toISOString();
  writeJson(LEDGER_PATH, ledger);
  writeJson(path.join(ARCHIVE_ROOT, date, "cases.json"), { date, files, cases });
  console.log(JSON.stringify({ ok: true, date, files: files.length, cases: cases.length, archive: rel(path.join(ARCHIVE_ROOT, date)) }, null, 2));
  return { files, cases };
}

export function inspectHistory() {
  const ledger = loadLedger();
  const sources = new Map(testSources().map(item => [item.file, item.source]));
  const broken = [];
  for (const [date, archive] of Object.entries(ledger.archives ?? {})) {
    for (const entry of archive.cases ?? []) {
      const source = sources.get(entry.file);
      if (!source) { broken.push({ date, title: entry.title, file: entry.file, reason: "文件不存在" }); continue; }
      const found = scanTaggedCases(source, date).find(item => item.title === entry.title);
      if (!found) { broken.push({ date, title: entry.title, file: entry.file, reason: "用例被删除或改了标题" }); continue; }
      if (found.blockHash !== entry.blockHash) broken.push({ date, title: entry.title, file: entry.file, reason: "用例内容被改动，未记录原因" });
    }
  }
  return broken;
}

function approve(date, file, reason) {
  if (!date || !file || !reason) throw new Error("approve 需要 --date、--file、--reason");
  const ledger = loadLedger();
  const archive = ledger.archives[date];
  if (!archive) throw new Error(`没有 ${date} 的归档`);
  const source = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
  const found = scanTaggedCases(source, date);
  let changed = 0;
  for (const entry of archive.cases) {
    if (entry.file !== file) continue;
    const current = found.find(item => item.title === entry.title);
    if (current && current.blockHash !== entry.blockHash) {
      entry.blockHash = current.blockHash;
      entry.approvedAt = new Date().toISOString();
      entry.approveReason = reason;
      changed += 1;
    }
  }
  ledger.updatedAt = new Date().toISOString();
  writeJson(LEDGER_PATH, ledger);
  console.log(JSON.stringify({ ok: true, date, file, changed, reason }, null, 2));
}

function rollback(date) {
  if (!date) throw new Error("rollback 需要 --date");
  const dir = path.join(ARCHIVE_ROOT, date, "files");
  if (!fs.existsSync(dir)) throw new Error(`没有 ${date} 的文件快照`);
  const restored = [];
  const walk = (base, current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(base, full);
      else {
        const target = path.join(REPO_ROOT, path.relative(base, full));
        ensureDir(path.dirname(target));
        fs.copyFileSync(full, target);
        restored.push(rel(target));
      }
    }
  };
  walk(dir, dir);
  console.log(JSON.stringify({ ok: true, date, restored, note: "已用归档覆盖对应测试文件；同文件里更晚新增的用例也会一起回退，请先核对再提交" }, null, 2));
}

function main() {
  const [command = "plan", ...rest] = process.argv.slice(2);
  const args = {};
  for (let index = 0; index < rest.length; index += 1) {
    if (!rest[index].startsWith("--")) continue;
    const key = rest[index].slice(2);
    args[key] = rest[index + 1] && !rest[index + 1].startsWith("--") ? rest[++index] : true;
  }
  if (command === "plan") {
    const requested = Number(args.quota ?? DEFAULT_QUOTA);
    plan(Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 50) : DEFAULT_QUOTA);
  }
  else if (command === "gap") gapReport(Number(args.quota ?? DEFAULT_QUOTA) || DEFAULT_QUOTA);
  else if (command === "snapshot") snapshot(args.date ?? today());
  else if (command === "approve") approve(args.date, args.file, args.reason);
  else if (command === "rollback") rollback(args.date);
  else if (command === "history") {
    const broken = inspectHistory();
    console.log(JSON.stringify({ ok: broken.length === 0, broken }, null, 2));
    if (broken.length) process.exitCode = 1;
  } else throw new Error(`未知命令 ${command}`);
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invoked) main();

export { plan, gapReport, snapshot, approve, rollback, loadLedger, testSources, today, LEDGER_PATH, DEFAULT_QUOTA, TAG };
