export interface ResumeSendQueueRequest {
  campaignId?: string;
  batchId?: string;
}

export interface ResumeSendQueueResult {
  batchId: string;
  queued: number;
  queuedCount: number;
  dropped: number;
}
