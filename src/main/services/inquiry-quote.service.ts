import { createHash, randomUUID } from 'node:crypto';
import type { CenterContact, CenterContactRef, FollowupTask, QuoteCaseDetail, QuoteFields, QuoteFieldValue, QuoteCandidate, SalesCase } from '../../shared/online-crm';
import { CENTER_CONTACT_ROUTE, CENTER_CONTACT_LIMITS, type CenterContactPage } from '../../../server/core/center-contacts';
import { missingQuoteFields, type QuoteFieldKey } from '../../../server/core/quote-case';
import { TASK_ROUTES } from '../../../server/core/tasks';
import { getRawDb } from '../db';
import { htmlToText } from '../core/html-text';
import { listInboxAnalysisViews } from './inbox-analysis.service';
import * as InboxService from './inbox.service';
import { Log } from '../logger';
import { lookupReplyRates } from './agent/reply-rates';
import { searchNavigatorPartnerQuotes } from '../adapters/navigator-partner.adapter';
import { normContainer, parseEmailInquiry, type EmailInquiry } from './agent/email-parse';
import { completeInboxQuoteFollowup, inboxQuoteCard, saveInboxQuoteCard, saveInboxQuoteFollowup } from '../core/inquiry-quote-storage';
import type { InboxQuoteCard, InboxQuoteCandidate, InboxQuoteSourceStatus } from '../../shared/inbox';
import { salesWorkflowClient } from './sales-workflow-client.service';
import { chatJson, generateEmailReply, isAiConfigured } from './ai.service';
import { failResult, okResult, type Result } from '../errors';
import { cleanCarrier } from './rates-clean';

const INQUIRY_CATEGORIES = new Set(['price_inquiry', 'quote_request']);
const MAX_FIELD_TEXT = 500;
const MAX_BODY = 30_000;
const RATE_TASK_DUE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REALTIME_CARRIERS = ['MSK', 'COSCO', 'OOCL', 'CMA', 'CNC'];

interface MailRow { id:number; accountId:number; fromEmail:string; subject:string|null; bodyPreview:string|null; messageId:string|null; matchedContactId:number|null; myRole?:string|null; accountEmail?:string|null; }

function domain(email:string):string { return email.trim().toLowerCase().split('@')[1] || ''; }
function safeText(value:string|null|undefined,max=MAX_FIELD_TEXT):string|null { const text=(value||'').trim(); return text?text.slice(0,max):null; }
function value(fields:QuoteFields,key:QuoteFieldKey):string|string[]|null { const item=fields[key]; return item?.value??null; }
function field(value:string|string[]|null,evidence:string[],confidence=0.8):QuoteFieldValue|undefined {
  if(value===null||value===''||Array.isArray(value)&&!value.length)return undefined;
  return { value,source:'email',evidence,confidence,resolver:null };
}

function localFields(inquiry:EmailInquiry,evidence:string[]):QuoteFields {
  const fields:QuoteFields={};
  if(inquiry.pol)fields.pol=field(inquiry.pol,evidence);
  if(inquiry.pod)fields.pod=field(inquiry.pod,evidence);
  if(inquiry.container)fields.containerTypes=field([inquiry.container],evidence,0.9);
  if(inquiry.cargo)fields.commodity=field(inquiry.cargo,evidence);
  const weight=[inquiry.volumeCbm?`${inquiry.volumeCbm} CBM`:null,inquiry.weightKg?`${inquiry.weightKg} KGS`:null].filter(Boolean).join(' / ');
  if(weight)fields.weight=field(weight,evidence,0.7);
  if(inquiry.incoterm)fields.incoterm=field(inquiry.incoterm,evidence);
  if(inquiry.quoteRef)fields.validity=field(inquiry.quoteRef,evidence,0.4);
  return fields;
}

function mergeMissingFields(base:QuoteFields,supplement:QuoteFields):QuoteFields {
  const merged={...base};
  for(const [key,candidate] of Object.entries(supplement) as Array<[QuoteFieldKey,QuoteFieldValue|undefined]>){
    if(candidate&&!value(merged,key))merged[key]=candidate;
  }
  return merged;
}

function normalizedQueryFields(fields:QuoteFields):QuoteFields {
  const next={...fields};
  const rawCarrier=value(fields,'carrierPreference');
  if(rawCarrier){
    const carriers=(Array.isArray(rawCarrier)?rawCarrier:[rawCarrier])
      .flatMap(item=>item.split(/[,，/、;；+|]+/))
      .map(item=>cleanCarrier(item).carrier)
      .filter(Boolean)
      .filter((item,index,all)=>all.indexOf(item)===index);
    if(carriers.length&&fields.carrierPreference)next.carrierPreference={...fields.carrierPreference,value:carriers};
  }
  const rawContainer=value(fields,'containerTypes');
  if(rawContainer){
    const containers=(Array.isArray(rawContainer)?rawContainer:[rawContainer])
      .flatMap(item=>item.split(/[,，+;；|]+/))
      .map(item=>normContainer(item)||item.trim())
      .filter(Boolean)
      .filter((item,index,all)=>all.indexOf(item)===index);
    if(containers.length&&fields.containerTypes)next.containerTypes={...fields.containerTypes,value:containers};
  }
  return next;
}

