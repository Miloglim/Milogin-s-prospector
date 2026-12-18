import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9334;
const outDir = process.argv[2] || path.resolve('.work/demo-shots');
fs.mkdirSync(outDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-demo-'));
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let browserUrl;
for (let attempt = 0; attempt < 60 && !browserUrl; attempt++) {
  try { const response = await fetch(`http://127.0.0.1:${port}/json/version`); if (response.ok) browserUrl = (await response.json()).webSocketDebuggerUrl; } catch { /* wait */ }
  if (!browserUrl) await wait(200);
}
if (!browserUrl) throw new Error('Chrome failed to start');
const browser = new WebSocket(browserUrl);
let id = 0;
const pending = new Map();
browser.on('message', raw => { const message = JSON.parse(String(raw)); if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); } });
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result)); browser.send(JSON.stringify({ id: next, method, params, sessionId })); });
await new Promise(resolve => browser.once('open', resolve));
const target = await call('Target.createTarget', { url: 'about:blank' });
const attached = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
const session = attached.sessionId;
await call('Page.enable', {}, session);
await call('Runtime.enable', {}, session);
const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result.value;
const shot = async name => { const result = await call('Page.captureScreenshot', { format: 'png' }, session); fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(result.data, 'base64')); };
const go = async (route, delay = 2400) => {
  await call('Page.navigate', { url: 'about:blank' }, session);
  await wait(250);
  await call('Page.navigate', { url: `http://localhost:5190/#/${route}` }, session);
  await wait(delay);
};

await go('customers', 5000);
const rect = await evaluate(`(() => { const row = document.querySelector('.ant-table-tbody tr.ant-table-row'); if (!row) return null; const box = row.getBoundingClientRect(); return { x: box.left + 250, y: box.top + box.height / 2 }; })()`);
if (rect) {
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, session);
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 }, session);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 2 }, session);
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 2 }, session);
}
await wait(1500);
await shot('customer-detail');

await go('campaigns?create=1');
await shot('campaign-create');

await go('leads/query');
await evaluate(`(() => { const input = document.querySelector('input[placeholder*="产品词"]'); if (!input) return false; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, 'LED lighting'); input.dispatchEvent(new Event('input', { bubbles: true })); const buttons = [...document.querySelectorAll('button')]; const button = buttons.find(item => item.textContent?.includes('搜索')); button?.click(); return true; })()`);
await wait(2200);
await shot('lead-query-results');

await go('team?section=team');
await shot('team-detail');

console.log(JSON.stringify({ ok: true, outDir }));
browser.close();
child.kill();
