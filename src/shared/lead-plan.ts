export const LEAD_PLAN_CHANNELS = { get: 'leadPlan:get', draft: 'leadPlan:draft' } as const;

export type LeadPlanBucketKey = 'reply' | 'overdue' | 'never' | 'stalled' | 'active';
export type LeadPlanAction = 'reply' | 'createTasks' | 'createCampaign' | 'open';

export interface LeadPlanItem {
  contactId: number;
  customerId: string;
  name: string;
  company: string;
  email: string;
  country: string | null;
  reason: string;
  dueAt?: string | null;
  lastFollowupAt?: string | null;
  taskId?: string;
  taskVersion?: number;
  taskDueAt?: string;
  messageId?: number;
}

export interface LeadPlanBucket {
  key: LeadPlanBucketKey;
  title: string;
  hint: string;
  action: LeadPlanAction;
  count: number;
  items: LeadPlanItem[];
}

export interface LeadPlan {
  generatedAt: string;
  total: number;
  /** Contacts skipped because an open follow-up task already exists. */
  scheduled?: number;
  buckets: LeadPlanBucket[];
}

export interface LeadPlanDraft {
  subject: string;
  body: string;
  language: string;
  sampleCount: number;
}
