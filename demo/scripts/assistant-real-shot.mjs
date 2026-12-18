import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9340;
const outDir = process.argv[2] || path.resolve('.work/assistant-real');
const base = 'http://localhost:5190';
fs.mkdirSync(outDir, { recursive: true });

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-assistant-'));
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
  pending.set(id, message => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result));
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
  if (width !== 1440 || height !== 900) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, session);
  }
  await call('Page.navigate', { url: 'about:blank' }, session);
  await wait(200);
  await call('Page.navigate', { url: `${base}/#/assistant` }, session);
  await wait(5000);
  await shot(name);
};

await navigate(1440, 900, 'assistant-1440');
const initial = await evaluate(`(() => {
  const split = document.querySelector('.assistant-split');
  const agent = document.querySelector('.assistant-pane--agent');
  const queue = document.querySelector('.assistant-pane');
  const detail = document.querySelector('.assistant-pane--detail');
  return {
    title: document.querySelector('.assistant-workspace-title h1')?.textContent,
    bodyText: document.body.innerText.slice(0, 300),
    rows: document.querySelectorAll('[data-task-row]').length,
    hasAgent: !!agent,
    splitClass: split?.className,
    widths: [queue, detail, agent].map(item => item?.getBoundingClientRect().width ?? 0),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    agentText: agent?.textContent?.slice(0, 200),
  };
})()`);

await evaluate(`(() => {
  const rows = [...document.querySelectorAll('[data-task-row]')];
  rows[1]?.click();
  return rows.length;
})()`);
await wait(350);
await shot('assistant-task-selected');

const buttonLabels = await evaluate(`(() => [...document.querySelectorAll('button')].map(item => item.textContent?.replace(/\\s+/g, '')).filter(Boolean))()`);
if (buttonLabels.includes('用当前任务')) {
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent?.replace(/\\s+/g, '') === '用当前任务');
    button?.click();
    return !!button;
  })()`);
  await wait(1200);
  await shot('assistant-agent-result');
}

const desktopAudit = await evaluate(`(() => ({
  horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  clipped: [...document.querySelectorAll('.assistant-sales-agent-head strong,.assistant-sales-agent-head small,.assistant-detail-title h2,.assistant-row-title')]
    .filter(item => item.scrollWidth > item.clientWidth + 1)
    .map(item => ({ text: item.textContent?.trim(), width: item.clientWidth, scroll: item.scrollWidth })),
  guideVisible: document.querySelector('.assistant-sales-agent-scroll')?.textContent?.length > 80,
}))()`);

await navigate(1280, 800, 'assistant-1280');
const narrowAudit = await evaluate(`(() => ({
  horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  splitColumns: getComputedStyle(document.querySelector('.assistant-split')).gridTemplateColumns,
  agentToggleVisible: !!document.querySelector('.assistant-agent-toggle'),
  agentDisplayed: getComputedStyle(document.querySelector('.assistant-pane--agent')).display !== 'none',
  bodyHeight: document.body.scrollHeight,
  viewportHeight: window.innerHeight,
}))()`);

await evaluate(`(() => { document.querySelector('.assistant-agent-toggle')?.click(); return true; })()`);
await wait(250);
await shot('assistant-1280-agent');
const narrowAgentAudit = await evaluate(`(() => {
  const panel = document.querySelector('.assistant-pane--agent');
  const rect = panel?.getBoundingClientRect();
  return { displayed: panel ? getComputedStyle(panel).display !== 'none' : false, width: rect?.width, right: rect?.right, viewport: innerWidth };
})()`);

console.log(JSON.stringify({ ok: errors.length === 0, initial, desktopAudit, narrowAudit, narrowAgentAudit, errors, outDir }, null, 2));
browser.close();
child.kill();
