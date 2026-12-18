import type { CapturedContactList } from './website-contact-capture';

export const WEBSITE_CATEGORIES = [
  'customer-leads',
  'communication',
  'freight-agents',
  'carriers-ports',
  'trade-platforms',
  'search-research',
  'customs-compliance',
] as const;

export type WebsiteCategory = (typeof WEBSITE_CATEGORIES)[number];

export const WEBSITE_CATEGORY_LABELS: Record<WebsiteCategory, string> = {
  'customer-leads': '客户线索',
  communication: '沟通',
  'freight-agents': '货代与代理',
  'carriers-ports': '船司与港口',
  'trade-platforms': '外贸平台',
  'search-research': '搜索与背调',
  'customs-compliance': '关务与合规',
};

export interface WebsiteEntry {
  id: string;
  name: string;
  aliases: string[];
  /** Only https is accepted in the static catalog. */
  url: `https://${string}`;
  category: WebsiteCategory;
  featured?: boolean;
}

export const WEBSITE_CATALOG: readonly WebsiteEntry[] = [
  {
    id: 'waimao',
    name: '网易外贸通',
    aliases: ['外贸通', 'waimao', 'NetEase Waimao'],
    url: 'https://waimao.office.163.com/',
    category: 'customer-leads',
    featured: true,
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    aliases: ['领英', 'LinkedIn 领英'],
    url: 'https://www.linkedin.com/',
    category: 'customer-leads',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    aliases: ['脸书', 'Meta Facebook'],
    url: 'https://www.facebook.com/',
    category: 'customer-leads',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp Web',
    aliases: ['WhatsApp', 'Whatsapp', 'whatsapp web', '瓦次艾普'],
    url: 'https://web.whatsapp.com/',
    category: 'communication',
    featured: true,
  },
  {
    id: 'wca',
    name: 'WCA 世界货物运输联盟',
    aliases: ['WCA', 'World Cargo Alliance', '世界货代联盟'],
    url: 'https://www.wcaworld.com/',
    category: 'freight-agents',
  },
  {
    id: 'jctrans',
    name: '锦程物流网',
    aliases: ['JCtrans', '锦程物流', '锦程'],
    url: 'https://www.jctrans.com/',
    category: 'freight-agents',
  },
  {
    id: 'freightnet',
    name: 'Freightnet',
    aliases: ['Freight Net', 'FreightNet'],
    url: 'https://www.freightnet.com/',
    category: 'freight-agents',
  },
  {
    id: 'fiata',
    name: 'FIATA 国际货运代理协会联合会',
    aliases: ['FIATA', '国际货运代理协会联合会'],
    url: 'https://fiata.org/',
    category: 'freight-agents',
  },
  {
    id: 'tradesparq',
    name: '外贸公社',
    aliases: ['Tradesparq', '外贸数据', 'trade data'],
    url: 'https://www.tradesparq.com/cn',
    category: 'trade-platforms',
    featured: true,
  },
  {
    id: 'alibaba',
    name: '阿里巴巴国际站',
    aliases: ['Alibaba', '阿里国际站'],
    url: 'https://www.alibaba.com/',
    category: 'trade-platforms',
  },
  {
    id: 'made-in-china',
    name: '中国制造网',
    aliases: ['Made-in-China', 'MIC'],
    url: 'https://www.made-in-china.com/',
    category: 'trade-platforms',
  },
  {
    id: 'globalsources',
    name: '环球资源',
    aliases: ['Global Sources', '环球资源网'],
    url: 'https://www.globalsources.com/',
    category: 'trade-platforms',
  },
  {
    id: 'maersk',
    name: '马士基',
    aliases: ['Maersk', 'MSK', '马士基航运'],
    url: 'https://www.maersk.com/',
    category: 'carriers-ports',
  },
  {
    id: 'msc',
    name: '地中海航运',
    aliases: ['MSC', 'MSC 地中海航运'],
    url: 'https://www.msc.com/',
    category: 'carriers-ports',
  },
  {
    id: 'cma-cgm',
    name: '达飞轮船',
    aliases: ['CMA CGM', 'CMA', '达飞'],
    url: 'https://www.cma-cgm.com/',
    category: 'carriers-ports',
  },
  {
    id: 'cosco',
    name: '中远海运',
    aliases: ['COSCO', '中远', '中远海运集运'],
    url: 'https://www.cosco.com/',
    category: 'carriers-ports',
  },
  {
    id: 'one',
    name: '海洋网联船务',
    aliases: ['ONE', 'Ocean Network Express', '海洋网联'],
    url: 'https://www.one-line.com/',
    category: 'carriers-ports',
  },
  {
    id: 'port-rotterdam',
    name: '鹿特丹港',
    aliases: ['Port of Rotterdam', 'Rotterdam'],
    url: 'https://www.portofrotterdam.com/',
    category: 'carriers-ports',
  },
  {
    id: 'mpa-singapore',
    name: '新加坡海事及港务管理局',
    aliases: ['MPA', 'Maritime and Port Authority of Singapore'],
    url: 'https://www.mpa.gov.sg/',
    category: 'carriers-ports',
  },
  {
    id: 'google',
    name: 'Google',
    aliases: ['谷歌', 'Google Search'],
    url: 'https://www.google.com/',
    category: 'search-research',
  },
  {
    id: 'bing',
    name: 'Bing',
    aliases: ['必应', 'Bing Search'],
    url: 'https://www.bing.com/',
    category: 'search-research',
  },
  {
    id: 'apify',
    name: 'Apify',
    aliases: ['Apify 采集', '数据采集'],
    url: 'https://apify.com/',
    category: 'search-research',
  },
  {
    id: 'crunchbase',
    name: 'Crunchbase',
    aliases: ['Crunchbase 公司库', '公司背调'],
    url: 'https://www.crunchbase.com/',
    category: 'search-research',
  },
  {
    id: 'qcc',
    name: '企查查',
    aliases: ['企查查企业查询', 'Qichacha'],
    url: 'https://www.qcc.com/',
    category: 'search-research',
  },
  {
    id: 'tianyancha',
    name: '天眼查',
    aliases: ['天眼查企业查询', 'Tianyancha'],
    url: 'https://www.tianyancha.com/',
    category: 'search-research',
  },
  {
    id: 'customs-gov',
    name: '中国海关总署',
    aliases: ['海关总署', '中国海关', 'GACC'],
    url: 'https://www.customs.gov.cn/',
    category: 'customs-compliance',
  },
  {
    id: 'single-window',
    name: '中国国际贸易单一窗口',
    aliases: ['单一窗口', '国际贸易单一窗口'],
    url: 'https://www.singlewindow.cn/',
    category: 'customs-compliance',
  },
  {
    id: 'wto',
    name: '世界贸易组织',
    aliases: ['WTO', 'World Trade Organization'],
    url: 'https://www.wto.org/',
    category: 'customs-compliance',
  },
];