function candidateFromRate(row: any):QuoteCandidate {
  const pod=(row.podRaw??row.pod??null) as string|null;
  const id=`rate:${row.sourceGroup??''}:${row.carrier??''}:${row.pol??''}:${pod??''}:${row.container??''}:${row.oceanUsd??''}:${row.validTo??''}`;
  return { id,carrier:safeText(row.carrier,120),pol:safeText(row.pol,160),pod:safeText(pod,160),containerType:safeText(row.container,40),
    price:typeof row.oceanUsd==='number'?row.oceanUsd:null,currency:'USD',etd:safeText(row.etd,80),validFrom:safeText(row.validFrom,80),validTo:safeText(row.validTo,80),
    sourceUpdatedAt:safeText(row.syncedAt??row.sourceUpdatedAt,80),evidence:[],
    sourceGroup:safeText(row.sourceGroup,160),sender:safeText(row.sender,160),msgTime:safeText(row.msgTime,80),
    note:safeText(row.note,500),status:safeText(row.status,80),messageText:safeText(row.messageText,4000),
    imageName:safeText(row.imageUrl,500),sourceKind:'rates' };
}

function localCardCandidate(candidate:QuoteCandidate):InboxQuoteCandidate {
  return {...candidate,evidence:candidate.evidence};
}

function fieldsForCenter(fields:QuoteFields):Record<string,unknown> {return fields as Record<string,unknown>;}

function stableTaskKey(messageKey:string,threadKey:string):string {
  return `quote-rate-missing-${createHash('sha256').update(`${messageKey}\0${threadKey}`).digest('hex').slice(0,48)}`;
}

function rateMissingTitle(fields:QuoteFields):string {
  const pol=String(value(fields,'pol')||'待确认');
  const pod=String(value(fields,'pod')||'待确认');
  const rawContainer=value(fields,'containerTypes');
  const container=Array.isArray(rawContainer)?rawContainer.join('+'):String(rawContainer||'柜型待确认');
  return `补运价：${pol} → ${pod} / ${container}`.slice(0,500);
}

async function createRateMissingTask(client:NonNullable<ReturnType<typeof salesWorkflowClient>>,contact:CenterContact,messageKey:string,threadKey:string,fields:QuoteFields):Promise<boolean>{
  const result=await client.request<FollowupTask>('POST',TASK_ROUTES.tasks,{
    customerId:contact.customerId,
    title:rateMissingTitle(fields),
    dueAt:new Date(Date.now()+RATE_TASK_DUE_MS).toISOString(),
    expectedCustomerVersion:contact.customerVersion,
    sourceKind:'mail_analysis',
    sourceMessageKey:messageKey,
    sourceThreadKey:threadKey,
    idempotencyKey:stableTaskKey(messageKey,threadKey),
  },true);
  if(!result.ok)Log.warn('quote.task',`补运价任务创建失败: ${result.error.message}`);
  return result.ok;
}

async function enrichWithModel(base:QuoteFields,text:string):Promise<QuoteFields>{
  if(!isAiConfigured())return base;
  try{
    const result=await chatJson<unknown>([
      '你是货代运输要求解析器。只输出 JSON，不要解释。',
      '优先从原文逐字提取；缺失时只可根据原文明确出现的船司代码、船名、柜型、重量单位和上下文补全，不得凭常识编造。无法确认的字段填 null。',
      '将运输要求拆成独立字段：pol,pod,containerTypes,commodity,quantity,weight,incoterm,carrierPreference,carrierExclusion,targetPrice,validity,specialRequirements。containerTypes 为数组；weight 统一换算为 KGS；pol/pod 使用原文中的港名或 LOCODE；船司使用标准代码。',
    ].join('\n'),`邮件主题和正文：\n${text}\n\n输出：{"pol":null,"pod":null,"containerTypes":[],"commodity":null,"quantity":null,"weight":null,"incoterm":null,"carrierPreference":null,"carrierExclusion":null,"targetPrice":null,"validity":null,"specialRequirements":null}`);
    if(!result.success||!result.data||typeof result.data!=='object'||Array.isArray(result.data))return base;
    const output=result.data as Record<string,unknown>;
    const merged={...base};
    const add=(key:QuoteFieldKey, raw:unknown)=>{
      if(value(merged,key))return;
      if(typeof raw==='string'){
        const textRaw=raw.trim();
        const permitsNormalization=key==='weight'||key==='containerTypes'||key==='carrierPreference';
        if(!textRaw||textRaw.length>MAX_FIELD_TEXT||(!permitsNormalization&&!text.toUpperCase().includes(textRaw.toUpperCase())))return;
        if(key==='weight'){
          const kg=Number(textRaw.replace(/[^\d.]/g,''));if(!Number.isFinite(kg)||kg<=0)return;
          merged.weight=field(`${Math.round(kg)} KGS`,[textRaw],0.75);return;
        }
        merged[key]=field(key==='containerTypes'?[normContainer(textRaw)||textRaw]:textRaw,[textRaw],0.75);
      } else if(key==='containerTypes'&&Array.isArray(raw)){
        const containers=raw.filter(item=>typeof item==='string'&&item.trim()).map(item=>normContainer(item)!).filter((item):item is string=>!!item);
        if(containers.length)merged.containerTypes=field(containers,containers,0.75);
      } else if(key==='carrierPreference'&&Array.isArray(raw)){
        const carriers=raw.filter(item=>typeof item==='string'&&item.trim()).map(item=>cleanCarrier(item).carrier).filter(Boolean);
        if(carriers.length)merged.carrierPreference=field(carriers,carriers,0.75);
      }
    };
    add('pol',output.pol);add('pod',output.pod);add('containerTypes',output.containerTypes);add('commodity',output.commodity);
    add('quantity',output.quantity);add('weight',output.weight);add('incoterm',output.incoterm);add('carrierPreference',output.carrierPreference);
    add('carrierExclusion',output.carrierExclusion);add('targetPrice',output.targetPrice);add('validity',output.validity);add('specialRequirements',output.specialRequirements);
    return merged;
  }catch(error){Log.warn('quote.extract',`询价字段模型校验跳过: ${error instanceof Error?error.message:String(error)}`);return base;}
}

