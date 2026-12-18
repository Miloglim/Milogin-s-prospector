#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildCatalog, REPO_ROOT } from "./catalog.mjs";
import { DEFAULT_QUOTA, TAG, gapReport, inspectHistory, loadLedger, scanTaggedCases, snapshot, testSources, today } from "./daily.mjs";

const WORK_DIR = path.join(REPO_ROOT, ".work", "auto-qa");
const STATE_PATH = path.join(WORK_DIR, "state.json");
const BASELINE_PATH = path.join(WORK_DIR, "baseline.json");
const CATALOG_PATH = path.join(WORK_DIR, "catalog.json");
const VITEST_JSON = path.join(WORK_DIR, "vitest-latest.json");
const EVIDENCE_DIR = path.join(WORK_DIR, "evidence");
const FIX_DIR = path.join(WORK_DIR, "fix-requests");
const STATE_VERSION = 1;
const MAX_FIX_ATTEMPTS = 2;
const LOCAL_FALLBACK_EXCLUDED = new Set(["ONLINE", "UPDATE", "WEBSITE_BROWSER", "LEAD_SOURCE"]);
const VITEST_TIMEOUT_MS = 25 * 60 * 1000;

const log = (...args) => console.log(...args);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function nowIso() {
  return new Date().toISOString();
}

function rel(full) {
  return path.relative(REPO_ROOT, full).replaceAll("\\", "/");
}

function slug(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) return null;
  const state = readJson(STATE_PATH);
  if (state.version !== STATE_VERSION) throw new Error(`state version ${state.version} unsupported`);
  return state;
}

function saveState(state) {
  state.updatedAt = nowIso();
  writeJson(STATE_PATH, state);
}

function blankState() {
  return {
    version: STATE_VERSION,
    project: "prospector",
    runId: new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14),
    startedAt: nowIso(),
    updatedAt: nowIso(),
    cases: {},
    groups: {},
    baseline: {},
    steps: [],
  };
}

function mark(state, id, feature, kind, title, status, summary, evidence = []) {
  state.cases[id] = { id, feature, kind, title, status, summary, evidence, group: state.cases[id]?.group ?? null };
}

export function buildCases(catalog) {
  const cases = [];
  for (const channel of catalog.channels) {
    cases.push({
      id: `contract:ipc:${channel.channel}`,
      feature: featureOf(catalog, channel.group),
      kind: "contract",
      title: `IPC ${channel.channel} 有唯一处理器`,
    });
  }
  for (const route of catalog.routes) {
    cases.push({ id: `contract:route:${route.path}`, feature: featureOfRoute(catalog, route.path), kind: "contract", title: `路由 ${route.path} 已声明` });
  }
  for (const feature of catalog.features) {
    for (const file of feature.testFiles) {
      cases.push({ id: `suite:${file}`, feature: feature.id, kind: "suite", title: file });
    }
  }
  cases.push({ id: "gate:architecture", feature: "desktop", kind: "gate", title: "架构边界检查 npm run check" });
  cases.push({ id: "gate:typecheck", feature: "desktop", kind: "gate", title: "类型检查 npm run typecheck" });
  cases.push({ id: "gate:daily-new-cases", feature: "desktop", kind: "gate", title: "今日必须新增用例" });
  cases.push({ id: "gate:case-history", feature: "desktop", kind: "gate", title: "历史用例指纹完整" });
  return cases;
}

function featureOf(catalog, group) {
  return catalog.features.find(feature => feature.domains.includes(group))?.id ?? "other";
}

function featureOfRoute(catalog, routePath) {
  return catalog.features.find(feature => feature.routes.includes(routePath))?.id ?? "other";
}