export function websiteById(id: string): WebsiteEntry | undefined {
  const key = id.trim().toLowerCase();
  if (!key) return undefined;
  return WEBSITE_CATALOG.find(entry => entry.id.toLowerCase() === key);
}

export function searchWebsites(
  entries: readonly WebsiteEntry[],
  query: string,
  category?: WebsiteCategory,
): WebsiteEntry[] {
  const needle = query.normalize('NFKC').trim().toLowerCase();
  return entries.filter(entry => {
    if (category && entry.category !== category) return false;
    if (!needle) return true;
    const host = hostnameOf(entry.url);
    const haystack = [entry.id, entry.name, host, ...entry.aliases]
      .join('\n')
      .normalize('NFKC')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

/** Top-level navigation may use http or https; deeper safety checks belong to isSafeExternalUrl. */
export function isHttpNavigationUrl(url: string): boolean {
  const parsed = parseUrl(url);
  return !!parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
}

/** External handoff requires https and rejects embedded credentials. */
export function isSafeExternalUrl(url: string): boolean {
  const parsed = parseUrl(url);
  return !!parsed
    && parsed.protocol === 'https:'
    && parsed.hostname.length > 0
    && parsed.username === ''
    && parsed.password === '';
}

/** Display form keeps only origin + pathname so queries and fragments do not leak or mislead. */
export function displayWebsiteUrl(url: string): string {
  const parsed = parseUrl(url);
  if (!parsed) return '';
  return `${parsed.origin}${parsed.pathname}`;
}

export interface WebsiteBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function normalizeWebsiteBrowserBounds(
  input: Partial<WebsiteBrowserBounds> | null | undefined,
  maxWidth: number,
  maxHeight: number,
): WebsiteBrowserBounds {
  const limitWidth = Math.max(0, toInteger(maxWidth));
  const limitHeight = Math.max(0, toInteger(maxHeight));
  const width = clamp(toInteger(input?.width), 0, limitWidth);
  const height = clamp(toInteger(input?.height), 0, limitHeight);
  const x = clamp(toInteger(input?.x), 0, limitWidth - width);
  const y = clamp(toInteger(input?.y), 0, limitHeight - height);
  return { x, y, width, height };
}

export const WEBSITE_BROWSER_CHANNELS = {
  open: 'websiteBrowser:open',
  activateTab: 'websiteBrowser:activateTab',
  closeTab: 'websiteBrowser:closeTab',
  setBounds: 'websiteBrowser:setBounds',
  setVisible: 'websiteBrowser:setVisible',
  command: 'websiteBrowser:command',
  readContacts: 'websiteBrowser:readContacts',
  startContactWatch: 'websiteBrowser:startContactWatch',
  stopContactWatch: 'websiteBrowser:stopContactWatch',
  close: 'websiteBrowser:close',
  openExternal: 'websiteBrowser:openExternal',
  loginStatus: 'websiteBrowser:loginStatus',
  saveLogin: 'websiteBrowser:saveLogin',
  clearLogin: 'websiteBrowser:clearLogin',
} as const;

export type WebsiteBrowserChannel =
  (typeof WEBSITE_BROWSER_CHANNELS)[keyof typeof WEBSITE_BROWSER_CHANNELS];

export const WEBSITE_BROWSER_EVENT = 'websiteBrowser:state';

export interface WebsiteBrowserContactsPayload {
  siteId: string;
  capture: CapturedContactList;
}

export type WebsiteBrowserStatus = 'loading' | 'ready' | 'failed';

export type WebsiteBrowserCommand = 'back' | 'forward' | 'reload' | 'home' | 'stop';

export const WEBSITE_MAX_TABS = 5;

export interface WebsiteTab {
  id: string;
  siteId: string;
  url: string;
  title: string;
}

export interface WebsiteBrowserState {
  siteId: string;
  status: WebsiteBrowserStatus;
  title: string;
  displayUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  revision: number;
  blockedHost?: string;
  message?: string;
  tabs: WebsiteTab[];
  activeTabId: string | null;
  maxTabs: number;
  visible?: boolean;
  bounds?: WebsiteBrowserBounds;
}

export type WebsiteBrowserErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_INPUT'
  | 'NOT_AVAILABLE'
  | 'INTERNAL'
  | 'INVALID_URL'
  | 'UNSAFE_URL'
  | 'UNKNOWN_SITE'
  | 'BLOCKED'
  | 'NOT_OPEN'
  | 'NAVIGATION_FAILED'
  | 'OPEN_EXTERNAL_FAILED'
  | 'NOT_SUPPORTED'
  | 'VIEW_NOT_READY'
  | 'CAPTURE_FAILED'
  | 'TAB_LIMIT'
  | 'STALE_MAIN'
  | 'SECURE_STORAGE_UNAVAILABLE'
  | 'LOGIN_NOT_FOUND';

export type WebsiteBrowserResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: WebsiteBrowserErrorCode; message: string } };

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    // Malformed input is expected from untrusted address text.
    return null;
  }
}

function hostnameOf(url: string): string {
  return parseUrl(url)?.hostname ?? '';
}

function toInteger(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
