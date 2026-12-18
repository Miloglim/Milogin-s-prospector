import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.join(import.meta.dirname, '..', 'data');
const SOURCES_FILE = path.join(DATA_DIR, 'sources.json');

export const DEFAULT_SOURCES = [
  {
    id: 'fiata', name: 'FIATA 会员名录', kind: 'fiata', enabled: true, intervalHours: 24,
    countries: 'all', url: '', shardDays: 7, cursor: 0,
    note: '公开会员目录：公司邮箱、电话、地址、官网、负责人姓名与岗位。153 国约 5,000 家。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'freightnet', name: 'Freightnet 货代目录', kind: 'freightnet', enabled: false, intervalHours: 24,
    countries: '', url: 'https://www.freightnet.com/sitemap_profile.xml', limitPerRun: 400, cursor: 0,
    note: '公开 sitemap 列出 21,949 家企业主页：公司名、地址、电话、官网（无邮箱）。每次按游标取 400 家，分多天跑完。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'wca', name: 'WCA 世界货物运输联盟', kind: 'login', enabled: false, intervalHours: 168,
    countries: '', url: 'https://www.wcaworld.com/Directory',
    note: '会员目录由 JS + 登录态渲染，公开抓取拿不到资料；只能站内浏览器人工查看。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'jctrans', name: 'JCtrans 锦程物流网', kind: 'login', enabled: false, intervalHours: 168,
    countries: '', url: 'https://www.jctrans.com/en/company',
    note: '会员详情需登录，国内同行优先级低；暂不自动抓取。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'companies-house', name: 'UK Companies House', kind: 'registry', enabled: false, intervalHours: 168,
    countries: 'GB', url: 'https://find-and-update.company-information.service.gov.uk/',
    note: '英国官方注册源：注册号、状态、董事。用于 Reveal 校验，不做全量名录拉取。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'gleif', name: 'GLEIF 全球法人识别码', kind: 'registry', enabled: false, intervalHours: 168,
    countries: '', url: 'https://api.gleif.org/api/v1/lei-records',
    note: '免费公开 API：法人名称、注册地址、状态。只做身份校验，不做名录发现。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'globalia', name: 'Globalia 物流网络', kind: 'login', enabled: false, intervalHours: 168,
    countries: '', url: 'https://www.globalialogisticsnetwork.com/directory.php',
    note: '公开目录页能看到国家/城市，公司名对访客做模糊化，需会员登录；不自动抓。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'united-shipping', name: 'United Shipping 伙伴网络', kind: 'login', enabled: false, intervalHours: 168,
    countries: '', url: 'https://www.myunitedshipping.com/usi/search-partners/',
    note: '伙伴搜索页对匿名访问不稳定（连接被重置），资料需登录；不自动抓。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'ncbfaa', name: 'NCBFAA 美国报关行协会', kind: 'login', enabled: false, intervalHours: 168,
    countries: '', url: 'https://members.ncbfaa.org/4DCGI/orders/listing.html',
    note: '会员名录跳登录页；只做连通性检测。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'opencorporates', name: 'OpenCorporates 全球企业库', kind: 'registry', enabled: false, intervalHours: 168,
    countries: '', url: 'https://api.opencorporates.com/v0.4/companies/search',
    note: '全球企业注册数据，API 需要 Key（免费额度）；拿到 Key 后再接。',
    lastRunAt: null, lastResult: null,
  },
  {
    id: 'custom-csv', name: '自定义 CSV 源', kind: 'csv', enabled: false, intervalHours: 24,
    countries: '', url: '',
    note: '填 CSV 的 http(s) 地址或本机绝对路径；列名支持 company/country/email/phone/website/address/person/title 中英文别名。',
    lastRunAt: null, lastResult: null,
  },
];

function ensureDir() {
  mkdirSync(DATA_DIR, { recursive: true });
}

export function loadSources() {
  ensureDir();
  if (!existsSync(SOURCES_FILE)) {
    writeFileSync(SOURCES_FILE, JSON.stringify(DEFAULT_SOURCES, null, 2));
    return structuredClone(DEFAULT_SOURCES);
  }
  try {
    const parsed = JSON.parse(readFileSync(SOURCES_FILE, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('not an array');
    // keep defaults for sources added by newer builds, and backfill new fields on existing entries
    for (const item of DEFAULT_SOURCES) {
      const existing = parsed.find(source => source.id === item.id);
      if (!existing) { parsed.push(structuredClone(item)); continue; }
      for (const [key, value] of Object.entries(item)) {
        if (existing[key] === undefined) existing[key] = value;
      }
    }
    return parsed;
  } catch {
    return structuredClone(DEFAULT_SOURCES);
  }
}

export function saveSources(sources) {
  ensureDir();
  writeFileSync(SOURCES_FILE, JSON.stringify(sources, null, 2));
}

export function runsFile() {
  ensureDir();
  return path.join(DATA_DIR, 'runs.jsonl');
}

export function readRuns(limit = 40) {
  const file = runsFile();
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean).reverse();
}

export function appendRun(entry) {
  ensureDir();
  writeFileSync(runsFile(), `${JSON.stringify(entry)}\n`, { flag: 'a' });
}