export function runContractChecks(catalog) {
  const results = new Map();
  const byChannel = new Map();
  for (const reg of catalog.registrations) {
    if (!reg.channel) continue;
    if (!byChannel.has(reg.channel)) byChannel.set(reg.channel, []);
    byChannel.get(reg.channel).push(reg);
  }
  for (const item of catalog.channels) {
    const id = `contract:ipc:${item.channel}`;
    const regs = byChannel.get(item.channel) ?? [];
    const real = regs.filter(reg => reg.file !== "src/main/transport/desktop-local.ipc.ts");
    if (real.length > 1) {
      results.set(id, { status: "fail", summary: `重复注册 ${real.length} 次（主进程启动会崩）`, evidence: real.map(reg => `${reg.file}:${reg.line}`) });
    } else if (real.length === 1) {
      results.set(id, { status: "pass", summary: `${real[0].file}:${real[0].line}` });
    } else if (LOCAL_FALLBACK_EXCLUDED.has(item.group)) {
      results.set(id, { status: "fail", summary: "服务端代理通道没有处理器" });
    } else {
      results.set(id, { status: "pass", summary: "本地兜底注册（locked 阶段失败关闭）" });
    }
  }
  const routePaths = new Set(catalog.routes.map(route => route.path));
  for (const route of catalog.routes) {
    const id = `contract:route:${route.path}`;
    const count = catalog.routes.filter(item => item.path === route.path).length;
    results.set(id, count > 1
      ? { status: "fail", summary: `路由重复声明 ${count} 次` }
      : { status: "pass", summary: `router.tsx:${route.line}` });
  }
  for (const item of catalog.unresolved) {
    results.set(`contract:unresolved:${slug(item.file)}:${item.line}`, { status: "fail", summary: item.text, evidence: [`${item.file}:${item.line}`] });
  }
  void routePaths;
  return results;
}

function runCommand(command, args, { cwd = REPO_ROOT, timeout = 10 * 60 * 1000 } = {}) {
  const line = [command, ...args.map(argument => /\s/.test(argument) ? `"${argument}"` : argument)].join(" ");
  const result = spawnSync(line, { cwd, shell: true, timeout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    code: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
  };
}

export function runGates(state, { typecheck = true } = {}) {
  const arch = runCommand("npm", ["run", "check"], { timeout: 120000 });
  const archEvidence = writeEvidence("gate-architecture", arch.output);
  mark(state, "gate:architecture", "desktop", "gate", "架构边界检查 npm run check",
    arch.ok ? "pass" : "fail", arch.ok ? "通过" : arch.output.split(/\r?\n/).slice(-6).join(" | "), arch.ok ? [] : [archEvidence]);

  if (!typecheck) {
    mark(state, "gate:typecheck", "desktop", "gate", "类型检查 npm run typecheck", "blocked", "本次 --fast 跳过");
    return;
  }
  const types = runCommand("npm", ["run", "typecheck"], { timeout: 15 * 60 * 1000 });
  const typeEvidence = writeEvidence("gate-typecheck", types.output);
  mark(state, "gate:typecheck", "desktop", "gate", "类型检查 npm run typecheck",
    types.ok ? "pass" : "fail", types.ok ? "通过" : firstLines(types.output, 8), types.ok ? [] : [typeEvidence]);
}

export function runCoverageGates(state) {
  const date = today();
  const ledger = loadLedger();
  const required = ledger.plans?.[date]?.quota ?? DEFAULT_QUOTA;
  let found = 0;
  let weak = 0;
  for (const item of testSources()) {
    if (!item.file.startsWith("tests/auto-qa/")) continue;
    for (const entry of scanTaggedCases(item.source, date)) {
      if (entry.strong) found += 1;
      else weak += 1;
    }
  }
  const enough = found >= required;
  mark(state, "gate:daily-new-cases", "desktop", "gate", "今日必须新增用例",
    enough ? "pass" : "fail",
    enough
      ? `今日新增 ${found} 条（要求 ${required}${weak ? `，另有 ${weak} 条弱断言未计` : ""}）`
      : `今日新增用例 ${found}/${required}${weak ? `（弱断言 ${weak} 条未计）` : ""}`,
    enough ? [] : [rel(path.join(WORK_DIR, "daily-plan.md"))]);
  if (!enough) state.cases["gate:daily-new-cases"].signature = `今日新增用例 ${found}/${required}`;
  if (enough && !ledger.archives?.[date]) {
    try {
      snapshot(date);
    } catch (error) {
      log(`[warn] 今日用例快照失败：${error.message}`);
    }
  }

  const broken = inspectHistory();
  const evidence = broken.length
    ? [writeEvidence("case-history", broken.map(item => `${item.date} ${item.file} ${item.title} :: ${item.reason}`).join("\n"))]
    : [];
  mark(state, "gate:case-history", "desktop", "gate", "历史用例指纹完整",
    broken.length ? "fail" : "pass",
    broken.length ? `用例历史完整性 ${broken.length} 处被改动或删除` : `历史用例指纹一致`,
    evidence);
  if (broken.length) state.cases["gate:case-history"].signature = `用例历史完整性 ${broken.length} 处被改动或删除`;
}

function firstLines(text, count) {
  return text.split(/\r?\n/).filter(Boolean).slice(0, count).join(" | ").slice(0, 600);
}

function writeEvidence(name, content) {
  ensureDir(EVIDENCE_DIR);
  const file = path.join(EVIDENCE_DIR, `${slug(name)}.log`);
  fs.writeFileSync(file, content ?? "", "utf8");
  return rel(file);
}

function stripAnsi(text) {
  return String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "");
}

