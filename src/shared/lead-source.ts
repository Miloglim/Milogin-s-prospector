export const LEAD_SOURCE_CHANNELS = {
  TRADESPARQ_SEARCH: 'leadSource:tradesparq-search',
} as const;

export type {
  TradesparqQuery, TradesparqAnswer, TradesparqCompanyHit, TradesparqCompanyInfo,
  TradesparqTradeRecord, TradesparqDictionaries, TradesparqDictionaryItem,
  TradesparqDateRange, TradesparqRole, TradesparqLogistics, TradesparqCompanyStatus,
} from '../../server/core/lead-source';
export { LEAD_SOURCE_ROUTES, LEAD_SOURCE_LIMITS, parseTradesparqQuery } from '../../server/core/lead-source';
