import { randomUUID } from 'node:crypto';
import { getRawDb } from '../db';
import type { InboxQuoteCard, InboxQuoteCandidate, InboxQuoteCardState, InboxQuoteFollowup, InboxQuoteSourceStatus } from '../../shared/inbox';

export const INQUIRY_QUOTE_DDL = `
CREATE TABLE IF NOT EXISTS inbox_quote_cards (
  message_id INTEGER PRIMARY KEY REFERENCES inbox_messages(id) ON DELETE CASCADE,
  message_key TEXT NOT NULL,
  case_id TEXT NOT NULL,
  quote_case_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  state TEXT NOT NULL,
  fields_json TEXT NOT NULL DEFAULT '{}',
  missing_fields_json TEXT NOT NULL DEFAULT '[]',
  selected_candidate_json TEXT,
  candidates_json TEXT NOT NULL DEFAULT '[]',
  source_status_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  error TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_inbox_quote_case ON inbox_quote_cards(quote_case_id);
CREATE TABLE IF NOT EXISTS inbox_quote_followups (
  followup_id TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES inbox_messages(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','done')),
  operation_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_quote_followup_due
  ON inbox_quote_followups(status, due_at);
`;

function candidate(value: unknown): InboxQuoteCandidate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return {
    id: String(row.id || ''), carrier: typeof row.carrier === 'string' ? row.carrier : null,
    pol: typeof row.pol === 'string' ? row.pol : null, pod: typeof row.pod === 'string' ? row.pod : null,
    containerType: typeof row.containerType === 'string' ? row.containerType : null,
    price: typeof row.price === 'number' ? row.price : null, currency: typeof row.currency === 'string' ? row.currency : null,
    etd: typeof row.etd === 'string' ? row.etd : null, validFrom: typeof row.validFrom === 'string' ? row.validFrom : null,
    validTo: typeof row.validTo === 'string' ? row.validTo : null, sourceUpdatedAt: typeof row.sourceUpdatedAt === 'string' ? row.sourceUpdatedAt : null,
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    sourceGroup: typeof row.sourceGroup === 'string' ? row.sourceGroup : null,
    sender: typeof row.sender === 'string' ? row.sender : null,
    msgTime: typeof row.msgTime === 'string' ? row.msgTime : null,
    note: typeof row.note === 'string' ? row.note : null,
    status: typeof row.status === 'string' ? row.status : null,
    messageText: typeof row.messageText === 'string' ? row.messageText : null,
    imageName: typeof row.imageName === 'string' ? row.imageName : null,
    sourceKind: typeof row.sourceKind === 'string' ? row.sourceKind : null,
  };
}

function sourceStatus(value: unknown): InboxQuoteSourceStatus | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = String(row.status || '');
  if (!['ok', 'pending', 'error', 'timeout', 'skipped'].includes(status)) return null;
  return {
    key: String(row.key || ''),
    status: status as InboxQuoteSourceStatus['status'],
    count: typeof row.count === 'number' ? row.count : undefined,
    message: typeof row.message === 'string' ? row.message : undefined,
    elapsedMs: typeof row.elapsedMs === 'number' ? row.elapsedMs : undefined,
    cached: typeof row.cached === 'boolean' ? row.cached : undefined,
  };
}

function parse<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { /* corrupt cache is ignored and rebuilt from center */ return fallback; }
}

export function saveInboxQuoteCard(card: InboxQuoteCard): void {
  getRawDb().prepare(`INSERT INTO inbox_quote_cards(message_id,message_key,case_id,quote_case_id,quote_id,state,fields_json,missing_fields_json,selected_candidate_json,candidates_json,source_status_json,summary,error,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(message_id) DO UPDATE SET message_key=excluded.message_key,case_id=excluded.case_id,quote_case_id=excluded.quote_case_id,
      quote_id=excluded.quote_id,state=excluded.state,fields_json=excluded.fields_json,missing_fields_json=excluded.missing_fields_json,
      selected_candidate_json=excluded.selected_candidate_json,candidates_json=excluded.candidates_json,source_status_json=excluded.source_status_json,summary=excluded.summary,
      error=excluded.error,updated_at=CURRENT_TIMESTAMP`).run(
    card.messageId, card.messageKey, card.caseId, card.quoteCaseId, card.quoteId, card.state,
    JSON.stringify(card.fields), JSON.stringify(card.missingFields), card.selectedCandidate ? JSON.stringify(card.selectedCandidate) : null,
    JSON.stringify(card.candidates), JSON.stringify(card.sourceStatus || []), card.summary, card.error,
  );
}