export function failureSignature(messages) {
  const text = stripAnsi(messages?.[0] ?? messages ?? "");
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const first = (lines.find(line => !/^AssertionError:?\s*$/.test(line)) ?? lines[0] ?? "unknown failure").slice(0, 240);
  const frame = lines.find(line => /^(at\s+)?.*\.(ts|tsx|js|mjs):\d+/.test(line))?.replace(/:\d+:\d+\)?$/, "") ?? "";
  return `${first} @ ${frame}`.slice(0, 300);
}

export function runVitest({ files = [], cwd = REPO_ROOT } = {}) {
  ensureDir(WORK_DIR);
  const outFile = files.length ? path.join(WORK_DIR, "vitest-verify.json") : VITEST_JSON;
  const args = ["vitest", "run", "--reporter=json", `--outputFile=${outFile}`, ...files];
  const result = runCommand("npx", args, { cwd, timeout: VITEST_TIMEOUT_MS });
  if (!fs.existsSync(outFile)) {
    return { ok: false, missingReport: true, output: result.output, report: null };
  }
  return { ok: result.ok, output: result.output, report: readJson(outFile) };
}

export function suiteResults(report, state, root = REPO_ROOT) {
  const byFile = new Map();
  for (const item of report?.testResults ?? []) {
    const file = path.relative(root, item.name).replaceAll("\\", "/");
    const failures = (item.assertionResults ?? [])
      .filter(assertion => assertion.status === "failed")
      .map(assertion => ({ title: assertion.fullName ?? assertion.title, messages: assertion.failureMessages ?? [] }));
    const assertions = item.assertionResults ?? [];
    const passed = assertions.filter(assertion => assertion.status === "passed").length;
    const pending = assertions.filter(assertion => assertion.status === "pending" || assertion.status === "skipped").length;
    byFile.set(file, {
      file,
      failed: item.status === "failed" || item.status === "skipped" || failures.length > 0 || (assertions.length > 0 && passed === 0),
      failures,
      total: assertions.length,
      passed,
      pending,
    });
  }
  return byFile;
}

const ENV_PATTERNS = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|connect ECONN|password authentication failed|database .* does not exist|DATABASE_URL|spawn .* ENOENT|Cannot find module '(pg|better-sqlite3|electron)'|EACCES|UNKNOWN: unknown error/;
const SCRIPT_PATTERNS = /Failed to resolve import|Cannot find module '.*tests\/|Selector .* not found|Test timed out|SyntaxError: Unexpected token/;

export function classify(signature, baselineSignatures) {
  if (baselineSignatures.has(signature)) return "baseline";
  if (/^今日新增用例|^用例历史/.test(signature)) return "coverage";
  if (ENV_PATTERNS.test(signature)) return "env";
  if (SCRIPT_PATTERNS.test(signature)) return "script";
  return "product";
}

