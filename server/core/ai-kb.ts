import { QYN_OS_EMAIL_ANALYZE_ROUTE } from './qyn-os-email';

export const KB_AGENT_ROUTES = {
  agents: '/api/ai/kb/agents',
  bindStart: '/api/ai/kb/bind/start',
  bindStatus: '/api/ai/kb/bind/status',
  chat: '/api/ai/kb/chat',
  analyzeEmail: QYN_OS_EMAIL_ANALYZE_ROUTE,
} as const;

export const KB_AGENTS = [
  { key: 'navigator', name: 'Navigator 运价助手', agentId: '223e4620-7cfe-4850-b50f-ac342f357317' },
  { key: 'prospector', name: 'Prospector 销售助手', agentId: '1d3d7eb6-f34f-40d1-85c5-862b5ee24c56' },
  { key: 'qyn-os-sales', name: 'YQN OS 销售 Agent', agentId: null },
] as const;

export type KbAgentKey = typeof KB_AGENTS[number]['key'];
export type KbAgent = typeof KB_AGENTS[number];
export type ResolvedKbAgent = Omit<KbAgent, 'agentId'> & { agentId: string };

export const DEFAULT_QYN_OS_SALES_AGENT_NAME = 'sell-agent-navigator';

export const KB_LIMITS = {
  maxQuestionChars: 4000,
  maxContextChars: 2000,
  tokenRefreshEarlyMs: 2 * 60 * 60 * 1000,
  bindStateTtlMs: 10 * 60 * 1000,
  chatTimeoutMs: 120_000,
} as const;

export function kbAgent(key: unknown) {
  return KB_AGENTS.find((agent) => agent.key === key) ?? null;
}

export function isDynamicKbAgent(agent: KbAgent): agent is Extract<KbAgent, { agentId: null }> {
  return agent.agentId === null;
}

export interface KbChatInput {
  assistant: KbAgentKey;
  question: string;
  session_id?: string;
  context?: Record<string, unknown>;
}

export interface KbCredentials {
  refreshToken: string | null;
  token: string | null;
  expiresAt: string | null;
  lastError: string | null;
}