interface ContactMatch { contact:CenterContact|null; error:string|null }
function exactContact(items:CenterContact[],email:string):CenterContact[]{
  const normalized=email.trim().toLowerCase();
  return items.filter(item=>item.email?.trim().toLowerCase()===normalized);
}
async function findContact(client:NonNullable<ReturnType<typeof salesWorkflowClient>>,fromEmail:string):Promise<ContactMatch>{
  const normalized=fromEmail.trim().toLowerCase();
  try{
    const local=await client.contacts?.({search:normalized,limit:CENTER_CONTACT_LIMITS.pageMax,offset:0});
    if(local?.ok){
      const exact=exactContact(local.data.items,normalized);
      if(exact.length===1)return {contact:exact[0]!,error:null};
      if(exact.length>1)return {contact:null,error:'联系人邮箱匹配到多条记录，请先确认'};
    }
  }catch(error){Log.warn('quote.contact',`本地联系人查询异常: ${error instanceof Error?error.message:String(error)}`);}
  if(client.requestLive){
    try{
      const live=await client.requestLive<CenterContactPage>('GET',`${CENTER_CONTACT_ROUTE}?${new URLSearchParams({search:normalized,limit:String(CENTER_CONTACT_LIMITS.pageMax),offset:'0'})}`);
      if(live.ok){
        const exact=exactContact(live.data.items,normalized);
        if(exact.length===1)return {contact:exact[0]!,error:null};
        if(exact.length>1)return {contact:null,error:'联系人邮箱匹配到多条记录，请先确认'};
      }else{
        Log.warn('quote.contact',`中心实时联系人查询失败: ${live.error.message}`);
      }
    }catch(error){Log.warn('quote.contact',`中心实时联系人查询异常: ${error instanceof Error?error.message:String(error)}`);}
  }
  return {contact:null,error:'未找到对应中心联系人'};
}

function inquiryFromFields(fields:QuoteFields):EmailInquiry{
  const pick=(key:QuoteFieldKey)=>{const raw=fields[key]?.value;return Array.isArray(raw)?raw[0]??null:raw??null;};
  return {container:pick('containerTypes'),containerRaw:pick('containerTypes'),pol:pick('pol'),polCode:null,pod:pick('pod'),podCode:null,
    incoterm:pick('incoterm'),cargo:pick('commodity'),cargoValueUsd:null,quoteRef:null,volumeCbm:null,weightKg:null};
}

interface CompleteQuoteSearchResult {
  candidates: QuoteCandidate[];
  sourceStatus: InboxQuoteSourceStatus[];
}

function sourceStatusFromPackage(pkg: Record<string, unknown>): InboxQuoteSourceStatus[] {
  const raw = pkg.sources;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).flatMap(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    const status = String(row.status || '');
    if (!['ok', 'pending', 'error', 'timeout', 'skipped'].includes(status)) return [];
    return [{
      key,
      status: status as InboxQuoteSourceStatus['status'],
      count: typeof row.count === 'number' ? row.count : undefined,
      message: typeof row.message === 'string' ? row.message : typeof row.error === 'string' ? row.error : undefined,
      elapsedMs: typeof row.elapsed_ms === 'number' ? row.elapsed_ms : undefined,
      cached: typeof row.cached === 'boolean' ? row.cached : undefined,
    }];
  });
}

