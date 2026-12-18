import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOL_DIR, "..", "..");
const DATA_FILE = path.join(TOOL_DIR, "architecture-data.js");
const SOURCE_ROOTS = ["src/main", "src/preload", "src/renderer", "src/shared", "server", "admin-web"];
const WATCH_ROOTS = ["src", "server", "admin-web", "docs", "tools/architecture-map"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", ".codegraph", ".work", "dist", "dist-admin", "dist-server", "dist-release", "demo-dist", "out", "outputs", "logs"]);

function walk(directory, files = []) {
  const full = path.join(ROOT, directory);
  if (!existsSync(full)) return files;
  for (const entry of readdirSync(full, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walk(path.join(directory, entry.name), files);
      continue;
    }
    if (entry.isFile()) files.push(path.join(directory, entry.name).replaceAll("\\", "/"));
  }
  return files;
}

function readProjectFile(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), "utf8");
}

function loadArchitectureData() {
  const context = { window: {} };
  vm.runInNewContext(readFileSync(DATA_FILE, "utf8"), context, { filename: DATA_FILE });
  return context.window.ARCHITECTURE_DATA;
}

function countMatches(text, expression) {
  return [...text.matchAll(expression)].length;
}

function sourceInventory(files) {
  let sourceLines = 0;
  const signatures = [];
  for (const relativePath of files) {
    if (!SOURCE_EXTENSIONS.has(path.extname(relativePath))) continue;
    const absolutePath = path.join(ROOT, relativePath);
    const stat = statSync(absolutePath);
    const text = readFileSync(absolutePath, "utf8");
    sourceLines += text.split(/\r?\n/).length;
    signatures.push(`${relativePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
  }
  return { sourceLines, signatures };
}

function collectHttpRoutes(files) {
  const routes = new Set();
  const routePattern = /["'`](\/api\/[A-Za-z0-9_:\/\-${}.]+)["'`]/g;
  for (const relativePath of files) {
    if (!relativePath.startsWith("server") || !SOURCE_EXTENSIONS.has(path.extname(relativePath))) continue;
    const text = readFileSync(path.join(ROOT, relativePath), "utf8");
    for (const match of text.matchAll(routePattern)) routes.add(match[1]);
  }
  return routes;
}

function collectDomainChannels(files) {
  const channels = new Set();
  for (const relativePath of files) {
    if (!relativePath.startsWith("src/shared") || !SOURCE_EXTENSIONS.has(path.extname(relativePath))) continue;
    const text = readFileSync(path.join(ROOT, relativePath), "utf8");
    const objectPattern = /_CHANNELS\s*=\s*\{([\s\S]*?)\}\s*as const/g;
    for (const object of text.matchAll(objectPattern)) {
      for (const value of object[1].matchAll(/:\s*["'`]([^"'`]+)["'`]/g)) channels.add(value[1]);
    }
  }
  return channels;
}

function sourcePathStatus(sourcePaths) {
  const status = {};
  for (const relativePath of sourcePaths) {
    const absolutePath = path.isAbsolute(relativePath) ? relativePath : path.join(ROOT, relativePath);
    if (!existsSync(absolutePath)) {
      status[relativePath] = { exists: false, lastModified: null };
      continue;
    }
    const stat = statSync(absolutePath);
    if (stat.isFile()) {
      status[relativePath] = { exists: true, lastModified: stat.mtime.toISOString() };
      continue;
    }
    let newest = 0;
    const entries = readdirSync(absolutePath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      newest = Math.max(newest, statSync(path.join(absolutePath, entry.name)).mtimeMs);
    }
    status[relativePath] = { exists: true, lastModified: newest ? new Date(newest).toISOString() : null };
  }
  return status;
}

export function buildSnapshot() {
  const architecture = loadArchitectureData();
  const files = SOURCE_ROOTS.flatMap((directory) => walk(directory));
  const sourceFiles = files.filter((file) => SOURCE_EXTENSIONS.has(path.extname(file)));
  const contractText = readProjectFile("src/main/contract.ts");
  const transportText = sourceFiles
    .filter((file) => file.startsWith("src/main/transport/"))
    .map((file) => readFileSync(path.join(ROOT, file), "utf8"))
    .join("\n");
  const domainChannels = collectDomainChannels(sourceFiles);
  const contractChannels = countMatches(contractText, /chan\s*\(/g);
  const httpRoutes = collectHttpRoutes(files);
  const { sourceLines, signatures } = sourceInventory(sourceFiles);
  const allSourcePaths = [...new Set(architecture.nodes.flatMap((node) => node.sourcePaths || []))];
  const nodePathStatus = Object.fromEntries(architecture.nodes.map((node) => [
    node.id,
    Object.fromEntries((node.sourcePaths || []).map((sourcePath) => [sourcePath, sourcePathStatus([sourcePath])[sourcePath]]))
  ]));
  const missingMapSources = Object.entries(nodePathStatus)
    .flatMap(([nodeId, paths]) => Object.entries(paths)
      .filter(([, value]) => !value.exists)
      .map(([sourcePath]) => ({ nodeId, path: sourcePath })));

  return {
    scannedAt: new Date().toISOString(),
    sourceSignature: createHash("sha1").update(signatures.sort().join("\n")).digest("hex"),
    root: ROOT,
    watchRoots: WATCH_ROOTS,
    inventory: {
      nodeCount: architecture.nodes.length,
      edgeCount: architecture.edges.length,
      sourceFiles: sourceFiles.length,
      sourceLines,
      ipcChannels: Math.max(contractChannels, domainChannels.size),
      ipcHandlers: countMatches(transportText, /ipcMain\.(?:handle|on)\s*\(/g),
      httpRoutes: httpRoutes.size,
      flowCount: architecture.flows.length
    },
    sourcePaths: sourcePathStatus(allSourcePaths),
    nodes: nodePathStatus,
    missingMapSources,
    warnings: missingMapSources.map((item) => `${item.nodeId}: ${item.path} 不存在`),
    verifiedAt: architecture.meta.verifiedAt,
    version: architecture.meta.version
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(buildSnapshot(), null, 2)}\n`);
}