export function triage(state) {
  const baselineSignatures = new Set(Object.keys(state.baseline ?? {}));
  const failed = Object.values(state.cases).filter(item => item.status === "fail");
  const groups = new Map();
  for (const item of failed.sort((a, b) => a.id.localeCompare(b.id))) {
    const signature = item.signature ?? item.summary ?? item.id;
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push(item);
  }
  let index = 0;
  for (const [signature, cases] of groups) {
    index += 1;
    const id = `G${index}`;
    const classification = classify(signature, baselineSignatures);
    state.groups[id] = {
      id,
      classification,
      rootCause: signature,
      caseIds: cases.map(item => item.id),
      attempts: 0,
      status: classification === "baseline" ? "blocked" : "open",
      bugNo: null,
      evidence: [...new Set(cases.flatMap(item => item.evidence ?? []))],
      note: classification === "baseline" ? "基线中已存在的失败，不计入本次回归" : "",
    };
    for (const item of cases) item.group = id;
  }
  return state.groups;
}

function groupSuiteFiles(state, group) {
  return group.caseIds.filter(id => id.startsWith("suite:")).map(id => id.slice("suite:".length));
}

export function writeFixRequest(state, group) {
  ensureDir(FIX_DIR);
  const file = path.join(FIX_DIR, `${group.id}-${slug(group.rootCause).slice(0, 40)}.md`);
  const cases = group.caseIds.map(id => state.cases[id]).filter(Boolean);
  const suites = groupSuiteFiles(state, group);
  const lines = [
    `# 自动 QA 修复请求 ${group.id}`,
    "",
    `- 分类：${group.classification}`,
    `- 根因签名：\`${group.rootCause}\``,
    `- 失败用例：${cases.map(item => `\`${item.id}\``).join("、")}`,
    `- 尝试次数：${group.attempts}/${MAX_FIX_ATTEMPTS}`,
    group.worktree ? `- 隔离工作区：\`${group.worktree}\`` : "",
    "",
    "## 失败证据",
    "",
    ...cases.map(item => `- \`${item.id}\`：${item.summary}`),
    "",
    "## 复现命令",
    "",
    "```powershell",
    suites.length ? `npx vitest run ${suites.join(" ")}` : `node scripts/auto-qa/loop.mjs run`,
    "```",
    "",
    "## 修复纪律",
    "",
    "- 只处理这一个根因，改动面尽量小；不得删除断言、放宽断言或跳过用例。",
    "- 先读项目 AGENTS.md、相关契约与调用点；不新增依赖、不做数据库迁移、不动生产配置。",
    "- 只改产品代码或产品配置；测试脚本问题归 script，环境问题归 env，不要改产品迁就环境。",
    `- 同一根因最多两次修复尝试；本次是第 ${group.attempts + 1} 次。`,
    "",
    "## 回归验收",
    "",
    "```powershell",
    `node scripts/auto-qa/loop.mjs verify --group ${group.id}${group.worktree ? ` --worktree "${group.worktree}"` : ""}`,
    "```",
    "",
    "受影响测试与上述复现命令必须同时通过，才记录 fixed。",
    "",
  ].filter(Boolean);
  fs.writeFileSync(file, lines.join("\n"), "utf8");
  return rel(file);
}

export function createWorktree(state, group) {
  const root = path.join(WORK_DIR, "worktrees", `${state.runId}-${group.id}-${Date.now().toString(36)}`);
  ensureDir(path.dirname(root));
  const add = runCommand("git", ["worktree", "add", "--detach", root, "HEAD"], { timeout: 180000 });
  if (!add.ok) throw new Error(`git worktree add 失败: ${add.output}`);

  const patchFile = path.join(WORK_DIR, "worktrees", `${group.id}-base.patch`);
  const diff = spawnSync("git", ["diff", "HEAD", "--binary"], { cwd: REPO_ROOT, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(patchFile, diff.stdout ?? Buffer.alloc(0));
  if ((diff.stdout ?? Buffer.alloc(0)).length > 0) {
    const apply = runCommand("git", ["apply", patchFile], { cwd: root, timeout: 120000 });
    if (!apply.ok) log(`[warn] 基线补丁未能应用到隔离区：${apply.output}`);
  }
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: REPO_ROOT, encoding: "utf8" });
  for (const file of (untracked.stdout ?? "").split(/\r?\n/).filter(Boolean)) {
    if (!/^(src|server|tests|scripts|docs)\//.test(file)) continue;
    const from = path.join(REPO_ROOT, file);
    const to = path.join(root, file);
    ensureDir(path.dirname(to));
    fs.copyFileSync(from, to);
  }
  const modules = path.join(root, "node_modules");
  if (!fs.existsSync(modules)) {
    try { fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), modules, "junction"); }
    catch (error) { log(`[warn] node_modules 链接失败：${error.message}`); }
  }
  return root;
}

