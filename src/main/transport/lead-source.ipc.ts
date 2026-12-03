import { ipcMain } from 'electron';
import { IPC } from '../contract';
import { Log } from '../logger';
import type { TradesparqAnswer } from '../../shared/lead-source';
import type { Result } from '../../../server/core/crm';

export function registerLeadSourceIpc(service: { search(input: unknown): Promise<Result<TradesparqAnswer>> }): void {
  ipcMain.removeHandler(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH);
  ipcMain.handle(IPC.LEAD_SOURCE.TRADESPARQ_SEARCH, async (_event, input: unknown) => {
    try {
      return await service.search(input);
    } catch (error) {
      Log.error('lead-source.ipc', error instanceof Error ? error.message : String(error));
      return { ok: false, error: { code: 'UNAVAILABLE', message: '查询失败，请稍后重试' } };
    }
  });
}
