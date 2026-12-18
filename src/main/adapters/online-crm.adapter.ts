import type { ImportFileContent } from "../../shared/online-crm";
import { LEAD_SOURCE_ROUTES, type TradesparqAnswer, type TradesparqQuery } from '../../shared/lead-source';
import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isValidBase64, parseImportTable } from './import-table.adapter';
import { failure, success } from '../../../server/core/crm';
import { DESKTOP_AUTH_ROUTES } from '../../../server/core/desktop-session';
import { API_ROUTES } from '../../../server/core/auth';
import type { DesktopDeviceContext, DesktopLoginResponse } from '../../../server/core/desktop-session';
import { DESKTOP_HANDOFF_ROUTES, emptyDeviceHandoffSummary } from '../../../server/core/device-handoff';
import { loginAccountId, type OnlineSessionStore, type SavedOnlineSession } from './online-session-store.adapter';
import { TEAM_MONITORING_ROUTES, type KbAgentAvailability, type KbAgentBindStart, type KbAgentBindStatus, type LoginAccountQuery, type SavedAccountLogin, type OnlineLogout, type TeamMonitoringContactSummary, type TeamMonitoringMailDetail, type TeamMonitoringMemberDetail, type TeamMonitoringOverview, type TeamMonitoringQuery } from '../../shared/online-crm';
import { SALES_PERFORMANCE_ROUTES, type CustomerGradeOverrideClear, type CustomerGradeOverrideReceipt, type CustomerGradeOverrideSet, type CustomerGradePage, type CustomerGradeQuery, type SalesPerformanceOverview, type SalesPerformanceQuery } from '../../shared/online-crm';
import { isCenterUnavailable, OFFLINE_ACCESS_LIMITS } from '../../../server/core/offline-access';
import { isTeamRoute } from '../../../server/core/teams';
import { SAMPLE_MAIL_ROUTES, type SampleMailUpload } from '../../../server/core/sample-mail';
import type { OfflineAccessGrant } from '../../../server/core/offline-access';
import { verifyOfflineAccess } from './offline-access-verifier.adapter';
import { LEAD_INGRESS_ROUTES, TEAM_ROUTES, TEAM_LIMITS, type AccountProfile, type Result, type Identity, type OnlineLogin, type OnlinePasswordChange, type OnlineSessionSnapshot, type ImportPreview, type OnlineFeed, type OnlineFeedRequest, type OnlineRegistration, type RegisteredAccount, type TeamContext, type TeamConversationArchiveInput, type TeamDirectoryPage, type TeamDirectoryQuery, type TeamDirectConversationPage, type TeamDirectConversationQuery, type TeamDirectMessage, type TeamDirectMessagePage, type TeamDirectMessageQuery, type TeamDirectMessageSend, type TeamArchiveMeta, type TeamEvent, type TeamFileMeta, type TeamFileOpenResult, type TeamFileUpload, type TeamMessageReadCommand, type TeamMessageReadReceipt, type TeamMessageUnreadCommand, type TeamDissolveInput, type TeamLeaderInput, type TeamMemberAdjustmentInput, type TeamMemberGroupDeleteInput, type TeamMemberGroupInput, type TeamMoveInput, type TeamPresenceQuery, type TeamPresenceView, type LeadIngressDecisionDTO, type LeadIngressDecisionQuery, type LeadIngressResolutionCommand, type LeadIngressResolutionReceipt, type OnlineHandoffBegin, type OnlineHandoffBeginResult, type OnlineHandoffComplete, type OnlineHandoffState, type OnlineHandoffTakeover, type OnlineHandoffToken, type DeviceHandoffSummary } from '../../shared/online-crm';
import { ONLINE_LIMITS } from '../../shared/online-crm';
import type { OnlineCrmPort } from '../services/online-crm.service';
import { Log } from '../logger';
import { TASK_ROUTES, type FollowupTask, type TaskQuery, type TaskPage, type TaskCreate, type TaskReschedule, type TaskComplete, type TaskCancel } from '../../../server/core/tasks';
import { TEAM_ATTENTION_ROUTES, type TeamAttentionCreate, type TeamAttentionItem, type TeamAttentionPage, type TeamAttentionQuery, type TeamAttentionTransition, type TeamAttentionTransitionAction } from '../../../server/core/team-attention';
import type { OfflineCrmService } from '../services/offline-crm.service';
import type { OfflineCrmContext } from '../core/offline-crm';
import type { CrmSyncResolve, CrmSyncStatus } from '../../shared/online-crm';
import { CONTACT_COMMAND_PREFIX } from '../core/contact-commands';
import { validateCenterBase } from '../core/center-endpoint';
import { CENTER_CONTACT_GROUP_ROUTE, centerContactPath, type CenterContactGroupPage, type CenterContactGroupQuery, type CenterContactPage, type CenterContactQuery } from '../../../server/core/center-contacts';
import { CONTACT_ASSIGNMENT_ROUTES, type CenterContactDetail, type CenterContactRef } from '../../../server/core/contact-assignments';
import type { ContactMailAnalysisCorrection, ContactMailAnalysisQuery, ContactMailAnalysisRecord, ContactMailAnalysisSubmission, ContactMailAnalysisView } from '../../../server/core/mail-analysis';
import { CONTACT_MAIL_ANALYSIS_ROUTES } from '../../../server/core/mail-analysis';