export function saveInboxQuoteFollowup(input:{messageId:number;title:string;dueAt:string;operationKey:string}):InboxQuoteFollowup{
  const db=getRawDb();
  const existing=db.prepare('SELECT followup_id,created_at FROM inbox_quote_followups WHERE operation_key=?').get(input.operationKey) as {followup_id:string;created_at:string}|undefined;
  const followupId=existing?.followup_id??randomUUID();
  db.prepare(`INSERT INTO inbox_quote_followups(followup_id,message_id,title,due_at,status,operation_key,created_at,completed_at)
    VALUES(?,?,?,?,'open',?,CURRENT_TIMESTAMP,NULL)
    ON CONFLICT(operation_key) DO UPDATE SET message_id=excluded.message_id,title=excluded.title,due_at=excluded.due_at,status='open',completed_at=NULL`).run(
    followupId,input.messageId,input.title,input.dueAt,input.operationKey,
  );
  return db.prepare('SELECT followup_id AS followupId,message_id AS messageId,title,due_at AS dueAt,status,created_at AS createdAt,completed_at AS completedAt FROM inbox_quote_followups WHERE followup_id=?').get(followupId) as InboxQuoteFollowup;
}

export function completeInboxQuoteFollowup(followupId:string,completedAt=new Date().toISOString()):boolean{
  if(!followupId)return false;
  return getRawDb().prepare(`UPDATE inbox_quote_followups SET status='done',completed_at=?
    WHERE followup_id=? AND status='open'`).run(completedAt,followupId).changes>0;
}

export function listInboxQuoteCards(messageIds:number[]):Map<number,InboxQuoteCard>{
  const result=new Map<number,InboxQuoteCard>();
  if(!messageIds.length)return result;
  try{
    for(let start=0;start<messageIds.length;start+=400){
      const chunk=messageIds.slice(start,start+400);
      const db=getRawDb();
      const rows=db.prepare(`SELECT * FROM inbox_quote_cards WHERE message_id IN (${chunk.map(()=>'?').join(',')})`).all(...chunk) as Array<Record<string,unknown>>;
      const followups=db.prepare(`SELECT followup_id AS followupId,message_id AS messageId,title,due_at AS dueAt,status,created_at AS createdAt,completed_at AS completedAt
        FROM inbox_quote_followups WHERE message_id IN (${chunk.map(()=>'?').join(',')}) AND status='open' ORDER BY due_at ASC`).all(...chunk) as InboxQuoteFollowup[];
      const followupByMessage=new Map<number,InboxQuoteFollowup>();
      for(const followup of followups)if(!followupByMessage.has(followup.messageId))followupByMessage.set(followup.messageId,followup);
      for(const row of rows)result.set(Number(row.message_id),{
        messageId:Number(row.message_id),messageKey:String(row.message_key),caseId:String(row.case_id),
        quoteCaseId:String(row.quote_case_id),quoteId:String(row.quote_id),state:String(row.state) as InboxQuoteCardState,
        fields:parse(String(row.fields_json),{}),missingFields:parse(String(row.missing_fields_json),[]),
        selectedCandidate:candidate(parse(String(row.selected_candidate_json || 'null'),null)),
        candidates:parse<unknown[]>(String(row.candidates_json),[]).map(candidate).filter((item):item is InboxQuoteCandidate=>!!item),
        sourceStatus:parse<unknown[]>(String(row.source_status_json || '[]'),[]).map(sourceStatus).filter((item):item is InboxQuoteSourceStatus=>!!item),
        summary:String(row.summary || ''),error:row.error?String(row.error):null,updatedAt:String(row.updated_at),followUp:followupByMessage.get(Number(row.message_id))??null,
      });
    }
  }catch{/* older databases may not have the cache table until migration runs */}
  return result;
}

export function inboxQuoteCard(messageId:number):InboxQuoteCard|null{return listInboxQuoteCards([messageId]).get(messageId)??null;}
