import { createReadStream, existsSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSnapshot } from "./scan.mjs";

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOL_DIR, "..", "..");
const DEFAULT_PORT = 8848;
const PORT_ATTEMPTS = 8;
const HOST = "127.0.0.1";
const HEARTBEAT_MS = 20_000;
const CHANGE_DEBOUNCE_MS = 450;
const FALLBACK_SCAN_INTERVAL_MS = 20_000;
const WATCH_ROOTS = ["src", "server", "admin-web", "docs", "tools/architecture-map"];
const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml"
};

const sseClients = new Set();
let snapshot = buildSnapshot();
let refreshTimer = null;

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] [architecture-map] ${message}`;
  if (level === "ERROR") console.error(line);
  else console.log(line);
}

function json(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

function broadcast(payload) {
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const response of sseClients) {
    try {
      response.write(line);
    } catch (_error) {
      sseClients.delete(response);
    }
  }
}

async function refreshSnapshot(reason) {
  try {
    const started = Date.now();
    snapshot = buildSnapshot();
    log("INFO", `${reason}，源码扫描完成 ${Date.now() - started}ms`);
    broadcast({ type: "change", scan: snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log("ERROR", `源码扫描失败：${message}`);
    broadcast({ type: "error", message });
  }
}

function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshSnapshot("检测到源码变化");
  }, CHANGE_DEBOUNCE_MS);
}

function watchSources() {
  for (const relativePath of WATCH_ROOTS) {
    const absolutePath = path.join(ROOT, relativePath);
    if (!existsSync(absolutePath)) continue;
    try {
      watch(absolutePath, { recursive: true }, (event, filename) => {
        if (!filename) return;
        const name = String(filename);
        if (name.includes(".codegraph") || name.endsWith(".log") || name.includes(".tmp")) return;
        scheduleRefresh();
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("WARN", `无法监听 ${relativePath}: ${message}`);
    }
  }
}

function serveFile(request, response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(requested);
  } catch (_error) {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }
  const fullPath = path.resolve(TOOL_DIR, `.${decoded}`);
  const relative = path.relative(TOOL_DIR, fullPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  if (!existsSync(fullPath)) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  let filePath = fullPath;
  if (statSync(filePath).isDirectory()) filePath = path.join(filePath, "index.html");
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }
  const type = CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream";
  response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}

function openEvents(request, response) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  response.write(`retry: 2000\n\n`);
  response.write(`data: ${JSON.stringify({ type: "ready", scan: snapshot })}\n\n`);
  sseClients.add(response);
  request.on("close", () => sseClients.delete(response));
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", `http://${HOST}`);
  if (request.method === "GET" && url.pathname === "/api/snapshot") {
    json(response, 200, { scan: snapshot });
    return;
  }
  if ((request.method === "GET" || request.method === "POST") && url.pathname === "/api/refresh") {
    try {
      snapshot = buildSnapshot();
      json(response, 200, { scan: snapshot });
      broadcast({ type: "change", scan: snapshot });
      return;
    } catch (error) {
      json(response, 500, { error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  if (request.method === "GET" && url.pathname === "/api/events") {
    openEvents(request, response);
    return;
  }
  if (request.method === "GET" || request.method === "HEAD") {
    serveFile(request, response, url.pathname);
    return;
  }
  response.writeHead(405, { Allow: "GET, HEAD, POST" });
  response.end("Method not allowed");
});

setInterval(() => {
  for (const response of sseClients) {
    try {
      response.write(": keepalive\n\n");
    } catch (_error) {
      sseClients.delete(response);
    }
  }
}, HEARTBEAT_MS).unref();

setInterval(() => {
  if (refreshTimer) return;
  try {
    const next = buildSnapshot();
    if (next.sourceSignature !== snapshot.sourceSignature) {
      snapshot = next;
      log("INFO", "定时兜底扫描发现源码变化");
      broadcast({ type: "change", scan: snapshot });
    }
  } catch (error) {
    log("ERROR", `定时兜底扫描失败：${error instanceof Error ? error.message : String(error)}`);
  }
}, FALLBACK_SCAN_INTERVAL_MS).unref();

function listen(port, attemptsLeft = PORT_ATTEMPTS) {
  server.once("error", (error) => {
    if (error.code === "EADDRINUSE" && attemptsLeft > 0) {
      log("WARN", `端口 ${port} 已被占用，尝试 ${port + 1}`);
      listen(port + 1, attemptsLeft - 1);
      return;
    }
    log("ERROR", `启动失败：${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, HOST, () => {
    log("INFO", `服务已启动 http://${HOST}:${port}/`);
    log("INFO", `源码根目录 ${ROOT}`);
    watchSources();
  });
}

const requestedPort = Number(process.env.ARCHITECTURE_MAP_PORT || DEFAULT_PORT);
listen(Number.isSafeInteger(requestedPort) && requestedPort > 0 ? requestedPort : DEFAULT_PORT);
