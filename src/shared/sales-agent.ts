export const SALES_AGENT_CHANNELS = {
  guide: 'ai:salesGuide',
} as const;

import type { SalesAgentGuideResult } from '../../server/core/sales-agent';

export {
  parseSalesAgentGuideInput,
  parseSalesAgentGuideResult,
  SALES_AGENT_ROUTE,
  SALES_AGENT_ROUTES,
  SALES_AGENT_LIMITS,
  SALES_TASK_PRIORITIES,
  SALES_TASK_KINDS,
  SALES_TASK_ACTION_TYPES,
} from '../../server/core/sales-agent';

export type SalesAgentGuideResponse =
  | { ok: true; data: SalesAgentGuideResult }
  | { ok: false; error: string };

export type {
  SalesAgentGuideInput,
  SalesAgentGuideResult,
  SalesQuoteOption,
  SalesTaskAction,
  SalesTaskActionParam,
  SalesTaskActionType,
  SalesTaskCard,
  SalesTaskKind,
  SalesTaskPriority,
} from '../../server/core/sales-agent';
