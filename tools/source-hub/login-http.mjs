/**
 * 纯命令行登录，不开任何窗口。
 * 账号密码从本机文件读取（不进聊天、不进仓库）：
 *   tools/source-hub/data/credentials.local.json
 *   {"globalia":{"username":"...","password":"..."},"jctrans":{"username":"...","password":"..."}}
 * 登录成功后把 Cookie 存到 data/sessions/<site>.json，供抓取脚本复用。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DATA = path.join(import.meta.dirname, 'data');
const CREDENTIALS = path.join(DATA, 'credentials.local.json');
const SESSIONS = path.join(DATA, 'sessions');

const site = (process.argv.find(arg => arg.startsWith('--site=')) ?? '').split('=')[1] ?? '';

function credentials(id) {
  if (!existsSync(CREDENTIALS)) throw new Error(`缺少 ${CREDENTIALS}，先按模板填账号密码`);
  const all = JSON.parse(readFileSync(CREDENTIALS, 'utf8'));
  const item = all[id];
  if (!item?.username || !item?.password) throw new Error(`${id} 的用户名或密码为空`);
  return item;
}

function saveSession(id, cookies) {
  mkdirSync(SESSIONS, { recursive: true });
  const file = path.join(SESSIONS, `${id}.json`);
  writeFileSync(file, JSON.stringify({ savedAt: new Date().toISOString(), cookies }, null, 2));
  return file;
}

function absorb(jar, response) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
  }
}

async function globalia() {
  const { username, password } = credentials('globalia');
  const jar = {};
  const body = new URLSearchParams({ action: 'verify', drops_out: '', f1: '', f2: '', usuario: username, pwd: password });
  const response = await fetch('https://www.globalialogisticsnetwork.com/log-in.php', {
    method: 'POST', body, redirect: 'manual',
    headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded', 'referer': 'https://www.globalialogisticsnetwork.com/log-in.php' },
  });
  absorb(jar, response);
  const html = await response.text();
  console.log(JSON.stringify({ site: 'globalia', status: response.status, location: response.headers.get('location'), cookies: Object.keys(jar), sample: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200) }));
  if (!Object.keys(jar).length) throw new Error('登录没有拿到 Cookie');
  console.log('session:', saveSession('globalia', jar));
}

async function jctrans() {
  const { username, password } = credentials('jctrans');
  const jar = {};
  const attempts = [
    { account: username, password },
    { username, password },
    { loginName: username, password },
  ];
  for (const body of attempts) {
    const response = await fetch('https://cloudapi.jctrans.com/auth/login', {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'user-agent': UA, 'content-type': 'application/json', 'origin': 'https://passport.jctrans.com', 'referer': 'https://passport.jctrans.com/' },
    });
    absorb(jar, response);
    const text = await response.text();
    console.log(JSON.stringify({ site: 'jctrans', keys: Object.keys(body).join(','), status: response.status, cookies: Object.keys(jar), body: text.slice(0, 300) }));
    if (response.ok && /token/i.test(text)) {
      console.log('session:', saveSession('jctrans', jar));
      return;
    }
  }
  throw new Error('jctrans 登录字段未知，把上面的返回贴给我');
}

if (site === 'globalia') await globalia();
else if (site === 'jctrans') await jctrans();
else { console.error('用法: node tools/source-hub/login-http.mjs --site=globalia|jctrans'); process.exit(1); }
