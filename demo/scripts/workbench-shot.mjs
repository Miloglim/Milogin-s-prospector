import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9335;
const outDir = process.argv[2] || path.resolve('.work/demo-workbench');
const base = process.env.DEMO_BASE || 'http://localhost:5190';
fs.mkdirSync(outDir, { recursive: true });

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-workbench-'));
const child = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function endpoint() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return (await response.json()).webSocketDebuggerUrl;
    } catch { /* Chrome is still starting. */ }
    await wait(200);
  }
  throw new Error('Chrome remote debugging did not start');
}

const browser = new WebSocket(await endpoint());
let nextId = 0;
const pending = new Map();
const errors = [];
browser.on('message', raw => {
  const message = JSON.parse(String(raw));
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
  if (message.method === 'Runtime.exceptionThrown') {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(message.params.args.map(arg => arg.value ?? arg.description).join(' '));
  }
});
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
  browser.send(JSON.stringify({ id, method, params, sessionId }));
});
await new Promise(resolve => browser.once('open', resolve));

const target = await call('Target.createTarget', { url: 'about:blank' });
const attached = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
const session = attached.sessionId;
await call('Page.enable', {}, session);
await call('Runtime.enable', {}, session);

const evaluate = async expression => (await call('Runtime.evaluate', {
  expression, returnByValue: true, awaitPromise: true,
}, session)).result.value;
const shot = async name => {
  const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, session);
  fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(result.data, 'base64'));
};
const navigate = async (width, height, name) => {
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, session);
  await call('Page.navigate', { url: `${base}/?surface=workbench` }, session);
  await wait(2200);
  await shot(name);
};

await navigate(1440, 900, 'workbench-desktop');

const initialState = await evaluate(`(() => ({
  title: document.querySelector('.sw-page-head h1')?.textContent,
  tasks: document.querySelectorAll('.sw-task').length,
  active: document.querySelector('.sw-task.is-active .sw-task-title')?.textContent,
  bodyText: document.body.innerText.slice(0, 500)
}))()`);

await evaluate(`(() => {
  const task = [...document.querySelectorAll('.sw-task')].find(item => item.textContent?.includes('Barcelona'));
  task?.click();
  return !!task;
})()`);
await wait(350);
await shot('workbench-second-task');

await evaluate(`(() => {
  const task = [...document.querySelectorAll('.sw-task')].find(item => item.textContent?.includes('Leo'));
  task?.click();
  return !!task;
})()`);
await wait(350);
await shot('workbench-dingtalk');
const dingtalkAudit = await evaluate(`(() => ({
  source: document.querySelector('.sw-section-title span')?.textContent,
  dingtalkStyle: document.querySelector('.sw-mail-source')?.classList.contains('is-dingtalk'),
  suggestions: [...document.querySelectorAll('.sw-suggestions button')].map(item => item.textContent)
}))()`);

await evaluate(`(() => {
  const task = [...document.querySelectorAll('.sw-task')].find(item => item.textContent?.includes('黑名单规则'));
  task?.click();
  return !!task;
})()`);
await wait(350);
await shot('workbench-rule');
const ruleAudit = await evaluate(`(() => ({
  previewVisible: !!document.querySelector('.sw-rule-preview'),
  primaryAction: document.querySelector('.sw-detail-actions .primary')?.textContent?.trim()
}))()`);

await evaluate(`(() => {
  const task = [...document.querySelectorAll('.sw-task')].find(item => item.textContent?.includes('Livorno'));
  task?.click();
  const chat = document.querySelector('.sw-chat-compose textarea');
  if (!chat) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(chat, '改用第二档价格');
  chat.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
await wait(120);
await evaluate(`(() => { document.querySelector('.sw-send-message')?.click(); return true; })()`);
await wait(900);
await shot('workbench-chat-updated');

await evaluate(`(() => { document.querySelector('.sw-detail-actions .primary')?.click(); return true; })()`);
await wait(250);
await shot('workbench-send-confirm');

const desktopAudit = await evaluate(`(() => ({
  horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  clippedText: [...document.querySelectorAll('.sw-task-title,.sw-detail-title-row h2,.sw-rate span,.sw-button')]
    .filter(item => item.scrollWidth > item.clientWidth + 1)
    .map(item => ({ text: item.textContent?.trim(), width: item.clientWidth, scroll: item.scrollWidth })),
  modalOpen: !!document.querySelector('.sw-modal'),
  selectedRate: document.querySelector('.sw-rate.is-selected .sw-rate-carrier strong')?.textContent
}))()`);

await navigate(390, 844, 'workbench-mobile');
const mobileAudit = await evaluate(`(() => ({
  horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  railWidth: document.querySelector('.sw-rail')?.getBoundingClientRect().width,
  commandBarAbsent: !document.querySelector('.sw-command'),
  taskVisible: !!document.querySelector('.sw-task'),
  detailVisible: !!document.querySelector('.sw-detail')
}))()`);

await evaluate(`(() => {
  document.querySelectorAll('.sw-head-actions .sw-icon-button')[1]?.click();
  return true;
})()`);
await wait(250);
await shot('workbench-mobile-assistant');
const mobileAssistantAudit = await evaluate(`(() => {
  const panel = document.querySelector('.sw-assistant');
  const rect = panel?.getBoundingClientRect();
  return { open: panel?.classList.contains('is-open'), width: rect?.width, right: rect?.right, viewport: window.innerWidth };
})()`);

console.log(JSON.stringify({ ok: errors.length === 0, initialState, dingtalkAudit, ruleAudit, desktopAudit, mobileAudit, mobileAssistantAudit, errors, outDir }, null, 2));
browser.close();
child.kill();