function candidateFromCompleteSource(row: Record<string, unknown>): QuoteCandidate {
  const source = safeText(typeof row.source === 'string' ? row.source : null, 40) || 'navigator';
  const sourceGroup = safeText(typeof row.source_group === 'string' ? row.source_group : null, 160);
  return {
    id: `${source}:${String(row.id || randomUUID())}`,
    carrier: safeText(typeof row.carrier === 'string' ? row.carrier : null, 120),
    pol: safeText(typeof row.pol === 'string' ? row.pol : null, 160),
    pod: safeText(typeof row.pod === 'string' ? row.pod : null, 160),
    containerType: safeText(typeof row.ctype === 'string' ? row.ctype : null, 40),
    price: typeof row.price === 'number' ? row.price : null,
    currency: safeText(typeof row.currency === 'string' ? row.currency : null, 20) || 'USD',
    etd: safeText(typeof row.etd === 'string' ? row.etd : null, 80),
    validFrom: safeText(typeof row.valid_from === 'string' ? row.valid_from : null, 80),
    validTo: safeText(typeof row.valid_to === 'string' ? row.valid_to : null, 80),
    sourceUpdatedAt: safeText(typeof row.updated_at === 'string' ? row.updated_at : null, 80),
    evidence: [],
    sourceGroup: sourceGroup || source,
    sender: safeText(typeof row.sender === 'string' ? row.sender : null, 160),
    msgTime: safeText(typeof row.updated_at === 'string' ? row.updated_at : null, 80),
    note: safeText(typeof row.note === 'string' ? row.note : null, 500),
    status: safeText(typeof row.price_state === 'string' ? row.price_state : source, 80),
    messageText: safeText(typeof row.message_text === 'string' ? row.message_text : null, 4000),
    imageName: safeText(typeof row.image_url === 'string' ? row.image_url : null, 500),
    sourceKind: source,
  };
}

function completeSearchBody(fields: QuoteFields, contextText = ''): Record<string, unknown> {
  const inquiry = inquiryFromFields(fields);
  const rawWeight = value(fields, 'weight');
  const weightText = String(Array.isArray(rawWeight) ? rawWeight[0] : rawWeight || '');
  const kgMatch = weightText.match(/(\d+(?:\.\d+)?)\s*(?:KGS?|千克|公斤)/i);
  const tonMatch = weightText.match(/(\d+(?:\.\d+)?)\s*(?:TONS?|TONNES?|MT|吨)/i);
  const weightKg = kgMatch ? Number(kgMatch[1]) : tonMatch ? Number(tonMatch[1]) * 1000 : null;
  const carrier = value(fields, 'carrierPreference');
  const body: Record<string, unknown> = {
    keyword: [contextText.slice(0, 8000), value(fields, 'commodity'), rawWeight].filter(Boolean).join(' '),
    pol: inquiry.pol,
    pod: inquiry.pod,
    ctypes: inquiry.container ? [inquiry.container] : [],
  };
  if (weightKg) body.weight = Math.max(1000, Math.ceil(weightKg / 1000) * 1000);
  body.carriers = carrier ? (Array.isArray(carrier) ? carrier : [String(carrier)]) : DEFAULT_REALTIME_CARRIERS;
  const etd = value(fields, 'etd');
  if (etd) body.etd_from = Array.isArray(etd) ? etd[0] : etd;
  return body;
}

async function searchCompleteQuoteSources(fields: QuoteFields, contextText = ''): Promise<CompleteQuoteSearchResult> {
  const inquiry = inquiryFromFields(fields);
  // Serialize the two calls so first-time key provisioning cannot race and rotate
  // the Partner credential twice for the same quote request.
  let standardResult: PromiseSettledResult<Awaited<ReturnType<typeof lookupReplyRates>>>;
  let completeResult: PromiseSettledResult<Awaited<ReturnType<typeof searchNavigatorPartnerQuotes>>>;
  try {
    standardResult = { status: 'fulfilled', value: await lookupReplyRates(inquiry, 12) };
  } catch (error) {
    standardResult = { status: 'rejected', reason: error };
  }
  try {
    completeResult = { status: 'fulfilled', value: await searchNavigatorPartnerQuotes(completeSearchBody(fields, contextText), randomUUID()) };
  } catch (error) {
    completeResult = { status: 'rejected', reason: error };
  }
  // The group ledger remains the richest source for original text and screenshots;
  // keep it even when the aggregate endpoint returns a different port spelling.
  const standardRates = standardResult.status === 'fulfilled' ? standardResult.value : null;
  const standardCandidates = (standardRates?.dtos ?? []).map(candidateFromRate);
  const complete = completeResult.status === 'fulfilled' && completeResult.value.ok ? completeResult.value.data : null;
  if (!complete) {
    return {
      candidates: standardCandidates,
      sourceStatus: [
        { key: 'rates', status: standardRates ? 'ok' : 'error', count: standardCandidates.length },
        { key: 'space', status: 'skipped', message: 'Navigator 未返回完整查价能力' },
        { key: 'company', status: 'skipped', message: 'Navigator 未返回完整查价能力' },
        { key: 'realtime', status: 'skipped', message: 'Navigator 未返回完整查价能力' },
        { key: 'spot', status: 'skipped', message: 'Navigator 未返回完整查价能力' },
      ],
    };
  }
  const rows = (Array.isArray(complete.candidates) ? complete.candidates : [])
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
    .filter(row => row.source !== 'rates');
  const sourceStatus = sourceStatusFromPackage(complete);
  const ratesStatus = sourceStatus.find(item => item.key === 'rates');
  if (standardRates) {
    const next = { key: 'rates', status: 'ok' as const, count: standardCandidates.length };
    const index = sourceStatus.findIndex(item => item.key === 'rates');
    if (index >= 0) sourceStatus[index] = next; else sourceStatus.push(next);
  } else if (!ratesStatus) {
    sourceStatus.push({ key: 'rates', status: 'error', count: 0 });
  }
  return {
    candidates: [...standardCandidates, ...rows.map(candidateFromCompleteSource)]
      .filter(candidate => typeof candidate.price === 'number' && candidate.price > 0),
    sourceStatus,
  };
}

