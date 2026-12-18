// China-trade intent filter.
// A row is only "A" (qualified) when the company is a freight/logistics player
// AND something on the page points at China-origin cargo. Everything else stays
// as a candidate so the operator can see recall instead of a silent empty run.

const ROLE = [
  /freight\s*forward/i, /forwarding/i, /customs\s*(broker|clearance|agent|service)/i,
  /\bnvo\b|\bnvoccs?\b/i, /shipping\s*(agent|agency|line|company|service)/i,
  /logistics/i, /\b3pl\b|third[-\s]party logistics/i, /project\s*cargo/i,
  /air\s*freight|airfreight/i, /clearing\s*(and|&)\s*forwarding/i,
  /consolidat/i, /cargo\s*(agent|forwarder)/i, /进口|出口|货代|物流|报关|海运|国际货运/,
];

const CHINA = [
  /china/i, /chinese/i, /\bprc\b/i, /hong\s*kong|\bhk\b/i,
  /shenzhen|ningbo|shanghai|guangzhou|qingdao|xiamen|yantian|tianjin|dalian|foshan/i,
  /sino[-\s]|far\s*east/i, /trung\s*quốc|trung\s*quoc|中国|中國/i,
];

// Most overseas forwarders never write "China" on their site. What actually
// matters is that they run international import ocean freight, i.e. they have
// cargo coming in that a China partner could feed.
const IMPORT_CAPABILITY = [
  /\bimport(s|ing|er|ers)?\b/i, /inbound/i, /\bfcl\b/i, /\blcl\b/i,
  /consolidat/i, /ocean\s*freight|sea\s*freight/i, /door[-\s]to[-\s]door/i,
  /nhập\s*khẩu/i,
];

// Businesses that match the words but never ship China-origin cargo.
const NOISE = [
  /school|university|academy|college|training\s*cent/i,
  /hotel|restaurant|cafe|coffee|hospital|clinic|church/i,
  /recruit|staffing|employment\s*agency|job\s*board/i,
  /real\s*estate|insurance\s*broker|law\s*(firm|office)/i,
];

// Maps sometimes returns a keyword string instead of a company name, e.g.
// "SHIPPING / IMPORT EXPORT / CUSTOMS BROKER". Those rows are lead-shaped noise.
const isKeywordName = (name) => {
  const text = String(name ?? '');
  const slashes = (text.match(/\//g) ?? []).length;
  return slashes >= 2 && text.length < 120;
};

const hit = (list, text) => list.some(re => re.test(text));

export function normalizeKey(value) {
  const SUFFIX = /\b(ltd|limited|llc|inc|incorporated|corp|corporation|co|company|gmbh|bv|nv|sa|srl|spa|plc|pty|pte|kk|ooo|llp|lp|ag|as|ab|oy|sarl|sas|ltda|cia|sac|eirl)\b\.?/g;
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(SUFFIX, ' ')
    .replace(/\s+/g, ' ').trim();
}

export function domainOf(url) {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname
      .replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * @param {{companyName?:string, category?:string, siteText?:string, website?:string}} input
 * @returns {{tier:'A'|'B'|'C', role:boolean, china:boolean, noise:boolean, why:string}}
 */
export function qualify(input) {
  const blob = [input.companyName, input.category, input.website, input.siteText]
    .filter(Boolean).join(' \n ');
  const role = hit(ROLE, blob);
  const china = hit(CHINA, blob);
  const imports = hit(IMPORT_CAPABILITY, blob);
  const noise = hit(NOISE, blob);
  if (noise) return { tier: 'C', role, china, imports, noise, why: 'noise' };
  if (isKeywordName(input.companyName)) return { tier: 'C', role, china, imports, noise, why: 'keyword-name' };
  if (!role) return { tier: 'C', role, china, imports, noise, why: 'no-role' };
  if (china) return { tier: 'A', role, china, imports, noise, why: 'role+china' };
  if (imports) return { tier: 'A', role, china, imports, noise, why: 'role+import' };
  return { tier: 'B', role, china, imports, noise, why: 'role-only' };
}

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const EMAIL_BLOCK = /(sentry|wixpress|example\.|domain\.com|email\.com|\.png|\.jpg|\.svg|\.gif)/i;

// Emails that leak from CMS/vendor pages rather than the company itself.
const JUNK_EMAIL = /(coding\.ms|typo3|sentry\.io|wixpress|wordpress\.(com|org)|shopify\.com|godaddy|cloudflare|noreply|no-reply)/i;

export function isJunkEmail(email) {
  return JUNK_EMAIL.test(String(email ?? ''));
}

export function emailsFromText(text, limit = 3) {
  const found = String(text ?? '').match(EMAIL) ?? [];
  const seen = new Set();
  for (const raw of found) {
    const email = raw.toLowerCase();
    if (EMAIL_BLOCK.test(email) || seen.has(email)) continue;
    seen.add(email);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

const text = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

/** Map one source record to the Prospector import row shape. */
export function toLeadRow(input, extra = {}) {
  return {
    companyName: text(input.companyName).slice(0, 300),
    country: text(input.country).toUpperCase().slice(0, 2),
    customerType: text(input.customerType) || '代理',
    website: text(input.website).slice(0, 300),
    name: text(input.name).slice(0, 120),
    title: text(input.title).slice(0, 120),
    phone: text(input.phone).slice(0, 60),
    email: text(input.email).toLowerCase().slice(0, 120),
    sourceLevel1: text(input.sourceLevel1).slice(0, 60),
    sourceLevel2: text(input.sourceLevel2).slice(0, 120),
    ...extra,
  };
}

// ponytail: hand-rolled self test beats a test framework for a 100-line filter.
if (process.argv.includes('--self-test')) {
  const cases = [
    ['Shenzhen Freight Forwarder Co', 'Freight forwarding service', 'A'],
    ['ACME Logistics', 'Freight forwarding service', 'B'],
    ['Sunrise Logistics China desk', 'Logistics service', 'A'],
    ['Happy Hotel', 'Hotel', 'C'],
    ['Global Staffing Agency', 'Employment agency', 'C'],
    ['Agente de Carga Andino', 'Freight forwarding service', 'B'],
  ];
  let failed = 0;
  for (const [companyName, category, expected] of cases) {
    const { tier } = qualify({ companyName, category });
    const ok = tier === expected;
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${tier} (want ${expected}) ${companyName}`);
  }
  const emails = emailsFromText('mail us: Sales@Acme.com and logo@2x.png and sales@acme.com');
  const dedupeOk = emails.length === 1 && emails[0] === 'sales@acme.com';
  if (!dedupeOk) { failed += 1; console.log('FAIL email dedupe', emails); }
  console.log(failed ? `self-test FAILED (${failed})` : 'self-test passed');
  process.exit(failed ? 1 : 0);
}