const FALLBACK_ACCESS_MS = 3600000;
const RENEW_BEFORE_MS = 30000;
const MILLISECONDS_PER_SECOND = 1000;
const CLOCK_FLOOR_PERSIST_MS = 30000;
const ACCOUNT_ID_MAX_LENGTH = 2048;
/** One identity authority for both the global shell and existing CRM commands. */
export class OnlineCrmAdapter implements OnlineCrmPort {
  private contactWriter: Pick<ReturnType<typeof import('../services/contact-command.service').createContactCommandService>, 'update' | 'followup'> | undefined;
  private contactSync?: {
    status(): Pick<CrmSyncStatus, 'pending' | 'failed' | 'conflicts' | 'issues'> & { syncing?: boolean };
    sync(): Promise<Result<void>>;
    resolve(input: CrmSyncResolve): Promise<Result<void>>;
  };
  setContactSync(sync: typeof this.contactSync): void { this.contactSync = sync; }
  refreshContactMirror(): Promise<Result<void>> { return this.contactSync?.sync() ?? Promise.resolve(failure('UNAVAILABLE', '联系人同步尚未就绪')); }
  setContactWriter(writer: typeof this.contactWriter): void { this.contactWriter = writer; }
  private handoffInspector?: () => DeviceHandoffSummary;
  private handoffPause?: () => void;
  private handoffResume?: () => void;
  private handoffPausedFor = '';
  private handoffScan: Promise<void> | null = null;
  setHandoffRuntime(runtime: { inspect: () => DeviceHandoffSummary; pause: () => void; resume: () => void }): void {
    this.handoffInspector = runtime.inspect;
    this.handoffPause = runtime.pause;
    this.handoffResume = runtime.resume;
  }
  contactUpdate(input: import('../../../server/core/contact-assignments').CenterContactUpdate) { return this.contactWriter?.update(input) ?? Promise.resolve(failure('UNAVAILABLE', '联系人保存尚未就绪')); }
  contactFollowup(input: import('../../../server/core/contact-assignments').CenterContactFollowup) { return this.contactWriter?.followup(input) ?? Promise.resolve(failure('UNAVAILABLE', '跟进保存尚未就绪')); }
  leadIngressDecision(input:LeadIngressDecisionQuery){return this.requestLive<LeadIngressDecisionDTO>('GET',`${LEAD_INGRESS_ROUTES.decision}?source=${encodeURIComponent(input.source)}&idempotencyKey=${encodeURIComponent(input.idempotencyKey)}`);}
  resolveLeadIngress(input:LeadIngressResolutionCommand){return this.requestLive<LeadIngressResolutionReceipt>('POST',LEAD_INGRESS_ROUTES.resolve,input);}
  private detailReader: ((reference: import('../../../server/core/contact-assignments').CenterContactRef) => Promise<Result<import('../../../server/core/contact-assignments').CenterContactDetail>>) | undefined;
  setDetailReader(reader: typeof this.detailReader): void { this.detailReader = reader; }
  async contactDetail(reference: CenterContactRef): Promise<Result<CenterContactDetail>> {
    const local: Result<CenterContactDetail> = this.detailReader
      ? await this.detailReader(reference)
      : failure('UNAVAILABLE', '联系人详情读取尚未就绪');
    if (local.ok || !this.identity || !this.isOnline() || !['DATABASE_ERROR', 'UNAVAILABLE'].includes(local.error.code)) return local;
    Log.error('online.contacts', `本地联系人详情不可用，回退中心实时查询: ${local.error.message}`);
    return this.requestLive<CenterContactDetail>('GET',
      `${CONTACT_ASSIGNMENT_ROUTES.contact}/${encodeURIComponent(String(reference.contactId))}?customerId=${encodeURIComponent(reference.customerId)}`);
  }
  private contactReader: ((query: import('../../../server/core/center-contacts').CenterContactQuery) => Promise<Result<import('../../../server/core/center-contacts').CenterContactPage>>) | undefined;
  setContactReader(reader: typeof this.contactReader): void { this.contactReader = reader; }
  private contactGroupReader: ((query: CenterContactGroupQuery) => Promise<Result<CenterContactGroupPage>>) | undefined;
  setContactGroupReader(reader: typeof this.contactGroupReader): void { this.contactGroupReader = reader; }
  async contacts(query: CenterContactQuery): Promise<Result<CenterContactPage>> {
    const local: Result<CenterContactPage> = this.contactReader
      ? await this.contactReader(query)
      : failure('UNAVAILABLE', '联系人本地读取尚未就绪');
    if (local.ok || !this.identity || !this.isOnline() || !['DATABASE_ERROR', 'UNAVAILABLE'].includes(local.error.code)) return local;
    Log.error('online.contacts', `本地联系人列表不可用，回退中心实时查询: ${local.error.message}`);
    return this.requestLive<CenterContactPage>('GET', centerContactPath(query));
  }
  async contactGroups(query: CenterContactGroupQuery): Promise<Result<CenterContactGroupPage>> {
    if (!this.currentIdentity()) return failure('UNAUTHORIZED', '请登录中心账号');
    const local: Result<CenterContactGroupPage> = this.contactGroupReader
      ? await this.contactGroupReader(query)
      : failure('UNAVAILABLE', '联系人分组本地读取尚未就绪');
    if (local.ok || !this.identity || !this.isOnline() || !['DATABASE_ERROR', 'UNAVAILABLE'].includes(local.error.code)) return local;
    Log.error('online.contacts', `本地联系人分组不可用，回退中心实时查询: ${local.error.message}`);
    return this.requestLive<CenterContactGroupPage>('GET', `${CENTER_CONTACT_GROUP_ROUTE}?${new URLSearchParams({ dimension: query.dimension, scope: query.scope, search: query.search, limit: String(query.limit), offset: String(query.offset) })}`);
  }
  contactReadContext():OfflineCrmContext|null { return this.crmContext(); }
  /** Legacy SQLite migration is limited to ordinary sales identities. */
  legacyPersonalImportAllowed(): boolean { return !!this.identity && !this.identity.identityAdmin && this.identity.crmRoles.includes('sales'); }
  /** Only an ordinary sales workspace may physically remove its own legacy SQLite records. */
  localPersonalDeleteAllowed(): boolean { return this.legacyPersonalImportAllowed() && !this.identity?.crmRoles.some(role=>role==='admin'||role==='operations'); }
  private readonly responseObservers=new Set<(context:{baseUrl:string;userId:string},method:string,path:string,data:unknown)=>void>();
  onResponse(observer:(context:{baseUrl:string;userId:string},method:string,path:string,data:unknown)=>void):()=>void {this.responseObservers.add(observer);return()=>{this.responseObservers.delete(observer);};}
  /** A complete mirror scan must never substitute an old cached page for a center response. */
  requestLive<T>(method:string,path:string,body?:unknown):Promise<Result<T>> {return this.onlineRequest<T>(method,path,body);}
  leadSourceSearch(input: TradesparqQuery): Promise<Result<TradesparqAnswer>> {
    if (!this.currentIdentity()) return Promise.resolve(failure('UNAUTHORIZED', '请登录中心账号'));
    if (!this.isOnline()) return Promise.resolve(failure('UNAVAILABLE', '查询器需要连接中心'));
    return this.requestLive<TradesparqAnswer>('POST', LEAD_SOURCE_ROUTES.tradesparq, input);
  }
  candidateList(query:{status?:string;search?:string;limit?:number;offset?:number}) {
    return this.requestLive<import('../../shared/online-crm').LeadCandidatePage>('GET', `/api/crm/lead-candidates?${new URLSearchParams({ status: query.status ?? '', search: query.search ?? '', limit: String(query.limit ?? 50), offset: String(query.offset ?? 0) })}`);
  }
  candidateAdd(input: import('../../shared/online-crm').LeadCandidateInput) {
    return this.requestLive<import('../../shared/online-crm').LeadCandidate>('POST', '/api/crm/lead-candidates', input);
  }
  candidateStatus(id:string,status:string) {
    return this.requestLive<import('../../shared/online-crm').LeadCandidate>('POST', `/api/crm/lead-candidates/${encodeURIComponent(id)}/status`, { status });
  }
  leadPoolList(query:import('../../shared/online-crm').LeadSourcePoolFilter) {
    const params = new URLSearchParams({
      search: query.search ?? '', country: query.country ?? '', segment: query.segment ?? '',
      source: query.source ?? '', lane: query.lane ?? '', review: query.review ?? '',
      hasEmail: query.hasEmail ? '1' : '', status: query.status ?? 'all',
      limit: String(query.limit ?? 50), offset: String(query.offset ?? 0),
    });
    return this.requestLive<import('../../shared/online-crm').LeadSourcePoolPage>('GET', `/api/crm/lead-source-pool?${params}`);
  }
  private baseUrl:string;
  private token='';
  private generation=0;
  private credentialRevision=0;
  private readonly deviceId:string;
  private cursor='0';
  private feedRevision=0;
  private identity:Identity|null=null;
  private refreshToken='';
  private remembered=false;
  private autoLogin=false;
  private switchingAccount=false;
  private expiresAt=0;
  private renewal:Promise<Result<void>>|null=null;
  private restoration:Promise<Result<OnlineSessionSnapshot>>|null=null;
  private disk:Promise<void>=Promise.resolve();
  private connection:'online'|'offline'='online';
  private offlineAccess?:OfflineAccessGrant;
  private trustedPublicKey='';
  private lastSeenAt=0;
  private localExpiresAt=0;
  private localExpired=false;
  private persistedClockFloor=0;
  private lastIdentityState='';
  constructor(private readonly fetcher:typeof fetch=fetch, private readonly store?:OnlineSessionStore, private readonly changed:()=>void=()=>{}, private readonly localCrm?:OfflineCrmService, initialBaseUrl:string=ONLINE_LIMITS.defaultUrl, private readonly desktopDevice?:DesktopDeviceContext) {
    this.baseUrl=validateCenterBase(initialBaseUrl) ?? ONLINE_LIMITS.defaultUrl;
    this.deviceId=desktopDevice?.deviceId??randomUUID();
  }
  private crmContext():OfflineCrmContext|null {
    const current=this.currentIdentity();if(!current||!this.identity)return null;
    const generation=this.generation;
    const permissionKey=JSON.stringify([this.identity.crmRoles.slice().sort(),this.identity.crmCapabilities?.slice().sort(),this.identity.identityAdmin]);
    return {...current,permissionKey,active:()=>generation===this.generation&&this.currentIdentity()?.userId===current.userId&&permissionKey===JSON.stringify([this.identity!.crmRoles.slice().sort(),this.identity!.crmCapabilities?.slice().sort(),this.identity!.identityAdmin]),online:()=>this.connection==='online'};
  }
  async syncStatus(): Promise<Result<CrmSyncStatus>> {
    const ctx=this.crmContext();if(!ctx||!this.localCrm)return failure('UNAUTHORIZED','请登录客户中心');
    const existing=await this.localCrm.status(ctx);if(!existing.ok||!ctx.active())return existing.ok?failure('UNAUTHORIZED','账号已切换'):existing;
    const contacts=this.contactSync?.status();if(!contacts)return existing;
    return success({...existing.data,syncing:existing.data.syncing||!!contacts.syncing,pending:existing.data.pending+contacts.pending,failed:existing.data.failed+contacts.failed,conflicts:existing.data.conflicts+contacts.conflicts,issues:[...existing.data.issues,...contacts.issues]});
  }
  async syncNow(){
    const ctx=this.crmContext();if(!ctx||!this.localCrm)return failure('UNAUTHORIZED','请登录客户中心');
    await this.localCrm.sync(ctx,(m,p,b)=>this.onlineRequest(m,p,b),true);
    if(!ctx.active())return failure('UNAUTHORIZED','账号已切换');
    const contactResult=await this.contactSync?.sync();if(contactResult&&!contactResult.ok)return contactResult;
    return this.syncStatus();
  }
  async syncResolve(input:CrmSyncResolve){
    const ctx=this.crmContext();if(!ctx||!this.localCrm)return failure('UNAUTHORIZED','请登录客户中心');
    if(!input||typeof input.id!=='string'||!['retry','use-central'].includes(input.action))return failure('INVALID_INPUT','同步处理参数无效');
    if(input.id.startsWith(CONTACT_COMMAND_PREFIX)){
      if(!this.contactSync)return failure('UNAVAILABLE','联系人同步尚未就绪');
      const result=await this.contactSync.resolve(input);if(!result.ok)return result;
      if(!ctx.active())return failure('UNAUTHORIZED','账号已切换');
      return this.contactSync.sync();
    }
    return this.localCrm.resolve(ctx,input,(m,p,b)=>this.onlineRequest(m,p,b));
  }
  currentIdentity():{userId:string;baseUrl:string}|null {
    if(this.switchingAccount){this.reportIdentityState('switching-account');return null;}
    if(this.connection==='offline') {
      const now=Date.now();
      const wasExpired=this.localExpired;
      if(now+OFFLINE_ACCESS_LIMITS.clock_skew_seconds*MILLISECONDS_PER_SECOND<this.lastSeenAt || Math.max(now,this.lastSeenAt)>=this.localExpiresAt)this.localExpired=true;
      this.lastSeenAt=Math.max(now,this.lastSeenAt);
      if(this.lastSeenAt-this.persistedClockFloor>=CLOCK_FLOOR_PERSIST_MS || this.localExpired&&!wasExpired){
        if(this.remembered&&this.store&&this.offlineAccess&&this.identity&&!this.renewal){
          this.persistedClockFloor=this.lastSeenAt;
          const generation=this.generation,revision=this.credentialRevision,saved=this.savedSession(this.identity.userId);
          // A queued clockfloor must not restore a credential consumed by concurrent renewal.
          void this.diskAction(async()=>{if(generation===this.generation&&revision===this.credentialRevision)await this.store!.save(saved);}).catch(()=>{Log.error('online.storage','离线时钟保护无法保存，本次拒绝离线访问');if(generation===this.generation&&revision===this.credentialRevision)this.localExpired=true;});
        }
      }
      if(this.localExpired){this.reportIdentityState('offline-expired');return null;}
    }
    const current=this.identity&&!this.identity.mustChangePassword?{userId:this.identity.userId,baseUrl:this.baseUrl}:null;
    this.reportIdentityState(current?`ready:${this.connection}:${current.userId}`:!this.identity?'anonymous':this.identity.mustChangePassword?'password-change-required':'unavailable');
    return current;
  }
  private reportIdentityState(state:string):void { if(state!==this.lastIdentityState){this.lastIdentityState=state;Log.info?.('online.identity',`身份状态 ${state}`);} }
  isOnline():boolean { return this.connection==='online' && !!this.currentIdentity(); }
  currentAccountEmail():string|null { return this.identity?.email ?? null; }
  aiSession(): { baseUrl: string; accessToken: string } | null {
    return this.connection === 'online' && this.identity && this.token
      ? { baseUrl: this.baseUrl, accessToken: this.token }
      : null;
  }
  async renewAiSession(): Promise<{ baseUrl: string; accessToken: string } | null> {
    if (!this.currentIdentity()) return null;
    if (!this.refreshToken) return this.aiSession();
    const fresh = await this.renew();
    return fresh.ok ? this.aiSession() : null;
  }
  qynOsStatus() {
    return this.requestLive<KbAgentAvailability>('GET', '/api/ai/kb/agents');
  }
  qynOsBindStart() {
    return this.requestLive<KbAgentBindStart>('POST', '/api/ai/kb/bind/start', {});
  }
  qynOsBindStatus(state: string) {
    return this.requestLive<KbAgentBindStatus>('GET', `/api/ai/kb/bind/status?state=${encodeURIComponent(state)}`);
  }
  private snapshot():OnlineSessionSnapshot { return {identity:this.connection==='offline'&&!this.currentIdentity()?null:this.identity,remembered:this.remembered,baseUrl:this.baseUrl,connection:this.connection,...(this.connection==='offline'&&this.localExpiresAt?{offlineExpiresAt:new Date(this.localExpiresAt).toISOString()}: {})}; }
  private savedSession(userId:string,refreshToken=this.refreshToken,email=this.identity?.email):SavedOnlineSession { return {baseUrl:this.baseUrl,userId,refreshToken,email,autoLogin:this.autoLogin,...(this.offlineAccess?{offlineAccess:this.offlineAccess,trustedPublicKey:this.trustedPublicKey,lastSeenAt:this.lastSeenAt}:{})}; }
  private async offline():Promise<boolean> {
    if(!this.identity || this.identity.mustChangePassword)return false;
    this.connection='offline';
    if(!this.currentIdentity()){this.changed();return false;}
    const generation=this.generation,userId=this.identity.userId;this.persistedClockFloor=this.lastSeenAt;
    if(this.remembered && this.store && this.offlineAccess)try{await this.diskAction(async()=>{if(generation===this.generation)await this.store!.save(this.savedSession(userId));});}catch{Log.error('online.storage','离线时钟保护无法保存，本次拒绝离线访问');if(generation===this.generation)this.localExpired=true;return false;}
    if(generation!==this.generation)return false;
    this.changed();return true;
  }
  private async diskAction(action:()=>Promise<void>):Promise<void> {
    const next=this.disk.then(action); this.disk=next.catch(()=>{Log.error('online.storage','登录信息存储失败');}); await next;
  }
  private invalidate(notify=true) {
    this.generation++; this.token=''; this.refreshToken='';this.identity=null;this.remembered=false;this.autoLogin=false;this.expiresAt=0;
    this.renewal=null;this.cursor='0';this.feedRevision++;
    this.connection='online';this.offlineAccess=undefined;this.trustedPublicKey='';this.lastSeenAt=0;this.persistedClockFloor=0;this.localExpiresAt=0;this.localExpired=false;
    if(notify)this.changed();
  }
  teamMove(teamId:string,input:TeamMoveInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/move`,input); }
  sampleMailUpload<T>(input:SampleMailUpload):Promise<Result<T>> { return this.request<T>('POST',SAMPLE_MAIL_ROUTES.upload,input); }
  teamDissolve(teamId:string,input:TeamDissolveInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/dissolve`,input); }
  teamAssignLeader(teamId:string,input:TeamLeaderInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/leader`,input); }
  teamAdjustMember(teamId:string,input:TeamMemberAdjustmentInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/members`,input); }
  teamSaveMemberGroup(teamId:string,input:TeamMemberGroupInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/groups`,input); }
  teamDeleteMemberGroup(teamId:string,groupId:string,input:TeamMemberGroupDeleteInput):Promise<Result<TeamContext>> { return this.request<TeamContext>('POST',`${TEAM_ROUTES.teams}/${encodeURIComponent(teamId)}/groups/${encodeURIComponent(groupId)}/delete`,input); }
  teamMessages(query:TeamDirectMessageQuery):Promise<Result<TeamDirectMessagePage>> { const params=new URLSearchParams({memberUserId:query.memberUserId,limit:String(query.limit)}); if(query.teamId)params.set('teamId',query.teamId); if(query.beforeMessageId)params.set('beforeMessageId',query.beforeMessageId); return this.request<TeamDirectMessagePage>('GET',`${TEAM_ROUTES.messages}?${params}`); }
  teamMessageRead(input:TeamMessageReadCommand):Promise<Result<TeamMessageReadReceipt>> { return this.request<TeamMessageReadReceipt>('POST',TEAM_ROUTES.messagesRead,input); }
  teamMessageUnread(input:TeamMessageUnreadCommand):Promise<Result<TeamMessageReadReceipt>> { return this.request<TeamMessageReadReceipt>('POST',TEAM_ROUTES.messagesUnread,input); }
  teamFileUpload(input:TeamFileUpload):Promise<Result<TeamFileMeta>> { return this.requestLive<TeamFileMeta>('POST',TEAM_ROUTES.files,input); }
  teamArchive(input:TeamConversationArchiveInput):Promise<Result<TeamArchiveMeta>> { return this.requestLive<TeamArchiveMeta>('POST',TEAM_ROUTES.archive,input); }
  async teamFileOpen(fileId:string):Promise<Result<TeamFileOpenResult>> {
    if(!this.token) return failure('UNAUTHORIZED','请登录中心账号');
    try {
      const response=await this.fetcher(`${this.baseUrl}${TEAM_ROUTES.files}/${encodeURIComponent(fileId)}`,{method:'GET',redirect:'error',headers:{Authorization:`Bearer ${this.token}`},signal:AbortSignal.timeout(ONLINE_LIMITS.timeoutMs)});
      if(!response.ok) { const text=await this.boundedText(response); try { return JSON.parse(text) as Result<TeamFileOpenResult>; } catch { return failure('UNAVAILABLE','文件下载失败'); } }
      const size=Number(response.headers.get('content-length')??0);
      if(size>TEAM_LIMITS.fileBytes) return failure('INVALID_INPUT','文件过大');
      const data=new Uint8Array(await response.arrayBuffer());
      if(data.byteLength>TEAM_LIMITS.fileBytes) return failure('INVALID_INPUT','文件过大');
      const filename=decodeURIComponent((response.headers.get('content-disposition')??'').replace(/^.*filename\*=UTF-8''/,'' )||'team-file');
      return success({ filename, mimeType:response.headers.get('content-type')??'application/octet-stream', bytes:data.byteLength, dataBase64:Buffer.from(data).toString('base64') });
    } catch(error) {
      Log.error('team.file','打开团队文件失败',error instanceof Error?error.stack:undefined);
      return failure('UNAVAILABLE','文件下载失败');
    }
  }
  async startTeamEvents(onEvent: (event: TeamEvent) => void, onClose?: () => void): Promise<Result<() => void>> {
    if (!this.token) return failure('UNAUTHORIZED','请登录中心账号');
    const controller = new AbortController();
    try {
      const response = await this.fetcher(`${this.baseUrl}${TEAM_ROUTES.events}`, { method:'GET', redirect:'error', headers:{ Authorization:`Bearer ${this.token}` }, signal:controller.signal });
      if (!response.ok || !response.body) return failure('UNAVAILABLE','团队事件流不可用');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      void (async () => {
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            buffer += decoder.decode(part.value, { stream:true });
            let split = buffer.indexOf('\n\n');
            while (split >= 0) {
              const block = buffer.slice(0, split);
              buffer = buffer.slice(split + 2);
              for (const line of block.split('\n')) if (line.startsWith('data: ')) { try { onEvent(JSON.parse(line.slice(6)) as TeamEvent); } catch { /* ignore malformed event */ } }
              split = buffer.indexOf('\n\n');
            }
          }
        } catch { /* stream closed; renderer falls back to polling */ }
        finally { onClose?.(); }
      })();
      return success(() => controller.abort());
    } catch {
      return failure('UNAVAILABLE','团队事件流不可用');
    }
  }
  teamPresence(query:TeamPresenceQuery):Promise<Result<TeamPresenceView>> { return this.request<TeamPresenceView>('POST',TEAM_ROUTES.presence,query); }
  teamSendMessage(input:TeamDirectMessageSend):Promise<Result<TeamDirectMessage>> { return this.request<TeamDirectMessage>('POST',TEAM_ROUTES.messages,input,true); }
  teamConversations(query:TeamDirectConversationQuery):Promise<Result<TeamDirectConversationPage>> { const params=new URLSearchParams({limit:String(query.limit)});if(query.teamId)params.set('teamId',query.teamId);return this.request<TeamDirectConversationPage>('GET',`${TEAM_ROUTES.conversations}?${params}`); }
  teamDirectory(query:TeamDirectoryQuery):Promise<Result<TeamDirectoryPage>> { return this.request<TeamDirectoryPage>('GET',`${TEAM_ROUTES.directory}?${new URLSearchParams({limit:String(query.limit)})}`); }
  teamMonitoring(query:TeamMonitoringQuery):Promise<Result<TeamMonitoringOverview>> {
    const params=new URLSearchParams({limit:String(query.limit),offset:String(query.offset),unitLimit:String(query.unitLimit),unitOffset:String(query.unitOffset)});
    if(query.teamId)params.set('teamId',query.teamId);if(query.memberUserId)params.set('memberUserId',query.memberUserId);
    return this.requestLive<TeamMonitoringOverview>('GET',`${TEAM_MONITORING_ROUTES.overview}?${params}`);
  }
  teamMonitoringMember(userId:string,limit:number,offset:number):Promise<Result<TeamMonitoringMemberDetail>> {
    return this.requestLive<TeamMonitoringMemberDetail>('GET',`${TEAM_MONITORING_ROUTES.members}/${encodeURIComponent(userId)}?${new URLSearchParams({limit:String(limit),offset:String(offset)})}`);
  }
  teamMonitoringContact(contactId:number,customerId:string,limit:number,offset:number):Promise<Result<TeamMonitoringContactSummary>> {
    return this.requestLive<TeamMonitoringContactSummary>('GET',`${TEAM_MONITORING_ROUTES.contacts}/${contactId}?${new URLSearchParams({customerId,limit:String(limit),offset:String(offset)})}`);
  }
  teamMonitoringMail(eventId:string,contactId:number,customerId:string):Promise<Result<TeamMonitoringMailDetail>> {
    return this.requestLive<TeamMonitoringMailDetail>('GET',`${TEAM_MONITORING_ROUTES.mail}/${encodeURIComponent(eventId)}?${new URLSearchParams({contactId:String(contactId),customerId})}`);
  }
  salesPerformance(query:SalesPerformanceQuery):Promise<Result<SalesPerformanceOverview>> {
    const params=new URLSearchParams({from:query.from,to:query.to,groupBy:query.groupBy,limit:String(query.limit),offset:String(query.offset)});
    for(const key of ['teamId','memberUserId','source','batchId','country'] as const)if(query[key])params.set(key,query[key]!);
    return this.requestLive<SalesPerformanceOverview>('GET',`${SALES_PERFORMANCE_ROUTES.performance}?${params}`);
  }
  salesPerformanceGrades(query:CustomerGradeQuery):Promise<Result<CustomerGradePage>> {
    const params=new URLSearchParams({from:query.from,to:query.to,limit:String(query.limit),offset:String(query.offset)});
    for(const key of ['customerId','teamId','memberUserId'] as const)if(query[key])params.set(key,query[key]!);
    return this.requestLive<CustomerGradePage>('GET',`${SALES_PERFORMANCE_ROUTES.customerGrades}?${params}`);
  }
  setSalesPerformanceGrade(input:CustomerGradeOverrideSet):Promise<Result<CustomerGradeOverrideReceipt>> {
    return this.requestLive<CustomerGradeOverrideReceipt>('POST',`${SALES_PERFORMANCE_ROUTES.customerGrades}/${encodeURIComponent(input.customerId)}/override`,{
      expectedVersion:input.expectedVersion,grade:input.grade,reason:input.reason,idempotencyKey:input.idempotencyKey,
    });
  }
  clearSalesPerformanceGrade(input:CustomerGradeOverrideClear):Promise<Result<CustomerGradeOverrideReceipt>> {
    return this.requestLive<CustomerGradeOverrideReceipt>('DELETE',`${SALES_PERFORMANCE_ROUTES.customerGrades}/${encodeURIComponent(input.customerId)}/override`,{
      expectedVersion:input.expectedVersion,reason:input.reason,idempotencyKey:input.idempotencyKey,
    });
  }
  private async forget():Promise<void> {
    this.invalidate(false);
    if(this.store)try { await this.diskAction(()=>this.store!.clear()); } catch { Log.error('online.storage','清理登录信息失败，后续恢复将由服务器再次校验'); }
    this.changed();
  }
  private async preparePendingHandoff(): Promise<void> {
    if (!this.refreshToken || !this.handoffInspector || this.handoffScan || this.connection !== 'online') return;
    const pending = this.handoffScan = (async () => {
      try {
        const request = await this.raw<{ handoffId: string; newDeviceName: string; expiresAt: string } | null>('POST', DESKTOP_HANDOFF_ROUTES.pending, { refreshToken: this.refreshToken });
        if (!request.ok) return;
        if (!request.data) {
          if (this.handoffPausedFor) {
            this.handoffPausedFor = '';
            this.handoffResume?.();
            Log.warn('online.handoff', '换机请求已结束，旧电脑恢复后台工作');
          }
          return;
        }
        if (this.handoffPausedFor !== request.data.handoffId) {
          this.handoffPausedFor = request.data.handoffId;
          this.handoffPause?.();
          Log.warn('online.handoff', `检测到换机请求，旧电脑已暂停自动发送并开始盘点 ${request.data.handoffId.slice(0, 8)}`);
        }
        const synced = await this.syncNow();
        if (!synced.ok) Log.warn('online.handoff', `旧电脑补传未全部完成 ${synced.error.code}: ${synced.error.message}`);
        const ctx = this.crmContext();
        if (!ctx) return;
        const contact = this.contactSync?.status();
        const offline = this.localCrm ? await this.localCrm.status(ctx) : undefined;
        let local = emptyDeviceHandoffSummary();
        try { local = this.handoffInspector!(); } catch (error) {
          Log.warn('online.handoff', `旧电脑本地数据盘点失败 ${error instanceof Error ? error.name : 'unknown'}`);
          local.blockers.push('原电脑本地数据暂时无法读取，请确认数据已经同步后再继续');
        }
        const counts = {
          ...local.counts,
          contactPending: contact?.pending ?? 0,
          contactFailed: (contact?.failed ?? 0) + (contact?.conflicts ?? 0),
          offlinePending: offline?.ok ? offline.data.pending : 0,
          offlineFailed: offline?.ok ? offline.data.failed + offline.data.conflicts : 0,
        };
        const blockers: string[] = [...local.blockers];
        if (offline && !offline.ok) blockers.push('原电脑的离线客户队列状态无法读取');
        if (counts.contactPending) blockers.push(`有 ${counts.contactPending} 条客户修改尚未上传`);
        if (counts.contactFailed) blockers.push(`有 ${counts.contactFailed} 条客户同步失败或冲突`);
        if (counts.offlinePending) blockers.push(`有 ${counts.offlinePending} 条客户操作尚未上传`);
        if (counts.offlineFailed) blockers.push(`有 ${counts.offlineFailed} 条客户操作需要核对`);
        if (counts.templates) blockers.push(`素材库有 ${counts.templates} 个模板尚未支持跨设备恢复`);
        if (counts.inboxLabels) blockers.push(`收件箱有 ${counts.inboxLabels} 个自定义标签尚未支持跨设备恢复`);
        if (counts.queuedSends) blockers.push(`发送队列还有 ${counts.queuedSends} 项内容`);
        if (counts.activeCampaigns) blockers.push(`有 ${counts.activeCampaigns} 个自动开发任务仍在运行`);
        if (counts.pendingMailChanges) blockers.push(`有 ${counts.pendingMailChanges} 条邮件分类修改待同步`);
        const summary: DeviceHandoffSummary = { checkedAt: new Date().toISOString(), counts, blockers };
        const prepared = await this.raw<OnlineHandoffState>('POST', DESKTOP_HANDOFF_ROUTES.prepare, { refreshToken: this.refreshToken, summary });
        if (!prepared.ok) Log.warn('online.handoff', `换机准备状态上报失败 ${prepared.error.code}: ${prepared.error.message}`);
      } catch (error) {
        Log.warn('online.handoff', `换机准备扫描失败 ${error instanceof Error ? error.name : 'unknown'}`);
      } finally {
        this.handoffScan = null;
      }
    })();
    await this.handoffScan;
  }
  private async raw<T>(method:string,path:string,body?:unknown,bearer?:string):Promise<Result<T>> {
    try {
      const response=await this.fetcher(`${this.baseUrl}${path}`,{method,redirect:'error',headers:{...(bearer?{Authorization:`Bearer ${bearer}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(ONLINE_LIMITS.timeoutMs)});
      const result=JSON.parse(await this.boundedText(response)) as Result<T>;
      if(typeof result?.ok!=='boolean' || (!result.ok && (typeof result.error?.code!=='string'||typeof result.error.message!=='string')))return failure('UNAVAILABLE','中心返回格式错误');
      return result;
    } catch(error) {
      const detail=error instanceof Error?`${error.name}: ${error.message}`:'unknown';
      Log.error('online.request',`中心请求失败 ${method} ${path} origin=${this.baseUrl} (${detail})`);
      return failure('UNAVAILABLE','中心不可达，请检查连接');
    }
  }
  private async accept(data:DesktopLoginResponse,generation:number):Promise<Result<void>> {
    if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换，旧响应已丢弃');
    if(typeof data?.token!=='string'||!data.identity?.userId || !data.identity.email || !Array.isArray(data.identity.crmRoles))return failure('UNAVAILABLE','登录响应格式错误');
    const refresh=typeof data.refreshToken==='string'?data.refreshToken:'';
    if(this.store&&!refresh)return failure('UNAVAILABLE','中心缺少续期契约，请更新中心服务');
    if(this.remembered && (!refresh || !this.store))return failure('UNAVAILABLE','无法安全保存登录状态');
    this.credentialRevision++;
    const now=Date.now();
    const offline=!data.identity.mustChangePassword&&data.offlineAccess?verifyOfflineAccess(data.offlineAccess,{trustedPublicKey:data.offlineAccess.publicKey,baseUrl:this.baseUrl,userId:data.identity.userId,lastSeenAt:now,now}):null;
    this.offlineAccess=offline?data.offlineAccess:undefined;this.trustedPublicKey=offline?data.offlineAccess!.publicKey:'';this.lastSeenAt=now;this.persistedClockFloor=now;
    this.localExpiresAt=offline?Date.parse(offline.expiresAt):now+OFFLINE_ACCESS_LIMITS.validity_seconds*MILLISECONDS_PER_SECOND;this.localExpired=false;
    if(this.remembered) {
      await this.diskAction(async()=>{if(generation===this.generation)await this.store!.save(this.savedSession(data.identity.userId,refresh,data.identity.email));});
      if(generation!==this.generation)return failure('UNAUTHORIZED','登录已取消');
    } else if(this.store?.record) {
      await this.diskAction(async()=>{if(generation===this.generation)await this.store!.record!({baseUrl:this.baseUrl,userId:data.identity.userId,email:data.identity.email});});
      if(generation!==this.generation)return failure('UNAUTHORIZED','登录已取消');
    }
    this.token=data.token;this.refreshToken=refresh;this.identity=data.identity;this.connection='online';
    this.expiresAt=Date.parse(data.expiresAt)||Date.now()+FALLBACK_ACCESS_MS;if(!this.switchingAccount)this.changed();return success(undefined);
  }
  private async renew(expectedUserId?:string):Promise<Result<void>> {
    if(this.renewal)return this.renewal;
    if(this.switchingAccount)return failure('UNAUTHORIZED','正在切换账号');
    if(!this.refreshToken)return failure('UNAUTHORIZED','请重新登录中心账号');
    const generation=this.generation;const refresh=this.refreshToken;
    const pending=(async()=>{
      const result=await this.raw<DesktopLoginResponse>('POST',DESKTOP_AUTH_ROUTES.refresh,{refreshToken:refresh});
      if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换');
      if(!result.ok){Log.warn?.('online.renew',`登录续期失败 ${result.error.code}: ${result.error.message}`);if(['UNAUTHORIZED','DEVICE_REPLACED'].includes(result.error.code))await this.forget();else if(isCenterUnavailable(result.error.code))await this.offline();return result;}
      if((this.identity||expectedUserId) && result.data.identity?.userId!==(this.identity?.userId??expectedUserId)){await this.forget();return failure('UNAUTHORIZED','恢复身份不一致');}
      try{return await this.accept(result.data,generation);}catch{
        if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换，旧存储失败已丢弃');
        await this.raw('POST',DESKTOP_AUTH_ROUTES.logout,{refreshToken:result.data.refreshToken});
        if(generation===this.generation)await this.forget();return failure('UNAVAILABLE','无法安全保存续期状态，请重新登录');
      }
    })();
    this.renewal=pending;try{return await pending;}finally{if(this.renewal===pending)this.renewal=null;}
  }
  async request<T>(method:string,path:string,body?:unknown,requireCenterReceipt=false):Promise<Result<T>> {
    const context=this.crmContext();
    const result=await this.requestWithCache<T>(method,path,body,requireCenterReceipt);
    const current=this.currentIdentity();
    if(result.ok&&context?.active()&&current?.userId===context.userId&&current.baseUrl===context.baseUrl) {
      for(const observer of this.responseObservers)try{observer(context,method,path,result.data);}catch(error){Log.error('contact.mirror','联系人投影更新失败',error instanceof Error?error.stack:undefined);}
    }
    return result;
  }
  private async requestWithCache<T>(method:string,path:string,body?:unknown,requireCenterReceipt=false):Promise<Result<T>> {
    if(this.localCrm&&path.startsWith('/api/crm/')&&!path.startsWith('/api/crm/notifications')){
      const ctx=this.crmContext();if(!ctx)return failure('UNAUTHORIZED','请登录客户中心');
      try{return await this.localCrm.request<T>(ctx,method,path,body,(m,p,b)=>this.onlineRequest(m,p,b),requireCenterReceipt);}
      catch(error){Log.error('offline.crm',`本地客户库读写失败 (${error instanceof Error?error.name:'unknown'})`);return failure('DATABASE_ERROR','本地客户库暂不可用，请检查磁盘或日志');}
    }
    if(this.connection==='offline')return failure('UNAVAILABLE','中心暂时不可用，请恢复连接后重试');
    return this.onlineRequest(method,path,body);
  }
  private async onlineRequest<T>(method:string,path:string,body?:unknown):Promise<Result<T>> {
    if(this.switchingAccount)return failure('UNAUTHORIZED','正在切换账号');
    const generation=this.generation;
    if(!this.token) return failure('UNAUTHORIZED','请登录中心账号');
    if(this.refreshToken && Date.now()>=this.expiresAt-RENEW_BEFORE_MS){const fresh=await this.renew();if(!fresh.ok)return fresh;}
    if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换');
    let result=await this.raw<T>(method,path,body,this.token);
    if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换，旧响应已丢弃');
    if(!result.ok && result.error.code==='UNAUTHORIZED' && this.refreshToken){const fresh=await this.renew();if(!fresh.ok)return fresh;if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换');result=await this.raw<T>(method,path,body,this.token);}
    if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换，旧响应已丢弃');
    if(!result.ok && ['UNAUTHORIZED','DEVICE_REPLACED'].includes(result.error.code)){Log.warn?.('online.request',`${method} ${path} 鉴权失败，清理当前登录状态`);await this.forget();}
    // Team data has no offline projection. Flipping the whole client offline on a
    // team-only failure turns a real 503 into "not cached, go online", which sends
    // the user in circles; keep the session online and surface the actual error.
    else if(!result.ok && isCenterUnavailable(result.error.code) && !isTeamRoute(path)){Log.warn?.('online.request',`${method} ${path} 中心不可用，切换离线状态`);await this.offline();}
    return result;
  }
  private async boundedText(response:Response):Promise<string> {
    if(!response.body) throw new Error('Empty response');
    const reader=response.body.getReader(); let bytes=0; const chunks:Uint8Array[]=[];
    try {
      while(true) { const part=await reader.read(); if(part.done) break; bytes+=part.value.length; if(bytes>ONLINE_LIMITS.responseBytes) throw new Error('Response limit'); chunks.push(part.value); }
    } finally { await reader.cancel(); }
    return Buffer.concat(chunks).toString('utf8');
  }
  register(input:OnlineRegistration):Promise<Result<RegisteredAccount>> {
    return this.raw<RegisteredAccount>('POST',DESKTOP_AUTH_ROUTES.register,input);
  }
  async beginHandoff(input:OnlineHandoffBegin):Promise<Result<OnlineHandoffBeginResult>> {
    if(!input||typeof input.baseUrl!=='string'||typeof input.email!=='string'||typeof input.password!=='string'||typeof input.requestKey!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(input.requestKey))return failure('INVALID_INPUT','换机参数错误');
    const base=validateCenterBase(input.baseUrl);if(!base)return failure('INVALID_INPUT','中心地址必须使用 HTTPS；本机测试仅允许回环 HTTP');
    this.baseUrl=base;
    const desktop=this.desktopDevice;
    if(!desktop)return failure('UNAVAILABLE','设备身份尚未就绪');
    return this.raw<OnlineHandoffBeginResult>('POST',DESKTOP_HANDOFF_ROUTES.begin,{email:input.email,password:input.password,requestKey:input.requestKey,desktop});
  }
  handoffStatus(input:OnlineHandoffToken):Promise<Result<OnlineHandoffState>> {
    return input&&typeof input.handoffToken==='string'?this.raw<OnlineHandoffState>('POST',DESKTOP_HANDOFF_ROUTES.status,input):Promise.resolve(failure('INVALID_INPUT','换机参数错误'));
  }
  private async finishHandoff(path:string,input:OnlineHandoffComplete,reason?:string):Promise<Result<Identity>> {
    if(!input||typeof input.handoffToken!=='string'||input.remember!==undefined&&typeof input.remember!=='boolean'||input.autoLogin!==undefined&&typeof input.autoLogin!=='boolean'||input.autoLogin===true&&input.remember!==true)return failure('INVALID_INPUT','换机参数错误');
    this.remembered=input.remember===true;
    this.autoLogin=this.remembered&&(input.autoLogin??true);
    const generation=this.generation;
    const result=await this.raw<DesktopLoginResponse>('POST',path,{handoffToken:input.handoffToken,...(reason?{reason}:{})});
    if(generation!==this.generation)return failure('UNAUTHORIZED','登录已取消');
    if(!result.ok)return result;
    const accepted=await this.accept(result.data,generation);if(!accepted.ok)return accepted;
    const me=await this.request<Identity>('GET',DESKTOP_AUTH_ROUTES.me);
    if(me.ok&&generation===this.generation){this.identity=me.data;this.changed();}
    return me;
  }
  completeHandoff(input:OnlineHandoffComplete):Promise<Result<Identity>> { return this.finishHandoff(DESKTOP_HANDOFF_ROUTES.complete,input); }
  takeoverHandoff(input:OnlineHandoffTakeover):Promise<Result<Identity>> { return this.finishHandoff(DESKTOP_HANDOFF_ROUTES.takeover,input,input.reason); }
  cancelHandoff(input:OnlineHandoffToken):Promise<Result<void>> { return this.raw<void>('POST',DESKTOP_HANDOFF_ROUTES.cancel,input); }
  async login(input:OnlineLogin):Promise<Result<Identity>> {
    if(!input || typeof input.baseUrl!=='string' || typeof input.email!=='string' || typeof input.password!=='string') return failure('INVALID_INPUT','登录参数错误');
    if(input.autoLogin!==undefined&&typeof input.autoLogin!=='boolean'||input.remember!==undefined&&typeof input.remember!=='boolean'||input.replaceActiveDevice!==undefined&&typeof input.replaceActiveDevice!=='boolean'||input.autoLogin===true&&input.remember!==true)return failure('INVALID_INPUT','自动登录需要记住登录凭据');
    const base=validateCenterBase(input.baseUrl);
    if(!base) return failure('INVALID_INPUT','中心地址必须使用 HTTPS；本机测试仅允许回环 HTTP');
    this.invalidate(false);
    const generation=this.generation;
    this.baseUrl=base;
    this.remembered=input.remember===true;
    this.autoLogin=this.remembered&&(input.autoLogin??true);
    try {
      if(generation!==this.generation)return failure('UNAUTHORIZED','登录已取消');
      this.changed();
      const desktop=this.desktopDevice?{...this.desktopDevice,...(input.replaceActiveDevice?{replaceActiveDevice:true}:{})}:undefined;
      const credentials={email:input.email,password:input.password};
      let result=await this.raw<DesktopLoginResponse>('POST',DESKTOP_AUTH_ROUTES.login,{...credentials,...(desktop?{desktop}:{})});
      if(!result.ok&&desktop&&result.error.code==='INVALID_INPUT'&&result.error.message==='登录参数无效'){
        // Older centers predate the desktop-device contract and reject the extra field before password verification.
        Log.warn?.('online.login','中心不支持设备登录契约，改用旧版兼容登录');
        result=await this.raw<DesktopLoginResponse>('POST',DESKTOP_AUTH_ROUTES.login,credentials);
      }
      if(generation!==this.generation) return failure('UNAUTHORIZED','登录已取消');
      if(!result.ok) return result;
      const accepted=await this.accept(result.data,generation);if(!accepted.ok)return accepted;
      const me=await this.request<Identity>('GET',DESKTOP_AUTH_ROUTES.me);
      if(me.ok && generation===this.generation){this.identity=me.data;this.changed();}
      return me;
    } catch(error) { const message=error instanceof Error?`${error.name}: ${error.message}`:'unknown';Log.error('online.login',`登录状态保存失败 (${message})`,error instanceof Error?error.stack:undefined);if(generation===this.generation)await this.forget();return failure('UNAVAILABLE','登录状态无法安全保存，请重试'); }
  }
  accountProfile():Promise<Result<AccountProfile>> { return this.request<AccountProfile>('GET',API_ROUTES.accountProfile); }
  async logout(input?:OnlineLogout):Promise<Result<void>> {
    if(input!==undefined&&(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>key!=='switchAccount')||input.switchAccount!==undefined&&typeof input.switchAccount!=='boolean'))return failure('INVALID_INPUT','退出参数无效');
    if(input?.switchAccount&&this.remembered){
      if(!this.store?.deselect)return failure('UNAVAILABLE','账号切换暂不可用');
      if(this.switchingAccount)return failure('INVALID_INPUT','正在切换账号');
      this.switchingAccount=true;
      // Finish token rotation before saving the selection; otherwise the retained token may already be consumed.
      try{await this.renewal;await this.diskAction(()=>this.store!.deselect!());}
      catch{Log.error('online.storage','切换账号时保存登录选择失败');return failure('UNAVAILABLE','无法安全切换账号，请重试');}
      finally{this.switchingAccount=false;}
      this.invalidate();return success(undefined);
    }
    const pending=this.refreshToken?this.raw<void>('POST',DESKTOP_AUTH_ROUTES.logout,{refreshToken:this.refreshToken}):this.token?this.raw<void>('POST',API_ROUTES.logout,{},this.token):Promise.resolve(success(undefined));
    this.invalidate(false);const generation=this.generation;
    if(this.store)try{await this.diskAction(()=>this.store!.clear());}catch{Log.error('online.storage','退出时清理加密凭据失败');}
    const result=await pending;
    // A bound local runtime may synchronously exit in its observer; finish revocation first.
    if(generation===this.generation)this.changed();
    // Local logout is immediate even offline; do not claim server revocation succeeded.
    return result;
  }
  async status():Promise<Result<OnlineSessionSnapshot>> {
    if(!this.identity)return this.remembered&&this.refreshToken?this.restore():success(this.snapshot());
    const generation=this.generation;
    if(this.connection==='offline'&&this.refreshToken){
      const fresh=await this.renew();if(!fresh.ok)return isCenterUnavailable(fresh.error.code)&&this.currentIdentity()?success(this.snapshot()):fresh;
    }
    const me=await this.onlineRequest<Identity>('GET',DESKTOP_AUTH_ROUTES.me);
    if(!me.ok)return isCenterUnavailable(me.error.code)&&this.currentIdentity()?success(this.snapshot()):me;
    if(generation!==this.generation)return failure('UNAUTHORIZED','账号已切换');
    if(me.data.userId!==this.identity?.userId){await this.forget();return failure('UNAUTHORIZED','中心身份不一致');}
    this.identity=me.data;this.connection='online';
    if(!this.offlineAccess){this.lastSeenAt=Date.now();this.localExpiresAt=this.lastSeenAt+OFFLINE_ACCESS_LIMITS.validity_seconds*MILLISECONDS_PER_SECOND;this.localExpired=false;}
    this.changed();
    void this.preparePendingHandoff();
    const ctx=this.crmContext();if(ctx&&this.localCrm)void this.localCrm.sync(ctx,(m,p,b)=>this.onlineRequest(m,p,b));
    return success(this.snapshot());
  }
  async accounts():Promise<Result<LoginAccountQuery>> {
    try{return success(await this.store?.list?.()??{accounts:[]});}
    catch{Log.error('online.storage','无法读取账号预设');return failure('UNAVAILABLE','账号预设暂不可用');}
  }
  async removeAccount(accountId:string):Promise<Result<void>> {
    if(typeof accountId!=='string'||!accountId||accountId.length>ACCOUNT_ID_MAX_LENGTH)return failure('INVALID_INPUT','账号选择无效');
    if(!this.store?.remove)return failure('UNAVAILABLE','账号预设暂不可用');
    try{await this.diskAction(async()=>{
      if(this.identity&&loginAccountId({baseUrl:this.baseUrl,userId:this.identity.userId})===accountId)throw new Error('Active account');
      await this.store!.remove!(accountId);
    });return success(undefined);}catch{Log.warn('online.storage','账号预设移除失败');return failure('INVALID_INPUT','请先退出该账号后再移除');}
  }
  async loginAccount(input:SavedAccountLogin):Promise<Result<OnlineSessionSnapshot>> {
    if(!input||typeof input.accountId!=='string'||!input.accountId||input.accountId.length>ACCOUNT_ID_MAX_LENGTH||typeof input.autoLogin!=='boolean')return failure('INVALID_INPUT','账号选择无效');
    if(this.identity)return failure('INVALID_INPUT','请先退出当前账号');
    this.invalidate(false);this.restoration=null;
    return this.restoreSelected(input.accountId,input.autoLogin);
  }
  restore():Promise<Result<OnlineSessionSnapshot>> {return this.restoreSelected();}
  private async restoreSelected(accountId?:string,autoLogin?:boolean):Promise<Result<OnlineSessionSnapshot>> {
    if(this.restoration)return this.restoration;
    const generation=this.generation;
    const pending=(async()=>{
      if(this.identity)return this.status();
      const saved=await this.store?.load(accountId);
      if(generation!==this.generation)return failure('UNAUTHORIZED','登录恢复已取消');
      if(!saved)return accountId?failure('UNAUTHORIZED','请重新输入密码登录'):success(this.snapshot());
      if(accountId===undefined&&saved.baseUrl!==this.baseUrl)return success(this.snapshot());
      const base=validateCenterBase(saved.baseUrl);if(!base){await this.forget();return failure('INVALID_INPUT','已保存的中心地址不受支持');}
      this.baseUrl=base;this.refreshToken=saved.refreshToken;this.remembered=true;this.autoLogin=autoLogin??saved.autoLogin!==false;
      const offline=verifyOfflineAccess(saved.offlineAccess,{trustedPublicKey:saved.trustedPublicKey??'',baseUrl:base,userId:saved.userId,lastSeenAt:saved.lastSeenAt??NaN,now:Date.now()});
      const result=await this.renew(saved.userId);
      if(!result.ok){
        if(generation===this.generation && isCenterUnavailable(result.error.code)&&offline){
          this.identity=offline.identity;this.offlineAccess=saved.offlineAccess;this.trustedPublicKey=saved.trustedPublicKey!;this.lastSeenAt=saved.lastSeenAt!;this.persistedClockFloor=this.lastSeenAt;this.localExpiresAt=Date.parse(offline.expiresAt);
          if(await this.offline())return success(this.snapshot());
        }
        if(generation===this.generation&&isCenterUnavailable(result.error.code)&&saved.offlineAccess)return failure('UNAUTHORIZED','中心暂时不可用，本机离线授权也已失效。请检查网络或中心服务后重试，或输入账号密码重新登录。');
        return result;
      }
      if(this.snapshot().identity?.userId!==saved.userId){await this.forget();return failure('UNAUTHORIZED','已保存的身份不一致');}
      return success(this.snapshot());
    })();this.restoration=pending;
    try{return await pending;}finally{if(this.restoration===pending)this.restoration=null;}
  }
  async changePassword(input:OnlinePasswordChange):Promise<Result<void>> {
    const result=await this.request<void>('POST',DESKTOP_AUTH_ROUTES.password,input);
    if(result.ok)await this.forget();return result;
  }
  /** App exit preserves remembered credentials; explicit logout alone revokes them. */
  dispose():void { this.generation++;this.token='';this.identity=null; }
  async feed(input?:OnlineFeedRequest):Promise<Result<OnlineFeed>> {
    if(input!==undefined && (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>key!=='reset') || input.reset!==undefined && typeof input.reset!=='boolean'))return failure('INVALID_INPUT','通知参数错误');
    if(input?.reset){this.cursor='0';this.feedRevision++;}
    const revision=this.feedRevision;
    const generation=this.generation;
    const params=new URLSearchParams({deviceId:this.deviceId,after:this.cursor,limit:String(ONLINE_LIMITS.feedPage)});
    if(input?.reset)params.set('latest','true');
    const result=await this.request<OnlineFeed>('GET',`/api/crm/notifications?${params}`);
    if(revision!==this.feedRevision)return failure('UNAVAILABLE','通知范围已变化，请重试');
    if(result.ok && generation===this.generation) this.cursor=result.data.nextCursor;
    return result;
  }
  async preview(input?:ImportFileContent):Promise<Result<ImportPreview>> {
    if(input===undefined)return this.readPreview();
    if(!this.currentIdentity())return failure('UNAUTHORIZED','请登录中心账号');
    if(!input||typeof input!=='object'||!['csv','xlsx','tsv'].includes(input.type)||typeof input.data!=='string'||(input.encoding!==undefined&&input.encoding!=='base64'))return failure('INVALID_INPUT','文件内容无效');
    try {
      const encoded=input.type==='xlsx'||input.encoding==='base64';
      if(encoded&&!isValidBase64(input.data))return failure('INVALID_INPUT','文件内容编码无效');
      const bytes=Buffer.from(input.data,encoded?'base64':'utf8');
      return parseImportTable(bytes,`导入.${input.type}`);
    } catch(error) {Log.error('online.preview',`文件解析失败 (${error instanceof Error?error.name:'unknown'})`);return failure('INVALID_INPUT','文件解析失败');} // Untrusted file content never writes local CRM.
  }
  tasks(query:TaskQuery):Promise<Result<TaskPage>> {
    if (!query || typeof query!=='object' || Array.isArray(query)) return Promise.resolve(failure('INVALID_INPUT','任务查询无效'));
    return this.request('GET',`${TASK_ROUTES.tasks}?${new URLSearchParams({limit:String(query.limit),offset:String(query.offset),...(query.customerId?{customerId:query.customerId}:{}),...(query.status?{status:query.status}:{}),...(query.mine!==undefined?{mine:String(query.mine)}:{})})}`);
  }
  createTask(input:TaskCreate):Promise<Result<FollowupTask>> { return this.request('POST',TASK_ROUTES.tasks,input); }
  rescheduleTask(input:TaskReschedule):Promise<Result<FollowupTask>> { return input && typeof input.taskId==='string' ? this.request('POST',`${TASK_ROUTES.tasks}/${encodeURIComponent(input.taskId)}/${TASK_ROUTES.rescheduleAction}`,input) : Promise.resolve(failure('INVALID_INPUT','任务参数无效')); }
  completeTask(input:TaskComplete):Promise<Result<FollowupTask>> { return input && typeof input.taskId==='string' ? this.request('POST',`${TASK_ROUTES.tasks}/${encodeURIComponent(input.taskId)}/${TASK_ROUTES.completeAction}`,input) : Promise.resolve(failure('INVALID_INPUT','任务参数无效')); }
  cancelTask(input:TaskCancel):Promise<Result<FollowupTask>> { return input && typeof input.taskId==='string' ? this.request('POST',`${TASK_ROUTES.tasks}/${encodeURIComponent(input.taskId)}/${TASK_ROUTES.cancelAction}`,input) : Promise.resolve(failure('INVALID_INPUT','任务参数无效')); }
  teamAttention(query:TeamAttentionQuery):Promise<Result<TeamAttentionPage>> { return this.request('GET',`${TEAM_ATTENTION_ROUTES.items}?${new URLSearchParams({limit:String(query.limit),offset:String(query.offset),...(query.status?{status:query.status}:{}),...(query.reason?{reason:query.reason}:{}),...(query.targetMemberUserId?{targetMemberUserId:query.targetMemberUserId}:{})})}`); }
  createTeamAttention(input:TeamAttentionCreate):Promise<Result<TeamAttentionItem>> { return this.request('POST',TEAM_ATTENTION_ROUTES.items,input,true); }
  transitionTeamAttention(itemId:string,action:TeamAttentionTransitionAction,input:Omit<TeamAttentionTransition,'itemId'|'action'>):Promise<Result<TeamAttentionItem>> { return this.request('POST',`${TEAM_ATTENTION_ROUTES.items}/${encodeURIComponent(itemId)}/${action}`,input,true); }
  contactMailAnalysis(query:ContactMailAnalysisQuery):Promise<Result<ContactMailAnalysisView>> {
    return this.request('GET',`${CONTACT_MAIL_ANALYSIS_ROUTES.analyses}?${new URLSearchParams({contactId:String(query.contactId),customerId:query.customerId,mailboxKey:query.mailboxKey,messageKey:query.messageKey,contentHash:query.contentHash,history:String(query.includeHistory),limit:String(query.historyLimit)})}`);
  }
  submitContactMailAnalysis(input:ContactMailAnalysisSubmission):Promise<Result<ContactMailAnalysisRecord>> { return this.request('POST',CONTACT_MAIL_ANALYSIS_ROUTES.ai,input,true); }
  correctContactMailAnalysis(input:ContactMailAnalysisCorrection):Promise<Result<ContactMailAnalysisRecord>> { return this.request('POST',CONTACT_MAIL_ANALYSIS_ROUTES.correct,input,true); }
  private async readPreview():Promise<Result<ImportPreview>> {
    if(!this.currentIdentity()) return failure('UNAUTHORIZED','请登录中心账号');
    const generation=this.generation;
    const selected=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'线索表格',extensions:['csv','xlsx','xls']}]});
    if(generation!==this.generation) return failure('UNAUTHORIZED','账号已切换');
    if(selected.canceled || !selected.filePaths[0]) return failure('INVALID_INPUT','未选择文件');
    const file=selected.filePaths[0];
    try {
      const bytes=await readFile(file);
      if(generation!==this.generation) return failure('UNAUTHORIZED','账号已切换');
      return parseImportTable(bytes,file.split(/[\\/]/).pop()??'线索表格');
    } catch(error) { Log.error('online.preview',`表格读取失败 (${error instanceof Error?error.name:'unknown'})`); return failure('INVALID_INPUT','无法读取表格'); }
  }
}

