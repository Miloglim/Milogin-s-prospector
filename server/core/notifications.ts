import type {ContactShareStatus} from './contact-sharing';
import type {Result} from './crm';
import type {AiProposalState} from './sales-case';
import type {ContactAssignmentStatus} from './contact-assignments';
export const NOTIFICATION_ROUTES={feed:'/api/crm/notifications',events:'/api/crm/events',readAll:'/api/crm/notifications/read-all'} as const;
export const NOTIFICATION_LIMITS={page:50,pageMax:100,history:100,scanMax:500,dispatchBatch:50,deviceMax:80,cursorDigits:19,poll_ms:1000,stream_poll_ms:2000,stream_max:32,buffer_bytes:16384} as const;
export const NOTIFICATION_CURSOR_MAX=9223372036854775807n;
export type NotificationEvent='crm.customer.created'|'crm.lead.published'|'crm.lead.claimed'|'crm.lead.followup'|'crm.lead.assigned'|'crm.deal.overlap_detected'|'crm.task.due'|'crm.opportunity.created'|'crm.opportunity.stage_changed'|'crm.ai.deal_won'|'crm.contact.assignment.requested'|'crm.contact.assignment.accepted'|'crm.contact.assignment.rejected'|'crm.contact.assignment.cancelled'|'crm.contact.assignment.expired'|'crm.contact.assignment.transfer_requested'|'crm.contact.assignment.transferred'|'crm.contact.assignment.transfer_cancelled'|'crm.contact.updated'|'crm.contact.followup'|'crm.contact.share.requested'|'crm.contact.share.accepted'|'crm.contact.share.rejected'|'crm.contact.share.revoked'|'crm.contact.share.updated'|'crm.team.attention.opened'|'crm.team.attention.acknowledged'|'crm.team.attention.resolved'|'crm.team.attention.dismissed';
export type ContactNotificationOpenMode='assignment'|'contact'|'monitor';
export interface NotificationValueChange {field:string;from:string|null;to:string|null;}
export interface NotificationChange {
  kind:'mail'|'followup'|'fields'|'task'|'opportunity'|'deal_won'|'assignment'|'share'|'customer';
  fields?:string[];
  changes?:NotificationValueChange[];
  stage?:string|null;
  contactStatus?:string|null;
  method?:string|null;
  note?:string|null;
  title?:string|null;
  direction?:string|null;
  from?:string|null;
}
export interface Notification {
  id:string;eventType:NotificationEvent;customerId:string;version:number;cursor:string;createdAt:string;read:boolean;
  canOpen?:boolean;contactOpenMode?:ContactNotificationOpenMode;taskId?:string;attentionItemId?:string;opportunityId?:string;
  overlapNoticeId?:string;shareTargetUserId?:string;shareId?:string;shareStatus?:ContactShareStatus;requestId?:string;
  assignmentStatus?:ContactAssignmentStatus;assignmentGroupId?:string;assignmentGroupCount?:number;contactId?:number;
  mailEventId?:string;mailMessageKey?:string;salesCaseId?:string;proposalId?:string;proposalStatus?:AiProposalState;
  change?:NotificationChange;
  summary?:{companyName:string;contactName?:string|null;actorName?:string|null;note?:string|null};
}
export interface FeedQuery {deviceId:string;after:string;limit:number;latest?:boolean;}
export interface FeedPage {items:Notification[];nextCursor:string;hasMore:boolean;resyncRequired?:boolean;}
export interface NotificationReadAllReceipt {marked:number;}
export interface NotificationRepository {
 feed(hash:string,query:FeedQuery):Promise<Result<FeedPage>>;
 read(hash:string,id:string):Promise<Result<void>>;
 readAll(hash:string):Promise<Result<NotificationReadAllReceipt>>;
 watermark(hash:string):Promise<Result<string>>;
 dispatch():Promise<Result<number>>;
}

