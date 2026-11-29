// ── 自动更新模块 ────────────────────────────────────────────────────────────
// 使用 electron-updater + 公司 Navigator 内部更新源
// main/index.ts 启动时调用 init(mainWindow) 即可

import { autoUpdater } from "electron-updater";
import { app, net } from "electron";
import type { BrowserWindow } from "electron";
import { IPC } from "./contract";
import { Log } from "./logger";
import { EVENTS } from "./events";
import { compareReleaseVersions, latestReleaseForChannel, releaseFromManifest, type UpdateRelease } from "./services/update-metadata.service";
import { loadConfig } from "./config";
import { readConfiguredRatesBase } from "./adapters/center-endpoint.adapter";

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 小时
const AUTO_DOWNLOAD_RETRY_MS = 15 * 60 * 1000; // 后台下载失败后 15 分钟再试
const UPDATE_MANIFEST_PATH = "/api/downloads/prospector/latest";
const UPDATE_FILE_PATH = "/downloads/prospector";

let _win: BrowserWindow | null = null;
let _checkTimer: ReturnType<typeof setInterval> | null = null;
let _retryTimer: ReturnType<typeof setTimeout> | null = null;
export type UpdatePhase = "idle" | "checking" | "available" | "downloading" | "ready" | "error";
export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  version: string | null;
  releaseDate: string | null;
  notes: string | null;
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number | null;
  etaSeconds: number | null;
  error: string | null;
  checkedAt: string | null;
  downloadedAt: string | null;
}

let _state: UpdateState = {
  phase: "idle", currentVersion: "", version: null, releaseDate: null, notes: null,
  percent: 0, bytesPerSecond: 0, transferred: 0, total: null, etaSeconds: null,
  error: null, checkedAt: null, downloadedAt: null,
};

function publish(patch: Partial<UpdateState>): void {
  _state = { ..._state, ...patch, currentVersion: app.getVersion() };
  try { _win?.webContents.send(EVENTS.UPDATE_STATE, _state); } catch { /* 窗口关闭时状态仍保留，下次挂载用 getUpdateState 读取 */ }
}

function clearRetryTimer(): void {
  if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
}

/** 后台下载策略：只在正式安装版、没有下载/完成后自动执行；失败后延迟重试。 */
function startBackgroundDownload(): void {
  if (!app.isPackaged) return;
  if (_download || _state.phase === "downloading" || _state.phase === "ready") return;
  clearRetryTimer();
  void downloadUpdate().then(result => {
    if (result.success) return;
    if (/已是最新版本|no update|up.to.date/i.test(result.error ?? "")) return;
    Log.warn("updater", `后台下载失败，${AUTO_DOWNLOAD_RETRY_MS / 60_000} 分钟后重试: ${result.error}`);
    if (!_retryTimer) {
      _retryTimer = setTimeout(() => { _retryTimer = null; void pollForUpdate(); }, AUTO_DOWNLOAD_RETRY_MS);
    }
  });
}

/** Renderer can re-read the same snapshot after leaving Settings, so background progress is never lost. */
export function getUpdateState(): { success: true; data: UpdateState } {
  return { success: true as const, data: { ..._state, currentVersion: app.getVersion() } };
}

/** Dev-only preview so every update card/phase can be inspected without publishing a release. */
export function previewUpdateState(phase: string): { success: true } | { success: false; error: string } {
  if (app.isPackaged) return { success: false as const, error: "更新状态预览只在开发端可用" };
  const now = new Date().toISOString();
  const notes = "1. 修复更新下载速度与剩余时间显示\n2. 差分失败时改为明确提示完整包\n3. 更新说明统一在设置页与弹窗展示";
  const version = "0.99.0-preview.1";
  switch (phase) {
    case "available":
      publish({ phase: "available", version, releaseDate: now, notes, checkedAt: now, percent: 0, transferred: 0, total: null, bytesPerSecond: 0, etaSeconds: null, error: null, downloadedAt: null });
      break;
    case "downloading":
      publish({ phase: "downloading", version, notes, percent: 42, bytesPerSecond: 2.4 * 1024 * 1024, transferred: 38 * 1024 * 1024, total: 90 * 1024 * 1024, etaSeconds: 22, error: null, downloadedAt: null });
      break;
    case "ready":
      publish({ phase: "ready", version, notes, percent: 100, downloadedAt: now, error: null });
      break;
    case "error":
      publish({ phase: "error", version, error: "模拟失败：网络连接被重置" });
      break;
    default:
      publish({ phase: "idle", version: null, notes: null, releaseDate: null, percent: 0, transferred: 0, total: null, bytesPerSecond: 0, etaSeconds: null, error: null, downloadedAt: null });
  }
  return { success: true as const };
}