export function report(state) {
  const counts = { pass: 0, fail: 0, blocked: 0, pending: 0 };
  for (const item of Object.values(state.cases)) counts[item.status] = (counts[item.status] ?? 0) + 1;
  const groups = Object.values(state.groups);
  const byFeature = new Map();
  for (const item of Object.values(state.cases)) {
    const entry = byFeature.get(item.feature) ?? { pass: 0, fail: 0, blocked: 0, pending: 0 };
    entry[item.status] = (entry[item.status] ?? 0) + 1;
    byFeature.set(item.feature, entry);
  }
  const lines = [
    "# Prospector 自动 QA 闭环报告",
    "",
    `- 运行：${state.runId}（${state.startedAt}）`,
    `- 用例：通过 ${counts.pass} / 失败 ${counts.fail} / 阻塞 ${counts.blocked} / 待执行 ${counts.pending}`,
    "",
    "## 失败分组",
    "",
    "| 分组 | 分类 | 状态 | 尝试 | 用例数 | 根因 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  if (!groups.length) lines.push("| - | - | - | - | - | 无失败 |");
  for (const group of groups) {
    lines.push(`| ${group.id} | ${group.classification} | ${group.status} | ${group.attempts} | ${group.caseIds.length} | ${group.rootCause.replaceAll("|", "/").slice(0, 140)} |`);
  }
  lines.push("", "## 功能覆盖", "", "| 功能 | 通过 | 失败 | 阻塞 | 待执行 |", "| --- | --- | --- | --- | --- |");
  for (const [feature, entry] of [...byFeature].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`| ${feature} | ${entry.pass ?? 0} | ${entry.fail ?? 0} | ${entry.blocked ?? 0} | ${entry.pending ?? 0} |`);
  }
  lines.push("", "## 下一步", "", `\`${JSON.stringify(nextAction(state), null, 0)}\``, "");
  const file = path.join(WORK_DIR, "report.md");
  fs.writeFileSync(file, lines.join("\n"), "utf8");
  return file;
}

export function nextAction(state) {
  const open = Object.values(state.groups).filter(group => group.status === "open");
  const coverage = open.filter(group => group.classification === "coverage");
  const history = coverage.filter(group => group.rootCause.startsWith("用例历史"));
  if (history.length) return { action: "approve-or-rollback", groups: history.map(group => group.id) };
  if (coverage.length) return { action: "write-cases", groups: coverage.map(group => group.id) };
  if (open.length) return { action: "repair", groups: open.map(group => group.id) };
  const fixing = Object.values(state.groups).filter(group => group.status === "fixing");
  if (fixing.length) return { action: "fix", groups: fixing.map(group => group.id) };
  const pending = Object.values(state.cases).filter(item => item.status === "pending");
  if (pending.length) return { action: "run", pending: pending.length };
  const unverified = Object.values(state.groups).filter(group => group.status === "fixed");
  if (unverified.length) return { action: "verify", groups: unverified.map(group => group.id) };
  const blocked = Object.values(state.cases).filter(item => item.status === "blocked");
  if (blocked.length) return { action: "review-blocked", blocked: blocked.length };
  return { action: "done" };
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return {};
  return readJson(BASELINE_PATH).signatures ?? {};
}

export function applyContractResults(state, catalog, results) {
  for (const [id, result] of results) {
    const existing = state.cases[id];
    const feature = existing?.feature ?? featureOf(catalog, id.split(":")[2]?.split("-")[0] ?? "other");
    mark(state, id, feature, "contract", existing?.title ?? id, result.status, result.summary, result.evidence ?? []);
    state.cases[id].signature = result.status === "fail" ? `contract ${result.summary}` : undefined;
  }
}

