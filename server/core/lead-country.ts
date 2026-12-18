// Country signal detection for directory rows.
// The rule is deliberately conservative: only flag when the address clearly
// names a different country, or carries a US state + ZIP / Canadian province +
// postal code that contradicts the declared country. Anything ambiguous stays
// unflagged so real leads are not buried.

const COUNTRY_ALIASES: Record<string, string> = {
  vietnam: 'VN', 'viet nam': 'VN', 'việt nam': 'VN',
  thailand: 'TH', indonesia: 'ID', malaysia: 'MY', philippines: 'PH',
  singapore: 'SG', india: 'IN', 'united arab emirates': 'AE', uae: 'AE',
  pakistan: 'PK', bangladesh: 'BD', 'sri lanka': 'LK', 'saudi arabia': 'SA',
  germany: 'DE', netherlands: 'NL', belgium: 'BE', france: 'FR',
  spain: 'ES', italy: 'IT', greece: 'GR', turkey: 'TR', romania: 'RO',
  bulgaria: 'BG', israel: 'IL', 'united states': 'US', 'united states of america': 'US',
  usa: 'US', canada: 'CA', brazil: 'BR', argentina: 'AR', peru: 'PE',
  chile: 'CL', colombia: 'CO', mexico: 'MX', nigeria: 'NG', ghana: 'GH',
  kenya: 'KE', tanzania: 'TZ', 'south africa': 'ZA', morocco: 'MA',
  egypt: 'EG', 'ivory coast': 'CI', "cote d'ivoire": 'CI',
};

const US_STATES = new Set([
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut',
  'delaware', 'florida', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas',
  'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota',
  'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'new hampshire', 'new jersey',
  'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon',
  'pennsylvania', 'rhode island', 'south carolina', 'south dakota', 'tennessee', 'texas',
  'utah', 'vermont', 'virginia', 'washington', 'west virginia', 'wisconsin', 'wyoming',
  'district of columbia',
]);

const CA_PROVINCES = new Set([
  'alberta', 'british columbia', 'manitoba', 'new brunswick', 'newfoundland',
  'nova scotia', 'ontario', 'prince edward island', 'quebec', 'saskatchewan',
]);

const hasWord = (text: string, word: string): boolean => new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z])`, 'i').test(text);

export const COUNTRY_MISMATCH_FLAG = 'country-mismatch';

/**
 * Returns a review flag when the address contradicts the declared country.
 * Empty string means no flag.
 */
export function detectCountryMismatch(country: string, address?: string): string {
  const declared = (country ?? '').trim().toUpperCase().slice(0, 2);
  const text = (address ?? '').trim();
  if (!/^[A-Z]{2}$/.test(declared) || text.length < 5) return '';

  for (const [alias, iso] of Object.entries(COUNTRY_ALIASES)) {
    if (iso !== declared && hasWord(text, alias)) return COUNTRY_MISMATCH_FLAG;
  }

  if (declared !== 'US') {
    const usState = [...US_STATES].some(state => hasWord(text, state));
    if (usState && /\b\d{5}(-\d{4})?\b/.test(text)) return COUNTRY_MISMATCH_FLAG;
  }

  if (declared !== 'CA') {
    const caProvince = [...CA_PROVINCES].some(province => hasWord(text, province));
    if (caProvince && /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/.test(text)) return COUNTRY_MISMATCH_FLAG;
  }

  return '';
}