export interface InquiryQuoteRuntime {
  onUpdated?: (messageId:number)=>void;
}

export function createInquiryQuoteService(runtime:InquiryQuoteRuntime={}){
  const running=new Set<number>();
  let backfillRunning=false;
  return {
    async analyze(messageId:number):Promise<InboxQuoteCard|null>{
      if(!Number.isSafeInteger(messageId)||messageId<1||running.has(messageId))return null;
      running.add(messageId);
      try{
        const raw=getRawDb();
        const mail=raw.prepare(`SELECT i.id,i.account_id AS accountId,i.from_email AS fromEmail,i.subject,i.body_preview AS bodyPreview,i.message_id AS messageId,i.matched_contact_id AS matchedContactId,i.my_role AS myRole,a.email AS accountEmail
          FROM inbox_messages i LEFT JOIN email_accounts a ON a.id=i.account_id WHERE i.id=?`).get(messageId) as MailRow|undefined;
        if(!mail)return null;
        if(String(mail.myRole||'').toLowerCase()==='cc')return null;
        const analysis=listInboxAnalysisViews([messageId]).get(messageId);
        const existing=inboxQuoteCard(messageId);
        const existingHasCore=!!(existing&&value(existing.fields as QuoteFields,'pol')&&value(existing.fields as QuoteFields,'pod')&&value(existing.fields as QuoteFields,'containerTypes'));
        const existingPod=existing?String(value(existing.fields as QuoteFields,'pod')??''):'';
        const needsRepair=(existing?.state==='fields_pending'&&!existingHasCore)||/@/.test(existingPod);
        // 业务类别已经表达客户的直接业务倾向；requiresAction 只影响下一步文案，不能阻断自动核价。
        if(!analysis||!INQUIRY_CATEGORIES.has(analysis.category))return null;
        if(analysis.status!=='ready'&&!needsRepair)return null;
        const messageKey=mail.messageId||String(messageId);
        const threadKey=`${mail.fromEmail.toLowerCase()}::${(mail.subject||'').replace(/^((re|fw|fwd)\s*[:：]\s*)+/i,'').trim().toLowerCase()||`message:${messageId}`}`;
        if(existing&&!needsRepair&&!['failed','stale','unmatched'].includes(existing.state)){
          if(existing.state!=='rate_missing'||existing.followUp)return existing;
          try{
            const followUp=saveInboxQuoteFollowup({
              messageId,
              title:rateMissingTitle(existing.fields as QuoteFields),
              dueAt:new Date(Date.now()+RATE_TASK_DUE_MS).toISOString(),
              operationKey:stableTaskKey(messageKey,threadKey),
            });
            const healed={...existing,followUp,error:existing.error||'运价库暂未匹配到有效价格，已创建本地补运价跟进',updatedAt:new Date().toISOString()};
            saveInboxQuoteCard(healed);runtime.onUpdated?.(messageId);return healed;
          }catch(error){
            Log.warn('quote.followup',`历史待补运价卡补建跟进失败 message=${messageId}: ${error instanceof Error?error.message:String(error)}`);
            return existing;
          }
        }
        const client=salesWorkflowClient();
        const body=await InboxService.getBody(messageId);
        const plain=htmlToText(body.success?body.data:mail.bodyPreview||'').slice(0,MAX_BODY);
        const sourceText=[mail.subject||'',plain].filter(Boolean).join('\n');
        const local=parseEmailInquiry(sourceText);
        const fields=await enrichWithModel(localFields(local,analysis.evidence),sourceText);
        const taskRef=InboxService.getInboxTaskRef(messageId);
        const linked=taskRef.success?{contactId:taskRef.data.contactId,customerId:taskRef.data.customerId}:undefined;
        const missing=missingQuoteFields(fields);
        let candidates:QuoteCandidate[]=[];
        let sourceStatus:InboxQuoteSourceStatus[]=[];
        let state:'fields_pending'|'ready'|'rate_missing'|'failed'|'unmatched'=missing.length?'fields_pending':'ready';
        let centerState:'fields_pending'|'candidates_ready'|'queries_prepared'|'querying'='fields_pending';
        let error:string|null=null;
        if(!missing.includes('pol')&&!missing.includes('pod')){
          centerState='querying';
          try{
            const complete=await searchCompleteQuoteSources(fields,sourceText);
            candidates=complete.candidates;
            sourceStatus=complete.sourceStatus;
            centerState=candidates.length?'candidates_ready':'queries_prepared';
            if(!candidates.length)state='rate_missing';
          }catch(queryError){state='failed';error=queryError instanceof Error?queryError.message:'运价查询暂不可用';}
        }
        const localRateFollowup=state==='rate_missing'?saveInboxQuoteFollowup({
          messageId,
          title:rateMissingTitle(fields),
          dueAt:new Date(Date.now()+RATE_TASK_DUE_MS).toISOString(),
          operationKey:stableTaskKey(messageKey,threadKey),
        }):null;
        if(localRateFollowup)error='运价库暂未匹配到有效价格，已创建本地补运价跟进';
        const match=client?await findContact(client,mail.fromEmail):{contact:null,error:null};
        const contact=match.contact;
        const ref:CenterContactRef=contact?{contactId:contact.contactId,customerId:contact.customerId}:linked?{contactId:Number(linked.contactId),customerId:linked.customerId}:{contactId:0,customerId:''};
        if(!client||!ref.contactId||!ref.customerId){
          // 中心联系人只承担 Case 同步与回写；本地核价、选择和起草不等待联系人匹配。
          const localCard:InboxQuoteCard={messageId,messageKey,caseId:'',quoteCaseId:'',quoteId:'',state,fields:fieldsForCenter(fields),missingFields:missing,selectedCandidate:null,candidates:candidates.map(localCardCandidate),sourceStatus,summary:analysis.summary,error,updatedAt:new Date().toISOString(),followUp:localRateFollowup};
          saveInboxQuoteCard(localCard);runtime.onUpdated?.(messageId);return localCard;
        }
        const ensured=await client.request<SalesCase>('POST','/api/crm/sales-cases/ensure',{...ref,source:'inquiry'},true);
        if(!ensured.ok){
          const localCard:InboxQuoteCard={messageId,messageKey:mail.messageId||String(messageId),caseId:'',quoteCaseId:'',quoteId:'',state,fields:fieldsForCenter(fields),missingFields:missing,selectedCandidate:null,candidates:candidates.map(localCardCandidate),sourceStatus,summary:analysis.summary,error:ensured.error.message,updatedAt:new Date().toISOString()};
          saveInboxQuoteCard(localCard);runtime.onUpdated?.(messageId);return localCard;
        }
        const detected=await client.request('POST',`/api/crm/sales-cases/${encodeURIComponent(ensured.data.caseId)}/transition`,{state:'inquiry_detected',nextAction:'确认运输需求',summary:analysis.summary,eventType:'inquiry.detected',payload:{messageKey:mail.messageId||String(messageId)}},true);
        if(!detected.ok)Log.warn('quote.case',`询价 Case 首次推进失败: ${detected.error.message}`);
        const preparing=await client.request('POST',`/api/crm/sales-cases/${encodeURIComponent(ensured.data.caseId)}/transition`,{state:'quote_preparing',nextAction:state==='ready'?'确认报价':state==='rate_missing'?'补充运价':'补充运输需求',summary:analysis.summary,eventType:'quote.requested'},true);
        if(!preparing.ok)Log.warn('quote.case',`询价 Case 准备推进失败: ${preparing.error.message}`);
        const subject=mail.subject||'';
        const rateTaskCreated=state==='rate_missing'&&contact?await createRateMissingTask(client,contact,mail.messageId||String(messageId),threadKey,fields):false;
        if(state==='rate_missing')error=rateTaskCreated?'运价库暂未匹配到有效价格，已创建本地补运价跟进并同步中心任务':contact?'运价库暂未匹配到有效价格，已创建本地补运价跟进；中心任务同步失败':'运价库暂未匹配到有效价格，已创建本地补运价跟进';
        const quote=await client.request<QuoteCaseDetail>('POST','/api/crm/quote-cases/upsert',{
          caseId:ensured.data.caseId,messageKey:mail.messageId||String(messageId),threadKey,fields:fieldsForCenter(fields),missingFields:missing,
          state:centerState,selectedCandidate:null,candidates,subject,body:null,reason:'inquiry_background_prepare',
        },true);
        if(!quote.ok){state='failed';error=quote.error.message;}
        const card:InboxQuoteCard={messageId,messageKey,caseId:ensured.data.caseId,quoteCaseId:quote.ok?quote.data.quoteCase.quoteCaseId:'',quoteId:quote.ok?quote.data.draft.quoteId:'',state,fields:fieldsForCenter(fields),missingFields:missing,selectedCandidate:null,candidates:candidates.map(localCardCandidate),sourceStatus,summary:analysis.summary,error:error||(!quote.ok?quote.error.message:null),updatedAt:new Date().toISOString(),followUp:localRateFollowup};
        saveInboxQuoteCard(card);runtime.onUpdated?.(messageId);return card;
      }catch(error){Log.warn('quote.background',`询价准备失败 message=${messageId}: ${error instanceof Error?error.message:String(error)}`);return null;}
      finally{running.delete(messageId);}
    },
    backfillRecent(limit=20):number{
      if(backfillRunning)return 0;
      const capped=Math.min(Math.max(1,Math.floor(limit)||20),50);
      let ids:number[]=[];
      try{
        ids=(getRawDb().prepare(`SELECT m.id FROM inbox_messages m
          JOIN inbox_mail_analyses a ON a.message_id=m.id
          LEFT JOIN inbox_quote_cards c ON c.message_id=m.id
          WHERE a.category IN ('price_inquiry','quote_request')
            AND (a.status='ready' OR json_extract(c.fields_json,'$.pod.value') LIKE '%@%')
            AND m.classification!='sent' AND COALESCE(m.my_role,'')<>'cc'
            AND (c.message_id IS NULL OR json_extract(c.fields_json,'$.pod.value') LIKE '%@%')
          ORDER BY m.received_at DESC LIMIT ?`).all(capped) as Array<{id:number}>).map(row=>Number(row.id));
      }catch(error){Log.warn('quote.backfill',`询价卡补建扫描失败: ${error instanceof Error?error.message:String(error)}`);return 0;}
      if(!ids.length)return 0;
      backfillRunning=true;
      void (async()=>{
        try{for(const id of ids)await this.analyze(id);}
        finally{backfillRunning=false;}
      })();
      return ids.length;
    },
    async select(messageId:number,candidateId:string):Promise<Result<InboxQuoteCard>>{
      const card=inboxQuoteCard(messageId);const client=salesWorkflowClient();
      if(!card)return failResult('报价卡不存在');
      const selected=card.candidates.find(item=>item.id===candidateId);
      if(!selected)return failResult('报价候选不存在');
      if(!card.quoteCaseId){const updated={...card,selectedCandidate:selected,state:'ready' as const,error:null,updatedAt:new Date().toISOString()};saveInboxQuoteCard(updated);runtime.onUpdated?.(messageId);return okResult(updated);}
      if(!client)return failResult('报价选择暂不可用');
      const result=await client.request<QuoteCaseDetail>('POST',`/api/crm/quote-cases/${encodeURIComponent(card.quoteCaseId)}/select`,selected,true);
      if(!result?.ok)return failResult(result?.error?.message||'报价选择暂不可用');
      const updated={...card,selectedCandidate:selected,state:'ready' as const,error:null,updatedAt:new Date().toISOString()};saveInboxQuoteCard(updated);runtime.onUpdated?.(messageId);return okResult(updated);
    },
    async requery(messageId:number,edits:Record<string,string|string[]>):Promise<Result<InboxQuoteCard>>{
      const card=inboxQuoteCard(messageId);const client=salesWorkflowClient();
      if(!card||!client)return failResult('报价卡不存在');
      let fields:QuoteFields={...(card.fields as QuoteFields)};
      for(const [key,raw] of Object.entries(edits)){
        if(!(['pol','pod','containerTypes','quantity','commodity','weight','carrierPreference','carrierExclusion','etd','validity','incoterm','specialRequirements','targetPrice'] as string[]).includes(key))continue;
        if(typeof raw!=='string'&&!Array.isArray(raw))continue;
        fields[key as QuoteFieldKey]={value:raw,source:'user',evidence:[],confidence:1,resolver:null};
      }
      fields=normalizedQueryFields(fields);
      const mail=getRawDb().prepare('SELECT subject,body_preview AS bodyPreview FROM inbox_messages WHERE id=?').get(messageId) as {subject:string|null;bodyPreview:string|null}|undefined;
      const body=await InboxService.getBody(messageId);
      const sourceText=[mail?.subject||'',htmlToText(body.success?body.data:mail?.bodyPreview||'').slice(0,MAX_BODY)].filter(Boolean).join('\n');
      fields=mergeMissingFields(fields,localFields(parseEmailInquiry(sourceText),[]));
      fields=await enrichWithModel(fields,sourceText);
      fields=normalizedQueryFields(fields);
      const missing=missingQuoteFields(fields);
      let candidates:QuoteCandidate[]=[];
      let sourceStatus:InboxQuoteSourceStatus[]=card.sourceStatus??[];
      let localState:'fields_pending'|'ready'|'rate_missing'|'failed'='fields_pending';let centerState:'fields_pending'|'candidates_ready'|'queries_prepared'|'querying'|'draft_ready'='fields_pending';let error:string|null=null;
      if(!missing.includes('pol')&&!missing.includes('pod')){
        centerState='querying';
        try{const complete=await searchCompleteQuoteSources(fields,sourceText);candidates=complete.candidates;sourceStatus=complete.sourceStatus;localState=candidates.length?'ready':'rate_missing';centerState=candidates.length?'candidates_ready':'queries_prepared';}catch(err){localState='failed';error=err instanceof Error?err.message:'运价查询暂不可用';}
      }
      if(localState!=='rate_missing'&&card.followUp?.followupId)completeInboxQuoteFollowup(card.followUp.followupId);
      const followUp=localState==='rate_missing'
        ? card.followUp??saveInboxQuoteFollowup({
          messageId,
          title:rateMissingTitle(fields),
          dueAt:new Date(Date.now()+RATE_TASK_DUE_MS).toISOString(),
          operationKey:stableTaskKey(card.messageKey,card.messageKey),
        })
        : null;
      if(localState==='rate_missing'&&!error)error='运价库暂未匹配到有效价格，已创建本地补运价跟进';
      if(!card.caseId&&!card.quoteCaseId){
        const updated:InboxQuoteCard={...card,state:localState==='failed'?'failed':missing.length?'fields_pending':localState,fields:fieldsForCenter(fields),missingFields:missing,selectedCandidate:null,candidates:candidates.map(localCardCandidate),sourceStatus,error:localState==='failed'||localState==='rate_missing'?error:card.error,updatedAt:new Date().toISOString(),followUp};
        saveInboxQuoteCard(updated);runtime.onUpdated?.(messageId);return okResult(updated);
      }
      const result=card.quoteCaseId
        ? await client.request<QuoteCaseDetail>('POST',`/api/crm/quote-cases/${encodeURIComponent(card.quoteCaseId)}/requery`,{fields,missingFields:missing,candidates,state:centerState,selectedCandidate:null,reason:'user_fields_changed'},true)
        : await client.request<QuoteCaseDetail>('POST','/api/crm/quote-cases/upsert',{caseId:card.caseId,messageKey:card.messageKey,threadKey:`${card.messageKey}`,fields,missingFields:missing,state:centerState,selectedCandidate:null,candidates,reason:'user_fields_changed'},true);
      if(!result.ok){localState='failed';error=result.error.message;}
      const updated:InboxQuoteCard={...card,state:localState,fields:fieldsForCenter(fields),missingFields:missing,selectedCandidate:null,candidates:candidates.map(localCardCandidate),sourceStatus,quoteCaseId:result.ok?result.data.quoteCase.quoteCaseId:card.quoteCaseId,quoteId:result.ok?result.data.draft.quoteId:card.quoteId,error,updatedAt:new Date().toISOString(),followUp};saveInboxQuoteCard(updated);runtime.onUpdated?.(messageId);return okResult(updated);
    },
    async draft(messageId:number):Promise<Result<{subject:string;body:string;kind:'clarification'|'quote'}>>{
      const card=inboxQuoteCard(messageId);
      if(!card)return failResult('报价卡不存在');
      const raw=getRawDb().prepare('SELECT from_email AS fromEmail,subject,body_preview AS bodyPreview FROM inbox_messages WHERE id=?').get(messageId) as {fromEmail:string;subject:string|null;bodyPreview:string|null}|undefined;
      if(!raw)return failResult('邮件不存在');
      const missing=card.missingFields.filter((key):key is 'pol'|'pod'=>key==='pol'||key==='pod');
      if(missing.length){
        const labels={pol:'Port of loading (POL)',pod:'Port of discharge (POD)'} as const;
        const subject=(raw.subject?.match(/^Re:\s*/i)?raw.subject:`Re: ${raw.subject||''}`).trim();
        const body=['Dear Sir or Madam,','','Thank you for your inquiry. To prepare an accurate quotation, please confirm the following:',
          ...missing.map(key=>`- ${labels[key]}`),'','Once confirmed, we will check the latest freight rate and send you the quotation.','','Best regards,','YQN'].join('\n');
        return okResult({subject,body,kind:'clarification'});
      }
      if(!card.selectedCandidate)return failResult('先选择一条报价');
      const body=await InboxService.getBody(messageId);const plain=htmlToText(body.success?body.data:raw.bodyPreview||'').slice(0,8000);
      const client=salesWorkflowClient();
      const contact=client?await findContact(client,raw.fromEmail):{contact:null,error:null};
      const rates=(card.selectedCandidate?[card.selectedCandidate]:[]).concat(card.candidates.filter(item=>item.id!==card.selectedCandidate!.id)).map(item=>({carrier:item.carrier,container:item.containerType,pol:item.pol,pod:item.pod,price:item.price,validFrom:item.validFrom,validTo:item.validTo,note:null}));
      const generated=await generateEmailReply({language:'EN',companyName:contact.contact?.companyName||'',contactName:[contact.contact?.firstName,contact.contact?.lastName].filter(Boolean).join(' ')||raw.fromEmail,fromEmail:raw.fromEmail,subject:raw.subject,bodyText:plain,rates,emailFacts:{container:card.selectedCandidate.containerType,pol:card.selectedCandidate.pol,pod:card.selectedCandidate.pod}});
      if(!generated.success)return failResult(generated.error);
      const subjectMatch=generated.data.match(/^(?:SUBJECT|主题)\s*[:：]\s*(.+)$/im);const subject=(subjectMatch?.[1]||`Re: ${raw.subject||''}`).trim();
      const replyBody=generated.data.replace(/^(?:SUBJECT|主题)\s*[:：].*$/im,'').trim();
      if(card.quoteCaseId&&client)await client.request('POST',`/api/crm/quote-cases/${encodeURIComponent(card.quoteCaseId)}/requery`,{fields:card.fields,candidates:card.candidates,selectedCandidate:card.selectedCandidate,state:'draft_ready',subject,body:replyBody,reason:'reply_draft_created'},true);
      return okResult({subject,body:replyBody,kind:'quote'});
    },
  };
}

export type InquiryQuoteService=ReturnType<typeof createInquiryQuoteService>;