export function applySuiteResults(state, report) {
  const results = report ? suiteResults(report, state) : new Map();
  for (const item of Object.values(state.cases)) {
    if (item.kind !== "suite") continue;
    const file = item.id.slice("suite:".length);
    const result = results.get(file);
    if (!result) {
      mark(state, item.id, item.feature, "suite", item.title, "blocked", "未执行（vitest 未返回该文件）");
      continue;
    }
    if (result.passed === 0 && result.pending > 0) {
      mark(state, item.id, item.feature, "suite", item.title, "blocked", `${result.pending} 项跳过（未执行）`);
      continue;
    }
    if (!result.failed) {
      mark(state, item.id, item.feature, "suite", item.title, "pass", `${result.passed} 项通过${result.pending ? `，${result.pending} 项跳过` : ""}`);
      continue;
    }
    const signature = failureSignature(result.failures[0]?.messages ?? []);
    const evidence = writeEvidence(`suite-${file}`, result.failures.map(failure => `${failure.title}\n${stripAnsi(failure.messages[0] ?? "")}`).join("\n\n"));
    mark(state, item.id, item.feature, "suite", item.title, "fail",
      `${result.failures.length} 项断言失败：${result.failures[0]?.title ?? file}`, [evidence]);
    state.cases[item.id].signature = signature;
  }
}

function writeCoverage(catalog) {
  const testContents = new Map();
  const allTests = catalog.features.flatMap(feature => feature.testFiles);
  for (const file of allTests) {
    testContents.set(file, fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
  }
  const rows = catalog.features.map(feature => {
    const direct = feature.channels.filter(channel =>
      feature.testFiles.some(file => testContents.get(file)?.includes(channel.channel)));
    return {
      id: feature.id,
      title: feature.title,
      channels: feature.channels.length,
      directTested: direct.length,
      untested: feature.channels.filter(channel => !direct.some(item => item.channel === channel.channel)),
      tests: feature.testFiles.length,
      pages: feature.pages,
      routes: feature.routes,
    };
  });
  const lines = ["# 功能覆盖", "", "| 功能 | 页面 | 路由 | IPC 通道 | 直接被测通道 | 测试文件 |", "| --- | --- | --- | --- | --- | --- |"];
  for (const row of rows) {
    lines.push(`| ${row.title} (${row.id}) | ${row.pages.join(" ") || "-"} | ${row.routes.join(" ") || "-"} | ${row.channels} | ${row.directTested} | ${row.tests} |`);
  }
  lines.push("", "## 未被测试直接引用的通道");
  for (const row of rows.filter(item => item.untested.length)) {
    lines.push("", `### ${row.title} (${row.id})`, "", row.untested.slice(0, 30).map(item => `- \`${item.channel}\``).join("\n"));
    if (row.untested.length > 30) lines.push(`- 其余 ${row.untested.length - 30} 条见 catalog.json`);
  }
  const coverageFile = path.join(WORK_DIR, "coverage.md");
  fs.writeFileSync(coverageFile, lines.join("\n"), "utf8");

  ensureDir(path.join(WORK_DIR, "agent-tasks"));
  const gaps = rows.filter(row => row.tests === 0 || row.untested.length > 0);
  for (const row of gaps) {
    const feature = catalog.features.find(item => item.id === row.id);
    const task = [
      `# 用例补写任务：${row.title}（${row.id}）`,
      "",
      "## 事实",
      "",
      `- 页面目录：${row.pages.join("、") || "无"}`,
      `- 路由：${row.routes.join("、") || "无"}`,
      `- 已有测试：${feature.testFiles.length ? feature.testFiles.map(file => `\`${file}\``).join("、") : "无"}`,
      `- 未被测试直接引用的通道（共 ${row.untested.length} 条）：`,
      "",
      ...row.untested.slice(0, 40).map(item => `  - \`${item.channel}\``),
      "",
      "## 任务",
      "",
      `1. 先读对应页面、transport 与 core 源码，确认真实行为；不得凭命名猜测。`,
      `2. 在 \`tests/auto-qa/${row.id}.test.ts\` 写行为用例：至少覆盖上面通道里最关键的 3 条路径（成功、失败/空态、权限或边界），断言具体返回值或状态变化。`,
      `3. 不 mock 被测对象本身；只 mock 外部依赖（网络、时钟、electron IPC）。`,
      `4. 运行 \`npx vitest run tests/auto-qa/${row.id}.test.ts\`，必须全绿；再故意改坏一处实现确认用例会红（不做也能接受，但要在交付里说明）。`,
      `5. 用例文件名固定，便于自动闭环按功能归属。`,
      "",
    ];
    fs.writeFileSync(path.join(WORK_DIR, "agent-tasks", `${row.id}.md`), task.join("\n"), "utf8");
  }
  return { coverageFile, rows, gapIds: gaps.map(row => row.id) };
}

