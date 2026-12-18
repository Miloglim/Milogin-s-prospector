/** Isolated synthetic-center Electron fixture: real ONLINE IPC + website WebContentsView. */
import { app, BrowserWindow, ipcMain } from 'electron';
import { resolve } from 'node:path';
import {
  closeOnlineCrmSession,
  configureOnlineLocalScope,
  getOnlineIdentity,
  registerOnlineCrmIPC,
} from '../../src/main/transport/online-crm.ipc';
import { IPC } from '../../src/main/contract';
import { EVENTS } from '../../src/main/events';
import { WebsiteBrowserController } from '../../src/main/adapters/website-browser.adapter';
import { registerWebsiteBrowserIpc } from '../../src/main/transport/website-browser.ipc';

const root = process.env.SMOKE_PROFILE;
if (!root) throw new Error('SMOKE_PROFILE required');
app.setPath('userData', resolve(root));

let mainWindow: BrowserWindow | null = null;
const controller = new WebsiteBrowserController({
  getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  getIdentityKey: () => {
    const identity = getOnlineIdentity();
    return identity ? `${identity.baseUrl}|${identity.userId}` : null;
  },
  onState: state => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EVENTS.WEBSITE_BROWSER_STATE, state);
    }
  },
  onContacts: payload => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EVENTS.WEBSITE_BROWSER_CONTACTS, payload);
    }
  },
});

app.whenReady().then(async () => {
  registerOnlineCrmIPC();
  configureOnlineLocalScope(() => true);

  for (const [domain, channels] of Object.entries(IPC)) {
    if (domain === 'ONLINE' || domain === 'UPDATE' || domain === 'WEBSITE_BROWSER') continue;
    for (const channel of Object.values(channels)) {
      ipcMain.handle(channel, async () => {
        if (channel === IPC.SYSTEM.GET_CONFIG) return { success: true, data: { general: { onboarding: 'skipped' } } };
        if (channel === IPC.SYSTEM.APP_VERSION) return { success: true, data: 'smoke' };
        if (channel === IPC.ACCOUNTS.LIST) return { success: true, data: [{ id: 1, email: 'synthetic.sales@example.invalid', isActive: true }] };
        if (channel === IPC.SEND.GET_INTERRUPTED_BATCH) return { success: true, data: null };
        return { success: true, data: [] };
      });
    }
  }

  registerWebsiteBrowserIpc(controller);

  const win = new BrowserWindow({
    show: false,
    width: 1366,
    height: 768,
    webPreferences: {
      preload: resolve('dist/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  mainWindow = win;
  const attached = controller.attachWindow(win);
  if (!attached.ok) throw new Error(attached.error.message);
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  await win.loadFile(resolve('dist/renderer/index.html'), {
    hash: process.env.SMOKE_ROUTE || '/leads/navigation',
  });
}).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  app.exit(1);
});

app.on('before-quit', () => {
  controller.dispose(false);
  closeOnlineCrmSession();
});
app.on('window-all-closed', () => app.quit());
