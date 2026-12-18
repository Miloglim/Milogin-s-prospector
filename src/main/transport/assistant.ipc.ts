import { BrowserWindow, ipcMain, Notification } from 'electron';
import { IPC } from '../contract';
import { EVENTS } from '../events';
import { okResult, failResult } from '../errors';
import { Log } from '../logger';
import { createAssistantService } from '../services/assistant-check.service';
import { initAssistantBus, wakeAssistant } from '../services/assistant-bus';
import { onOnlineResponse } from './online-crm.ipc';
import type { AssistantSettings, AssistantSnapshot } from '../../shared/assistant';
import { claimAssistantReminderNotifications } from '../core/assistant-storage';
import { shouldShowDesktopNotification } from '../core/assistant';

const ONLINE_WAKE_PATHS = ['/api/crm/tasks', '/api/crm/quote-cases', '/api/crm/sales-cases'] as const;
const activeNotifications = new Set<Notification>();

function broadcast(snapshot: AssistantSnapshot): void {
  notifyAssistant(snapshot);
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(EVENTS.ASSISTANT_UPDATED, snapshot);
  }
}

function openAssistantTarget(target: string): void {
  const win = BrowserWindow.getAllWindows().find(value => !value.isDestroyed());
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send(EVENTS.ASSISTANT_OPEN_TARGET, target);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

function notifyAssistant(snapshot: AssistantSnapshot): void {
  if (!snapshot.settings?.enabled || !snapshot.settings.systemNotifications || !snapshot.reminders?.length) return;
  if (!shouldShowDesktopNotification(!!BrowserWindow.getFocusedWindow())) return;
  if (typeof Notification === 'undefined' || !Notification.isSupported()) return;
  try {
    const pending = claimAssistantReminderNotifications(snapshot.reminders);
    if (!pending.length) return;
    const top = [...pending].sort((left, right) => left.priority - right.priority || Date.parse(right.createdAt) - Date.parse(left.createdAt))[0]!;
    const more = pending.length - 1;
    const item = new Notification({
      title: top.title,
      body: `${top.detail}${more > 0 ? `\n另有 ${more} 条业务待处理事项` : ''}`,
    });
    activeNotifications.add(item);
    const release = () => { activeNotifications.delete(item); };
    item.once('click', () => { release(); openAssistantTarget(top.target); });
    item.once('close', release);
    item.once('failed', release);
    item.show();
  } catch (error) {
    Log.warn('assistant.notify', `系统通知发送失败: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function registerAssistantIPC(): void {
  const service = createAssistantService();
  initAssistantBus(async reason => {
    try {
      const result = await service.wake();
      if (result.ran) broadcast(result);
    } catch (error) {
      Log.warn('assistant.wake', `提醒刷新失败 (${reason}): ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  onOnlineResponse((_context, method, path) => {
    if (method === 'GET') return;
    if (ONLINE_WAKE_PATHS.some(prefix => path.startsWith(prefix))) wakeAssistant(`online:${path.split('?')[0]}`);
  });
  ipcMain.handle(IPC.ASSISTANT.SNAPSHOT, () => {
    try { return okResult(service.snapshot()); }
    catch (error) { Log.warn('assistant.ipc', `读取提醒失败: ${error instanceof Error ? error.message : String(error)}`); return failResult('提醒暂不可用'); }
  });
  ipcMain.handle(IPC.ASSISTANT.QUEUE, async () => {
    try { return okResult(await service.queue()); }
    catch (error) { Log.warn('assistant.ipc', `读取任务队列失败: ${error instanceof Error ? error.message : String(error)}`); return failResult('任务队列暂不可用'); }
  });
  ipcMain.handle(IPC.ASSISTANT.RUN, async (_event, force?: unknown) => {
    try { const result = await service.run(force === true); broadcast(result); return okResult(result); }
    catch (error) { Log.warn('assistant.ipc', `巡检失败: ${error instanceof Error ? error.message : String(error)}`); return failResult('巡检暂不可用'); }
  });
  ipcMain.handle(IPC.ASSISTANT.DISMISS, (_event, reminderId?: unknown) => {
    try { const snapshot = service.dismiss(typeof reminderId === 'string' ? reminderId : ''); broadcast(snapshot); return okResult(snapshot); }
    catch { return failResult('提醒暂不可用'); }
  });
  ipcMain.handle(IPC.ASSISTANT.COMPLETE, async (_event, input?: unknown) => {
    try {
      const value = input && typeof input === 'object' && !Array.isArray(input)
        ? input as { messageId?: unknown; followupId?: unknown }
        : {};
      return okResult(await service.completeQueueItem(value));
    } catch (error) {
      Log.warn('assistant.ipc', `完成待处理事项失败: ${error instanceof Error ? error.message : String(error)}`);
      return failResult('完成失败，请稍后重试');
    }
  });
  ipcMain.handle(IPC.ASSISTANT.DELETE, async (_event, input?: unknown) => {
    try {
      const value = input && typeof input === 'object' && !Array.isArray(input) ? input as { messageId?: unknown; followupId?: unknown; signature?: unknown } : {};
      return okResult(await service.deleteQueueItem(value));
    } catch (error) {
      Log.warn('assistant.ipc', `删除待处理事项失败: ${error instanceof Error ? error.message : String(error)}`);
      return failResult('删除失败，请稍后重试');
    }
  });
  ipcMain.handle(IPC.ASSISTANT.SETTINGS_UPDATE, (_event, patch?: unknown) => {
    try {
      const value = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch as Partial<AssistantSettings> : {};
      const snapshot = service.updateSettings(value); broadcast(snapshot); return okResult(snapshot);
    } catch { return failResult('巡检设置保存失败'); }
  });
}