function cmdCatalog() {
  ensureDir(WORK_DIR);
  const catalog = buildCatalog();
  writeJson(CATALOG_PATH, catalog);
  const coverage = writeCoverage(catalog);
  log(JSON.stringify({ ok: true, catalog: rel(CATALOG_PATH), coverage: rel(coverage.coverageFile), gaps: coverage.gapIds, totals: catalog.totals }, null, 2));
}

function cmdRun(args) {
  ensureDir(WORK_DIR);
  const catalog = buildCatalog();
  writeJson(CATALOG_PATH, catalog);
  const state = blankState();
  state.baseline = loadBaseline();
  for (const item of buildCases(catalog)) mark(state, item.id, item.feature, item.kind, item.title, "pending", "");

  applyContractResults(state, catalog, runContractChecks(catalog));
  runGates(state, { typecheck: !args.fast && !args["no-typecheck"] });
  runCoverageGates(state);

  if (!args["no-tests"]) {
    log("运行 vitest 全量用例…");
    const run = runVitest();
    if (!run.report) {
      for (const item of Object.values(state.cases)) {
        if (item.kind === "suite") mark(state, item.id, item.feature, "suite", item.title, "blocked", "vitest 未生成报告");
      }
      writeEvidence("vitest-fatal", run.output);
    } else {
      applySuiteResults(state, run.report);
    }
  } else {
    for (const item of Object.values(state.cases)) {
      if (item.kind === "suite") mark(state, item.id, item.feature, "suite", item.title, "blocked", "--no-tests 跳过");
    }
  }

  if (args["write-baseline"]) {
    const signatures = {};
    for (const item of Object.values(state.cases)) {
      if (item.status === "fail" && item.signature) signatures[item.signature] = (signatures[item.signature] ?? 0) + 1;
    }
    writeJson(BASELINE_PATH, { createdAt: nowIso(), signatures });
    state.baseline = signatures;
    log(`已写入基线 ${Object.keys(signatures).length} 条失败签名`);
  }

  triage(state);
  for (const group of Object.values(state.groups)) {
    group.request = writeFixRequest(state, group);
  }
  saveState(state);
  const reportFile = report(state);
  const counts = Object.values(state.cases).reduce((acc, item) => { acc[item.status] = (acc[item.status] ?? 0) + 1; return acc; }, {});
  const gap = gapReport();
  try { fs.appendFileSync(reportFile, `\n- 剩余缺口：${gap.total} 条（见 .work/auto-qa/gap.md）\n`); } catch { /* report is diagnostic */ }
  const openGroups = Object.values(state.groups).filter(group => group.status === "open").length;
  const failed = (counts.fail ?? 0) + (counts.pending ?? 0) > 0 || openGroups > 0;
  process.exitCode = failed ? 1 : 0;
  const next = nextAction(state);
  const nextWithGap = gap.total > 0 && next.action === "done" ? { action: "backlog", gap: gap.total } : next;
  log(JSON.stringify({ ok: !failed, runId: state.runId, counts, gap: gap.total, groups: Object.values(state.groups).map(group => ({ id: group.id, classification: group.classification, status: group.status, cases: group.caseIds.length })), next: nextWithGap, report: rel(reportFile) }, null, 2));
}