async function fetchReleases(): Promise<UpdateRelease[]> {
  const base = updateBaseUrl();
  const response = await net.fetch(base + UPDATE_MANIFEST_PATH, {
    headers: { "User-Agent": "prospecting-email", Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => null) as any;
  if (!response.ok || payload?.ok !== true || !payload?.data) {
    throw new Error(`HTTP ${response.status}: ${String(payload?.error || "内部更新清单不可用").slice(0, 200)}`);
  }
  return [releaseFromManifest(payload.data, base, UPDATE_FILE_PATH)];
}

function updateBaseUrl(): string {
  const configured = process.env.RATES_REMOTE_URL?.trim()
    || loadConfig().rates?.url?.trim()
    || readConfiguredRatesBase()
    || "";
  if (!configured) throw new Error("尚未配置 Navigator 内部更新地址");
  return configured.replace(/\/$/, "");
}

function configureAutoUpdaterFeed(): void {
  autoUpdater.setFeedURL({ provider: "generic", url: `${updateBaseUrl()}${UPDATE_FILE_PATH}` });
}

/** 轮询用：比对最新发布与运行版本，更新则推送 update:available（dev/内网都能检测，不依赖 app-update.yml） */
async function pollForUpdate(): Promise<void> {
  try {
    const releases = await fetchReleases();
    const cur = app.getVersion();
    const latest = latestReleaseForChannel(releases, "stable");
    if (latest && compareReleaseVersions(latest.version, cur) > 0) {
      publish({
        phase: _state.phase === "downloading" || _state.phase === "ready" ? _state.phase : "available",
        version: latest.version, releaseDate: latest.publishedAt, notes: latest.body, checkedAt: new Date().toISOString(),
      });
      _win?.webContents.send("update:available", { version: latest.version, releaseDate: latest.publishedAt, prerelease: latest.prerelease });
      Log.info("updater", `发现新版本 v${latest.version}（当前 v${cur}）`);
      startBackgroundDownload();
    } else {
      publish({ checkedAt: new Date().toISOString(), ...(_state.phase === "available" ? { phase: "idle" as const, version: null, notes: null, releaseDate: null } : {}) });
      Log.debug("updater", `已是最新（当前 v${cur}${latest ? `，最新 v${latest.version}` : ""}）`);
    }
  } catch (e) {
    // Background polling must not paint the settings card as an error; only record the check time.
    publish({ checkedAt: new Date().toISOString() });
    Log.warn("updater", `检查更新失败: ${(e as Error).message}`);
  }
}

// ── autoUpdater 事件 → 渲染进程 ──
function bindAutoUpdaterEvents() {
  autoUpdater.on("update-available", (info) => {
    const currentVersion = app.getVersion();
    const remoteVersion = (info.version || "").replace(/^v/i, "");
    if (remoteVersion === currentVersion) return;
    publish({ phase: _state.phase === "downloading" || _state.phase === "ready" ? _state.phase : "available", version: remoteVersion, releaseDate: info.releaseDate ?? null });
    _win?.webContents.send("update:available", {
      version: info.version,
      releaseDate: info.releaseDate,
      prerelease: info.version?.includes("-"),
    });
  });

  autoUpdater.on("download-progress", (p) => {
    const etaSeconds = p.bytesPerSecond > 0 && p.total ? Math.ceil((p.total - p.transferred) / p.bytesPerSecond) : null;
    publish({
      phase: "downloading", percent: Math.round(p.percent || 0), bytesPerSecond: p.bytesPerSecond || 0,
      transferred: p.transferred || 0, total: p.total || null, etaSeconds, error: null,
    });
    _win?.webContents.send("update:download-progress", {
      percent: Math.round(p.percent || 0),
      speedMB: p.bytesPerSecond ? (p.bytesPerSecond / 1024 / 1024).toFixed(1) : "—",
      total: p.total ? (p.total / 1024 / 1024).toFixed(1) : null,
      transferred: p.transferred ? (p.transferred / 1024 / 1024).toFixed(1) : "0.0",
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    clearRetryTimer();
    publish({ phase: "ready", percent: 100, downloadedAt: new Date().toISOString(), version: (info.version || "").replace(/^v/i, "") || _state.version, error: null });
    _win?.webContents.send("update:downloaded", { version: info.version });
  });

  autoUpdater.on("error", (err) => {
    Log.warn("updater", `检查失败: ${err.message}`);
    publish({ phase: _state.phase === "downloading" || _state.phase === "checking" ? "error" : _state.phase, error: err.message });
    _win?.webContents.send("update:error", { message: err.message });
  });
}

// ── 下载一次更新（重复点击复用同一个 Promise）──
let _download: Promise<void> | null = null;

/**
 * downloadUpdate() 只能下载 checkForUpdates() 已经缓存住的那一份（缓存为空时 electron-updater
 * 直接抛英文 "Please check update first" 并派生 error 事件）——旧实现把检查挂在「检查更新」按钮里
 * fire-and-forget，缓存常常还没落位，于是首点没反应、要点几次。下载自己把前置条件补齐。
 */
async function runDownload(): Promise<void> {
  configureAutoUpdaterFeed();
  autoUpdater.allowPrerelease = app.getVersion().includes("-");
  autoUpdater.autoDownload = false;
  publish({ phase: "checking", error: null, percent: 0, transferred: 0, total: null, bytesPerSecond: 0, etaSeconds: null });
  const res = await autoUpdater.checkForUpdates().catch((e: Error) => {
    Log.warn("updater", `下载前检查失败: ${e.message}`);
    publish({ phase: "error", error: e.message });
    return null;
  });
  if (!res) throw new Error("更新源连接失败，请检查网络后重试");
  if (!res.isUpdateAvailable) throw new Error("已是最新版本");
  publish({ phase: "downloading", version: (res.updateInfo?.version ?? "").replace(/^v/i, "") || _state.version, percent: 0, error: null });
  Log.info("updater", `开始下载 v${res.updateInfo?.version ?? ""}`);
  await autoUpdater.downloadUpdate();
}

export async function checkForUpdate(): Promise<{ success: true; data: { version: string; available: boolean } | null } | { success: false; error: string }> {
  // 同步检查只读 Navigator 内部清单；下载前 runDownload 再让 electron-updater 缓存 updateInfo。
  publish({ phase: "checking", error: null });
  try {
    const releases = await fetchReleases();
    const cur = app.getVersion();
    const latest = latestReleaseForChannel(releases, "stable");
    if (latest && compareReleaseVersions(latest.version, cur) > 0) {
      publish({ phase: "available", version: latest.version, releaseDate: latest.publishedAt, notes: latest.body, checkedAt: new Date().toISOString(), error: null });
      startBackgroundDownload();
      return { success: true as const, data: { version: latest.version, available: true } };
    }
    publish({ phase: "idle", version: null, releaseDate: null, notes: null, checkedAt: new Date().toISOString(), error: null });
    return { success: true as const, data: null };
  } catch (e) {
    const msg = (e as Error).message || "";
    publish({ phase: "error", error: msg || "检查失败", checkedAt: new Date().toISOString() });
    if (msg.includes("404") || msg.includes("Not Found")) return { success: false as const, error: "更新发布源未找到，请联系维护者" };
    return { success: false as const, error: msg || "检查失败" };
  }
}

export async function downloadUpdate(): Promise<{ success: true } | { success: false; error: string }> {
  try {
    // 下载中再点 = 等同一次下载（electron-updater 内部也去重），不叠第二次网络请求
    _download ??= runDownload().finally(() => { _download = null; });
    await _download;
    return { success: true as const };
  } catch (e) {
    return { success: false as const, error: (e as Error).message };
  }
}

export function installUpdate(): { success: true } | { success: false; error: string } {
  try {
    autoUpdater.quitAndInstall(true, true);
    return { success: true as const };
  } catch (e) {
    return { success: false as const, error: (e as Error).message };
  }
}

// ── 启动 ──
export function initUpdater(mainWindow: BrowserWindow) {
  _win = mainWindow;
  publish({ phase: "idle", checkedAt: null });

  try { configureAutoUpdaterFeed(); }
  catch (error) { Log.warn("updater", `内部更新源未配置: ${(error as Error).message}`); }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = app.getVersion().includes("-");

  bindAutoUpdaterEvents();
  // IPC 注册已归位到 transport/update.ipc.ts，由 main/index.ts registerAllIPC 统一调用

  // 启动后 10 秒自动检查公司内部 Navigator 更新清单
  setTimeout(() => { void pollForUpdate(); }, 10_000);

  // 每 4 小时轮询
  _checkTimer = setInterval(() => { void pollForUpdate(); }, CHECK_INTERVAL_MS);
}

export function cleanupUpdater() {
  if (_checkTimer) { clearInterval(_checkTimer); _checkTimer = null; }
  clearRetryTimer();
  _win = null;
}
