import { ipcMain } from "electron";
import { IPC } from "../contract";
import {
  checkForUpdate,
  downloadUpdate,
  installUpdate,
  getUpdateState,
  previewUpdateState,
} from "../updater";

// ── 自动更新 IPC 注册层 ──
// 只做通道注册与参数转接，业务逻辑在 updater.ts（transport 不写业务）
export function registerUpdateIPC() {
  ipcMain.handle(IPC.UPDATE.CHECK, checkForUpdate);
  ipcMain.handle(IPC.UPDATE.DOWNLOAD, downloadUpdate);
  ipcMain.handle(IPC.UPDATE.INSTALL, installUpdate);
  ipcMain.handle(IPC.UPDATE.STATUS, getUpdateState);
  ipcMain.handle(IPC.UPDATE.PREVIEW, (_e, phase: string) => previewUpdateState(phase));
}
