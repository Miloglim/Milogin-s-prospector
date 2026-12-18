// Lane and query definitions for the external lead hunt.
// Keep this file data-only: no network, no file IO.

export const LANES = {
  sea: {
    label: '东南亚',
    priority: 2,
    cities: [
      ['Ho Chi Minh City', 'VN'], ['Hai Phong', 'VN'], ['Bangkok', 'TH'],
      ['Laem Chabang', 'TH'], ['Jakarta', 'ID'], ['Surabaya', 'ID'],
      ['Port Klang', 'MY'], ['Manila', 'PH'], ['Singapore', 'SG'],
    ],
  },
  mir: {
    label: '中印红',
    priority: 2,
    cities: [
      ['Mumbai', 'IN'], ['Nhava Sheva', 'IN'], ['Chennai', 'IN'],
      ['Dubai', 'AE'], ['Jebel Ali', 'AE'], ['Karachi', 'PK'],
      ['Chittagong', 'BD'], ['Colombo', 'LK'], ['Jeddah', 'SA'],
    ],
  },
  eu: {
    label: '欧地',
    priority: 1,
    cities: [
      ['Hamburg', 'DE'], ['Rotterdam', 'NL'], ['Antwerp', 'BE'],
      ['Le Havre', 'FR'], ['Valencia', 'ES'], ['Genoa', 'IT'],
      ['Piraeus', 'GR'], ['Istanbul', 'TR'],
    ],
  },
  bsi: {
    label: '黑以',
    priority: 2,
    cities: [
      ['Constanta', 'RO'], ['Burgas', 'BG'], ['Poti', 'GE'],
      ['Ashdod', 'IL'], ['Haifa', 'IL'], ['Thessaloniki', 'GR'],
    ],
  },
  na: {
    label: '美加',
    priority: 4,
    cities: [
      ['Los Angeles', 'US'], ['Long Beach', 'US'], ['New York', 'US'],
      ['Houston', 'US'], ['Savannah', 'US'], ['Vancouver', 'CA'],
      ['Toronto', 'CA'], ['Montreal', 'CA'],
    ],
  },
  latam: {
    label: '拉美',
    priority: 1,
    cities: [
      ['Santos', 'BR'], ['Sao Paulo', 'BR'], ['Buenos Aires', 'AR'],
      ['Callao', 'PE'], ['Valparaiso', 'CL'], ['Cartagena', 'CO'],
      ['Manzanillo', 'MX'], ['Veracruz', 'MX'],
    ],
  },
  af: {
    label: '非洲',
    priority: 3,
    cities: [
      ['Lagos', 'NG'], ['Tema', 'GH'], ['Mombasa', 'KE'],
      ['Dar es Salaam', 'TZ'], ['Durban', 'ZA'], ['Casablanca', 'MA'],
      ['Alexandria', 'EG'], ['Abidjan', 'CI'],
    ],
  },
};

// Each query is one Google Maps search string. Keep it short: Maps matches on
// business category, so long natural language queries return nothing useful.
export const QUERIES = [
  'freight forwarder',
  'customs broker',
  'shipping agent',
  'china freight consolidation',
];

// Weekday rotation. 1 = Monday .. 5 = Friday. Weekend runs are not scheduled.
// 主攻航线（拉美、欧地）优先占位：每个工作日至少一条，周二双主攻。
// 次攻与观察只补剩余名额。
export const ROTATION = {
  1: ['eu', 'sea'],
  2: ['latam', 'eu'],
  3: ['eu', 'bsi'],
  4: ['latam', 'af'],
  5: ['latam', 'mir'],
};

export function rotationFor(date = new Date()) {
  const day = date.getDay();
  const lanes = ROTATION[day];
  return lanes ? [...lanes] : [];
}

export function citiesFor(lane, limitPerLane = Infinity) {
  const entry = LANES[lane];
  if (!entry) throw new Error(`unknown lane: ${lane}`);
  return entry.cities.slice(0, limitPerLane);
}

/** Places per search word, by priority: main lanes get the deepest coverage. */
export const CAP_BY_PRIORITY = { 1: 30, 2: 20, 3: 15, 4: 0 };

/**
 * Today's plan: which lanes to run and how deep.
 * Priority 4 lanes are skipped entirely — they belong to another team.
 */
export function planFor(date = new Date()) {
  return rotationFor(date)
    .map(key => ({
      lane: key,
      label: LANES[key].label,
      priority: LANES[key].priority,
      cities: rotateCities(LANES[key].cities, LANES[key].priority <= 2 ? 2 : 1, date),
      cap: CAP_BY_PRIORITY[LANES[key].priority] ?? 15,
    }))
    .filter(item => item.cap > 0)
    .sort((a, b) => a.priority - b.priority);
}

/**
 * Take `count` cities starting from a date-derived offset so a lane cycles
 * through its whole city list instead of hitting the first ones every time.
 */
export function rotateCities(cities, count, date = new Date()) {
  if (!cities.length) return [];
  const dayIndex = Math.floor(date.getTime() / 86400000);
  const start = dayIndex % cities.length;
  const picked = [];
  for (let i = 0; i < cities.length && picked.length < count; i += 1) {
    picked.push(cities[(start + i) % cities.length]);
  }
  return picked;
}

// Google Maps geocodes "City, Country name" far more reliably than an ISO code.
export const COUNTRY_NAME = {
  VN: 'Vietnam', TH: 'Thailand', ID: 'Indonesia', MY: 'Malaysia', PH: 'Philippines',
  SG: 'Singapore', IN: 'India', AE: 'United Arab Emirates', PK: 'Pakistan',
  BD: 'Bangladesh', LK: 'Sri Lanka', SA: 'Saudi Arabia', DE: 'Germany',
  NL: 'Netherlands', BE: 'Belgium', FR: 'France', ES: 'Spain', IT: 'Italy',
  GR: 'Greece', TR: 'Turkey', RO: 'Romania', BG: 'Bulgaria', GE: 'Georgia',
  IL: 'Israel', US: 'United States', CA: 'Canada', BR: 'Brazil',
  AR: 'Argentina', PE: 'Peru', CL: 'Chile', CO: 'Colombia', MX: 'Mexico',
  NG: 'Nigeria', GH: 'Ghana', KE: 'Kenya', TZ: 'Tanzania', ZA: 'South Africa',
  MA: 'Morocco', EG: 'Egypt', CI: 'Ivory Coast',
};

export function locationQuery(city, iso) {
  const name = COUNTRY_NAME[iso];
  return name ? `${city}, ${name}` : `${city}, ${iso}`;
}
