import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9333;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-demo-'));
const child = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' });

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function endpoint() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return (await response.json()).webSocketDebuggerUrl;
    } catch { /* wait for Chrome */ }
    await wait(200);
  }
  throw new Error('Chrome remote debugging did not start');
}

const browserWs = await endpoint();
const browser = new WebSocket(browserWs);
let nextId = 1;
const pending = new Map();
browser.on('message', raw => {
  const message = JSON.parse(String(raw));
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
  browser.send(JSON.stringify({ id, method, params, sessionId }));
});
await new Promise(resolve => browser.once('open', resolve));
const target = await call('Target.createTarget', { url: 'about:blank' });
const attached = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
const sessionId = attached.sessionId;

const errors = [];
let currentRoute = '';
browser.on('message', raw => {
  const message = JSON.parse(String(raw));
  if (message.sessionId !== sessionId) return;
  if (message.method === 'Runtime.exceptionThrown') errors.push({ route: currentRoute, type: 'exception', text: message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text });
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push({ route: currentRoute, type: 'console', text: message.params.args.map(arg => arg.value ?? arg.description).join(' ') });
});
await call('Runtime.enable', {}, sessionId);
await call('Page.enable', {}, sessionId);

const routes = ['assistant', 'inbox', 'leads/plan', 'leads', 'leads/query', 'leads/pool', 'leads/candidates', 'customers', 'team', 'rates', 'campaigns', 'account', 'settings', 'messages'];
const base = process.env.DEMO_BASE || 'http://localhost:5190';
const results = [];
for (const route of routes) {
  currentRoute = route;
  errors.length = 0;
  await call('Page.navigate', { url: `${base}/#/${route}` }, sessionId);
  await wait(2200);
  const evaluated = await call('Runtime.evaluate', { expression: `({ text: document.body.innerText.slice(0, 300), overlay: !!document.querySelector('vite-error-overlay') })`, returnByValue: true }, sessionId);
  results.push({ route, overlay: evaluated.result.value.overlay, chars: evaluated.result.value.text.length, errors: [...errors] });
}
console.log(JSON.stringify(results, null, 2));
browser.close();
child.kill();