function cmdRepair(args) {
  const state = loadState();
  if (!state) throw new Error("没有运行状态，先执行 npm run qa:loop");
  const targets = Object.values(state.groups)
    .filter(group => group.status === "open" && (args.group ? group.id === args.group : true))
    .filter(group => group.classification === "product");
  if (!targets.length) {
    log(JSON.stringify({ ok: true, repaired: [], note: "没有可自动修复的产品缺陷分组" }, null, 2));
    return;
  }
  const result = [];
  for (const group of targets) {
    if (group.attempts >= MAX_FIX_ATTEMPTS) {
      group.status = "blocked";
      group.note = `超过 ${MAX_FIX_ATTEMPTS} 次修复尝试，转人工`;
      result.push({ id: group.id, status: "blocked" });
      continue;
    }
    if (!args["no-worktree"]) group.worktree = createWorktree(state, group);
    group.request = writeFixRequest(state, group);
    group.status = "fixing";
    result.push({ id: group.id, request: group.request, worktree: group.worktree ?? null });
  }
  saveState(state);
  log(JSON.stringify({ ok: true, repaired: result, hint: "在隔离工作区按 fix-requests 修完后执行 verify" }, null, 2));
}

function cmdVerify(args) {
  const state = loadState();
  if (!state) throw new Error("没有运行状态，先执行 npm run qa:loop");
  const group = state.groups[args.group];
  if (!group) throw new Error(`未知分组 ${args.group}`);
  const files = groupSuiteFiles(state, group);
  if (!files.length) {
    group.status = "blocked";
    group.note = "该分组没有可直接回归的测试文件（契约/门禁失败），由修复者运行 npm run qa:loop 复验";
    saveState(state);
    log(JSON.stringify({ ok: true, group: group.id, status: group.status, note: group.note }, null, 2));
    return;
  }
  const cwd = args.worktree ? path.resolve(args.worktree) : REPO_ROOT;
  const run = runVitest({ files, cwd });
  if (!run.report) {
    log(JSON.stringify({ ok: false, group: group.id, error: "vitest 未生成报告", output: run.output.slice(0, 2000) }, null, 2));
    return;
  }
  const results = suiteResults(run.report, state, cwd);
  const stillFailing = files.filter(file => results.get(file)?.failed ?? true);
  if (!stillFailing.length) {
    group.status = "closed";
    group.note = `回归通过 ${files.length} 个测试文件`;
    for (const id of group.caseIds) {
      if (state.cases[id]?.kind === "suite") {
        state.cases[id].status = "pass";
        state.cases[id].summary = "修复后回归通过";
      }
    }
  } else {
    group.attempts += 1;
    group.status = group.attempts >= MAX_FIX_ATTEMPTS ? "blocked" : "open";
    group.note = `回归仍失败：${stillFailing.join("、")}`;
  }
  group.request = writeFixRequest(state, group);
  saveState(state);
  log(JSON.stringify({ ok: group.status === "closed", group: group.id, status: group.status, stillFailing, note: group.note }, null, 2));
}

function cmdStatus() {
  const state = loadState();
  if (!state) {
    log(JSON.stringify({ ok: true, state: null, hint: "尚未运行，执行 npm run qa:loop" }, null, 2));
    return;
  }
  const counts = Object.values(state.cases).reduce((acc, item) => { acc[item.status] = (acc[item.status] ?? 0) + 1; return acc; }, {});
  log(JSON.stringify({ ok: true, runId: state.runId, updatedAt: state.updatedAt, counts, groups: state.groups, next: nextAction(state), report: rel(path.join(WORK_DIR, "report.md")) }, null, 2));
}

function main() {
  const [command = "run", ...rest] = process.argv.slice(2);
  const args = {};
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index];
    if (!item.startsWith("--")) continue;
    const key = item.slice(2);
    const value = rest[index + 1] && !rest[index + 1].startsWith("--") ? rest[++index] : true;
    args[key] = value;
  }
  if (command === "catalog") cmdCatalog();
  else if (command === "run") cmdRun(args);
  else if (command === "repair") cmdRepair(args);
  else if (command === "verify") cmdVerify(args);
  else if (command === "status") cmdStatus();
  else if (command === "report") {
    const state = loadState();
    if (!state) throw new Error("没有运行状态");
    log(report(state));
  } else {
    throw new Error(`未知命令 ${command}`);
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
