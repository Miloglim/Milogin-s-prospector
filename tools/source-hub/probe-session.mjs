/**
 * 用 login-http.mjs 保存的 Cookie 抓页面，报告状态、字段与样例。
 * 用法: node tools/source-hub/probe-session.mjs --site=globalia --url=https://www.globalialogisticsnetwork.com/directory.php
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const arg = name => (process.argv.find(item => item.startsWith(`--${name}=`)) ?? '').split('=').slice(1).join('=');
const site = arg('site');
const target = arg('url');
const jsonFile = path.join(import.meta.dirname, 'data', 'sessions', `${site}.json`);
const textFile = path.join(import.meta.dirname, 'data', 'sessions', `${site}.txt`);

if (!site || !target) { console.error('用法: --site=globalia --url=https://...'); process.exit(1); }
let cookie = '';
if (existsSync(textFile)) {
  cookie = readFileSync(textFile, 'utf8').trim().replace(/^cookie:\s*/i, '').replace(/^\s*["']|["']\s*$/g, '');
} else if (existsSync(jsonFile)) {
  const { cookies } = JSON.parse(readFileSync(jsonFile, 'utf8'));
  cookie = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
} else {
  console.error(`没有会话文件（${textFile} 或 ${jsonFile}），先登录并导出 Cookie`);
  process.exit(2);
}

const started = Date.now();
const response = await fetch(target, { headers: { 'user-agent': UA, cookie, 'accept': 'text/html' }, redirect: 'follow' });
const body = await response.text();
const text = body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
console.log(JSON.stringify({
  status: response.status, finalUrl: response.url, ms: Date.now() - started, kb: Math.round(body.length / 1024),
  title: (body.match(/<title[^>]*>([\s\S]{0,80}?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim(),
  loginWall: /sign in|log in|log-in|password/i.test(text.slice(0, 2000)),
  blurred: (body.match(/blur\d?\.png/gi) || []).length,
  rows: (body.match(/<tr/gi) || []).length,
  mailto: [...new Set([...body.matchAll(/mailto:([^"?\s>]+)/gi)].map(m => m[1]))].slice(0, 5),
  sample: text.slice(0, 300),
}, null, 1));
