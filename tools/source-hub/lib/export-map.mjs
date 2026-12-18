export const EXPORT_HEADERS = [
  'companyName', 'country', 'customerType', 'website', 'name', 'title', 'phone', 'email', 'sourceLevel1', 'sourceLevel2',
];

export const LANE_COUNTRIES = {
  sea: ['VN', 'TH', 'ID', 'MY', 'PH', 'SG'],
  mir: ['IN', 'AE', 'PK', 'BD', 'LK', 'SA'],
  eu: ['DE', 'NL', 'BE', 'FR', 'ES', 'IT', 'GR', 'TR'],
  bsi: ['RO', 'BG', 'GE', 'IL', 'GR'],
  na: ['US', 'CA'],
  latam: ['BR', 'AR', 'PE', 'CL', 'CO', 'MX'],
  af: ['NG', 'GH', 'KE', 'TZ', 'ZA', 'MA', 'EG', 'CI'],
};

export const LANE_LABELS = {
  sea: '东南亚', mir: '中印红', eu: '欧地', bsi: '黑以', na: '美加', latam: '拉美', af: '非洲',
};

const text = (value, max = 300) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export function sourceLabel(source) {
  if (source === 'fiata') return 'FIATA';
  if (source === 'freightnet') return 'Freightnet';
  if (source === 'tradesparq') return '外贸公社';
  return '外部采集';
}

export function laneMatches(lane, country) {
  if (!lane) return true;
  const countries = LANE_COUNTRIES[lane];
  return Array.isArray(countries) && countries.includes(text(country, 2).toUpperCase());
}

export function laneForCountry(country) {
  const code = text(country, 2).toUpperCase();
  return Object.entries(LANE_COUNTRIES).find(([, countries]) => countries.includes(code))?.[0] ?? '';
}

export function toImportRow(item, lane = '') {
  const person = Array.isArray(item.persons) ? item.persons[0] : null;
  const rowLane = lane || item.lane || '';
  return {
    companyName: text(item.companyName, 300),
    country: text(item.country, 2).toUpperCase(),
    customerType: '代理',
    website: text(item.website, 300),
    name: text(person?.name, 120),
    title: text(person?.title, 120),
    phone: text(Array.isArray(item.phones) ? item.phones[0] : '', 60),
    email: text(Array.isArray(item.emails) ? item.emails[0] : '', 120).toLowerCase(),
    sourceLevel1: sourceLabel(item.source),
    sourceLevel2: [sourceLabel(item.source), LANE_LABELS[rowLane]].filter(Boolean).join(' · ').slice(0, 120),
  };
}

export function mergeImportRows(rows) {
  const merged = new Map();
  for (const row of rows) {
    if (!row.companyName || !/^[A-Z]{2}$/.test(row.country)) continue;
    const key = `${row.companyName.normalize('NFKC').toLowerCase()}|${row.country}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, row);
      continue;
    }
    for (const field of ['website', 'name', 'title', 'phone', 'email']) {
      if (!existing[field] && row[field]) existing[field] = row[field];
    }
  }
  return [...merged.values()];
}
