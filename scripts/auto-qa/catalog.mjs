import fs from "node:fs";
import path from "node:path";

export const REPO_ROOT = path.resolve(process.cwd());

/** 功能域清单只描述归属，不描述行为；真实路由、IPC 与测试文件全部从源码读取。 */
const FEATURES = [
  { id: "assistant", title: "AI 助手", pages: ["assistant", "dashboard"], routes: ["/assistant"], domains: ["AI", "AGENT", "ASSISTANT", "KB", "SEARCH"] },
  { id: "customers", title: "客户与跟进", pages: ["customers", "contacts", "companies", "crm"], routes: ["/customers"], domains: ["CONTACTS", "COMPANIES", "CRM"] },
  { id: "inbox", title: "收件箱", pages: ["inbox"], routes: ["/inbox"], domains: ["INBOX", "BOUNCE"] },
  { id: "campaigns", title: "发送中心", pages: ["campaigns", "templates", "auto-development", "history"], routes: ["/campaigns", "/templates"], domains: ["SEND", "TEMPLATES", "DEV_LETTER", "HISTORY"] },
  { id: "leads", title: "线索与外贸导航", pages: ["leads"], routes: ["/leads"], domains: ["LEAD_SOURCE", "WEBSITE_BROWSER"] },
  { id: "rates", title: "运价查询", pages: ["rates"], routes: ["/rates"], domains: ["RATES", "RATE_UPDATE"] },
  { id: "team", title: "团队协作", pages: ["team"], routes: ["/team"], domains: [] },
  { id: "messages", title: "消息中心", pages: ["messages"], routes: ["/messages"], domains: [] },
  { id: "settings", title: "设置与账号", pages: ["settings"], routes: ["/settings", "/account"], domains: ["ACCOUNTS", "SYSTEM", "UPDATE", "EXPORT"] },
  { id: "online", title: "中心在线数据", pages: ["online"], routes: ["/customers-online"], domains: ["ONLINE"] },
  { id: "desktop", title: "桌面壳与窗口", pages: [], routes: [], domains: [] },
];

/** 测试文件归属：按顺序匹配文件名，先命中先归属，避免同一文件进入多个功能。 */
const TEST_RULES = [
  ["desktop", /auto-qa|qa-loop/i],
  ["inbox", /inbox|bounce|imap|mail-?box|mail-sync|fetch-progress/i],
  ["leads", /lead|website|directory|browser|waimao|site-tools/i],
  ["rates", /rate|navigator|quote/i],
  ["team", /team|assignment|organization|performance|collaboration/i],
  ["campaigns", /campaign|send-|picker|quota|template|dev-letter/i],
  ["assistant", /assistant|agent|ai-|chat|suggestion|task-workspace/i],
  ["messages", /message|notification/i],
  ["online", /online|center|desktop-session|offline|identity-switch/i],
  ["customers", /customer|contact|company|followup|opportunit|import|legacy|pipeline|customer-status/i],
  ["settings", /setting|account|identity|login|password|profile|update|system|onboarding|sidebar|app-layout/i],
  ["desktop", /desktop|window|launcher|single|preload|ipc|architecture|check|build|security|diagnostic/i],
];

function read(relative) {
  return fs.readFileSync(path.join(REPO_ROOT, relative), "utf8");
}

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".git", ".trash", ".work", "checkpoints"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filter, out);
    else if (filter(full)) out.push(full);
  }
  return out;
}

export function relative(full) {
  return path.relative(REPO_ROOT, full).replaceAll("\\", "/");
}

function parsePrefixes(source) {
  const block = source.match(/const PREFIX = \{([\s\S]*?)\n\} as const;/);
  const prefixes = {};
  if (!block) return prefixes;
  for (const match of block[1].matchAll(/([A-Z_]+):\s*"([^"]+)"/g)) prefixes[match[1]] = match[2];
  return prefixes;
}

function sharedFileFor(constant) {
  const map = {
    ONLINE_CHANNELS: "src/shared/online-crm.ts",
    WEBSITE_BROWSER_CHANNELS: "src/shared/websites.ts",
    LEAD_SOURCE_CHANNELS: "src/shared/lead-source.ts",
    LEAD_PLAN_CHANNELS: "src/shared/lead-plan.ts",
    SALES_AGENT_CHANNELS: "src/shared/sales-agent.ts",
    ASSISTANT_CHANNELS: "src/shared/assistant.ts",
  };
  return map[constant];
}

