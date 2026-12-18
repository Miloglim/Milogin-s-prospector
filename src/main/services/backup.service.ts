import * as fs from "fs";
import * as path from "path";
import { getRawDb } from "../db";
import { APP_ROOT } from "../config";
import { Log } from "../logger";

const BACKUP_DIR = path.join(APP_ROOT, "data", "backups");
const KEEP_DAYS = 7;
const INVALID_BACKUP_SUFFIX = "invalid";
let backupRunning = false;

function pruneBackups(dir: string): void {
  const keep = new Set<string>();
  for (let i = 0; i < KEEP_DAYS; i++) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    keep.add(`prospector-${d}.db`);
  }
  for (const f of fs.readdirSync(dir)) {
    if (/^prospector-\d{4}-\d{2}-\d{2}\.db$/.test(f) && !keep.has(f)) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* Best-effort retention cleanup must not fail the backup. */ }
    }
  }
}

/** 每日备份：使用 better-sqlite3 增量备份 API，分页让出事件循环，避免 VACUUM INTO 卡住主进程。 */
export async function dailyBackup(): Promise<void> {
  if (backupRunning) return;
  backupRunning = true;
  try {
    const db = getRawDb();
    if (!db) return;
    const dir = BACKUP_DIR;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    // 先收 WAL，避免备份体积被 WAL 撑大
    try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch { /* 忽略 */ }
    const date = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, `prospector-${date}.db`);
    if (fs.existsSync(target)) {
      if (fs.statSync(target).size > 0) {
        pruneBackups(dir);
        Log.info("db.backup", `今日备份已存在，跳过: ${target}`);
        return;
      }
      fs.renameSync(target, `${target}.${INVALID_BACKUP_SUFFIX}-${Date.now()}`);
    }
    await db.backup(target);
    Log.info("db.backup", `每日备份完成: ${target}`);
    pruneBackups(dir);
  } catch (err) {
    Log.warn("db.backup", `每日备份失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    backupRunning = false;
  }
}