function parseSharedChannels(relativePath) {
  if (!relativePath || !fs.existsSync(path.join(REPO_ROOT, relativePath))) return [];
  const source = read(relativePath);
  const found = [];
  for (const match of source.matchAll(/[A-Za-z0-9_]+:\s*["']([a-zA-Z][\w-]*:[a-zA-Z][\w-]*)["']/g)) found.push(match[1]);
  return found;
}

function parseNamedChannels(relativePath, constant) {
  if (!relativePath || !fs.existsSync(path.join(REPO_ROOT, relativePath))) return {};
  const source = read(relativePath);
  const block = source.match(new RegExp(`export const ${constant} = \\{([\\s\\S]*?)\\} as const;`));
  const result = {};
  if (!block) return result;
  for (const match of block[1].matchAll(/([A-Za-z0-9_]+):\s*["']([^"']+)["']/g)) result[match[1]] = match[2];
  return result;
}

export function parseContract() {
  const source = read("src/main/contract.ts");
  const prefixes = parsePrefixes(source);
  const channels = [];
  let group = null;
  for (const line of source.split(/\r?\n/)) {
    const start = line.match(/^  ([A-Z_]+):\s*\{\s*$/);
    if (start) { group = start[1]; continue; }
    if (/^  \}/.test(line)) { group = null; continue; }
    const spread = line.match(/^  ([A-Z_]+):\s*([A-Z_]+_CHANNELS),/);
    if (spread) {
      // 新共享通道组先登记到 sharedFileFor；没登记就跳过，不能把整个闭环打崩。
      if (!sharedFileFor(spread[2])) continue;
      const table = parseNamedChannels(sharedFileFor(spread[2]), spread[2]);
      for (const [key, channel] of Object.entries(table)) {
        channels.push({ group: spread[1], key, channel });
      }
      continue;
    }
    const entry = line.match(/^    ([A-Z0-9_]+):\s*chan\(PREFIX\.([A-Z_]+),\s*"([^"]+)"\)/);
    if (entry && group) {
      const domain = prefixes[entry[2]] ?? entry[2].toLowerCase();
      channels.push({ group, key: entry[1], channel: `${domain}:${entry[3]}` });
    }
  }
  return { prefixes, channels };
}

export function parseRegistrations() {
  const files = walk(path.join(REPO_ROOT, "src/main/transport"), name => name.endsWith(".ts"));
  const namedTables = {
    WEBSITE_BROWSER_CHANNELS: parseNamedChannels("src/shared/websites.ts", "WEBSITE_BROWSER_CHANNELS"),
    ONLINE_CHANNELS: parseNamedChannels("src/shared/online-crm.ts", "ONLINE_CHANNELS"),
    LEAD_SOURCE_CHANNELS: parseNamedChannels("src/shared/lead-source.ts", "LEAD_SOURCE_CHANNELS"),
  };
  const registrations = [];
  const unresolved = [];
  for (const full of files) {
    const source = fs.readFileSync(full, "utf8");
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!line.includes("ipcMain.handle(")) return;
      const named = line.match(/ipcMain\.handle\(\s*([A-Z_]+_CHANNELS)\.([A-Za-z0-9_]+)/);
      const viaIpc = line.match(/ipcMain\.handle\(\s*IPC\.([A-Z_]+)\.([A-Za-z0-9_]+)/);
      const viaLoop = line.match(/ipcMain\.handle\(\s*IPC\.([A-Z_]+)\[/);
      if (named) registrations.push({ group: named[1], key: named[2], via: named[1], file: relative(full), line: index + 1 });
      else if (viaIpc) registrations.push({ group: viaIpc[1], key: viaIpc[2], via: "IPC", file: relative(full), line: index + 1 });
      else if (viaLoop) {
        const table = namedTables[`${viaLoop[1]}_CHANNELS`] ?? {};
        const handlerKeys = new Set();
        for (const block of source.matchAll(/(?:const (?:all)?[Hh]andlers\s*=\s*\{|Object\.assign\(allHandlers,\{)([\s\S]*?)\}\)?;/g)) {
          for (const key of block[1].matchAll(/([A-Z][A-Z0-9_]{2,}):/g)) {
            if (table[key[1]]) handlerKeys.add(key[1]);
          }
        }
        if (!handlerKeys.size) unresolved.push({ file: relative(full), line: index + 1, text: `${viaLoop[1]} 循环注册无法枚举 handler 键` });
        for (const key of handlerKeys) registrations.push({ group: viaLoop[1], key, via: "IPC_LOOP", file: relative(full), line: index + 1 });
      }
      else if (!line.includes("ipcMain.handle(channel")) unresolved.push({ file: relative(full), line: index + 1, text: line.trim() });
    });
  }
  const resolved = [];
  for (const item of registrations) {
    const table = namedTables[item.via];
    if (item.via === "IPC" || item.via === "IPC_LOOP") {
      resolved.push({ ...item, channel: item.key === "*" ? null : `${item.group.toLowerCase()}:${item.key}` });
      continue;
    }
    const channel = table?.[item.key];
    if (!channel) unresolved.push({ file: item.file, line: item.line, text: `${item.via}.${item.key} 无法解析` });
    else resolved.push({ ...item, channel });
  }
  return { registrations: resolved, unresolved, namedTables };
}

export function parseRoutes() {
  const source = read("src/renderer/router.tsx");
  const routes = [];
  for (const match of source.matchAll(/path:\s*["']([^"']+)["']/g)) {
    routes.push({ path: match[1], line: source.slice(0, match.index).split(/\r?\n/).length });
  }
  return routes;
}

export function buildCatalog() {
  const { channels } = parseContract();
  const { registrations, unresolved } = parseRegistrations();
  const routes = parseRoutes();
  const testFiles = walk(path.join(REPO_ROOT, "tests"), name => /\.test\.(ts|tsx)$/.test(name)).map(relative);

  const channelByKey = new Map(channels.map(item => [`${item.group}.${item.key}`, item.channel]));
  const resolvedRegistrations = [];
  for (const item of registrations) {
    if (item.key === "*") {
      for (const channel of channels.filter(entry => entry.group === item.group)) {
        resolvedRegistrations.push({ ...item, channel: channel.channel });
      }
      continue;
    }
    const channel = channelByKey.get(`${item.group}.${item.key}`) ?? item.channel;
    if (!channel) unresolved.push({ file: item.file, line: item.line, text: `无法解析 ${item.group}.${item.key}` });
    else resolvedRegistrations.push({ ...item, channel });
  }

  const features = FEATURES.map(feature => ({
    id: feature.id,
    title: feature.title,
    pages: feature.pages.filter(page => fs.existsSync(path.join(REPO_ROOT, "src/renderer/pages", page))),
    routes: feature.routes.filter(route => routes.some(item => item.path === route)),
    domains: feature.domains,
    channels: channels.filter(item => feature.domains.includes(item.group)),
    registrations: resolvedRegistrations.filter(item => feature.domains.includes(item.group)),
    testFiles: [],
  }));
  const knownGroups = new Set(FEATURES.flatMap(feature => feature.domains));
  const unknown = new Map();
  for (const item of channels) {
    if (knownGroups.has(item.group)) continue;
    if (!unknown.has(item.group)) unknown.set(item.group, []);
    unknown.get(item.group).push(item);
  }
  for (const [group, list] of unknown) {
    features.push({
      id: `ipc-${group.toLowerCase().replaceAll("_", "-")}`,
      title: `IPC ${group}`,
      pages: [],
      routes: [],
      domains: [group],
      channels: list,
      registrations: resolvedRegistrations.filter(reg => reg.group === group),
      testFiles: [],
    });
    knownGroups.add(group);
  }

  const byId = new Map(features.map(feature => [feature.id, feature]));
  const other = { id: "other", title: "未归类", pages: [], routes: [], domains: [], channels: [], registrations: [], testFiles: [] };
  for (const file of testFiles) {
    const rule = TEST_RULES.find(([, pattern]) => pattern.test(file));
    const target = rule ? byId.get(rule[0]) : undefined;
    (target ?? other).testFiles.push(file);
  }
  if (other.testFiles.length) features.push(other);

  const coverage = features.map(feature => ({
    id: feature.id,
    title: feature.title,
    channels: feature.channels.length,
    routes: feature.routes.length,
    tests: feature.testFiles.length,
  }));

  return {
    generatedAt: new Date().toISOString(),
    root: REPO_ROOT,
    totals: { channels: channels.length, registrations: resolvedRegistrations.length, routes: routes.length, testFiles: testFiles.length, features: features.length },
    features,
    routes,
    channels,
    registrations: resolvedRegistrations,
    unresolved,
    coverage,
  };
}
