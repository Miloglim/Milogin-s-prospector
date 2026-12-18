import {createSendAcceptanceService} from './services/send-acceptance';
import {createSendAcceptanceHandler} from './transport/send-acceptance-http';
import {SEND_ACCEPTANCE_ROUTES} from './core/send-acceptance';
import {createContactSharingService} from './services/contact-sharing';
import {createContactSharingHandler} from './transport/contact-sharing-http';
import { Pool } from "pg";
import { describePostgresConnection, resolveOnlineDatabaseConfig } from "./adapters/postgres/config";
import { PostgresCrmRepository } from "./adapters/postgres/repository";
import { PostgresAuthRepository } from "./adapters/postgres/auth-repository";
import { PasswordAdapter,tokenAdapter } from "./adapters/password";
import { LoginRateGate } from "./adapters/login-rate";
import { onlineRuntimeDirectory, readOnlineConfig } from "./adapters/online-config";
import { initializeFixtures } from "./adapters/fixtures";
import { serverLog } from "./adapters/logger";
import { createAuthService } from "./services/auth";
import { createOnlineServer } from "./transport/http";
import { PostgresAdminRepository } from "./adapters/postgres/admin-repository";
import { createAdminService } from "./services/admin";
import { createAdminHandler } from "./transport/admin-http";
import { createAdminStatic } from "./adapters/admin-static";
import {createPasswordChangeService} from './services/password-change';
import {PostgresLeadRepository} from './adapters/postgres/lead-repository';
import {createLeadService} from './services/leads';
import {createContactAssignmentService} from './services/contact-assignments';
import {createContactAssignmentHandler} from './transport/contact-assignments-http';
import {CONTACT_ASSIGNMENT_ROUTES} from './core/contact-assignments';
import {startAssignmentExpiryScheduler} from './adapters/postgres/contact-assignment-repository';
import {migrateContactAssignmentGroups} from './adapters/postgres/contact-assignment-group-schema';
import {createContactMailService} from './services/contact-mail';
import {createContactMailHandler} from './transport/contact-mail-http';
import {CONTACT_MAIL_ROUTE} from './core/contact-mail';
import {createCrmHandler} from './transport/crm-http';
import {createLeadIngressHandler} from './transport/lead-http';
import {LEAD_INGRESS_ROUTES} from './core/lead-ingress';
import {PostgresNotificationRepository} from './adapters/postgres/notification-repository';
import {createNotificationService} from './services/notifications';
import {createEventsHandler} from './transport/events-http';
import {startNotificationDispatcher} from './adapters/notification-dispatcher';
import {NOTIFICATION_ROUTES} from './core/notifications';
import { createDesktopSessionService } from './services/desktop-session';
import { createDesktopAuthHandler } from './transport/desktop-auth-http';
import { loadOfflineAccessIssuer } from './adapters/offline-access';
import { PostgresTaskRepository } from './adapters/postgres/task-repository';
import { createTaskService } from './services/tasks';
import { createTaskHandler } from './transport/tasks-http';
import { startTaskDispatcher } from './adapters/task-dispatcher';
import { TASK_ROUTES } from './core/tasks';
import { OPPORTUNITY_ROUTES } from './core/opportunities';
import { PostgresOpportunityRepository } from './adapters/postgres/opportunity-repository';
import { migrateLeadOverlapSchema } from './adapters/postgres/lead-overlap-schema';
import { migrateTaskMailLinkSchema } from './adapters/postgres/task-mail-link-schema';
import { createOpportunityService } from './services/opportunities';
import { createOpportunityHandler } from './transport/opportunities-http';
import { createManagementDashboardService } from './services/management-dashboard';
import { createAdminDataBrowserService } from './services/admin-data-browser';
import { PostgresContactChangeRepository } from './adapters/postgres/contact-change-repository';
import { createContactChangeService } from './services/contact-change-feed';
import { createContactChangeHandler } from './transport/contact-change-http';
import { CONTACT_CHANGE_ROUTE } from './core/contact-change-feed';
import { PostgresCampaignRepository } from './adapters/postgres/campaign-repository';
import { createCampaignService } from './services/campaigns';
import { createCampaignHandler } from './transport/campaigns-http';
import { CAMPAIGN_ROUTES } from './core/campaigns';
import { PostgresAiRepository } from './adapters/postgres/ai-repository';
import { createAiService } from './services/ai';
import { createAiHandler } from './transport/ai-http';
import { AI_ROUTES } from './core/ai';
import { PostgresAiKbRepository } from './adapters/postgres/ai-kb-repository';
import { createAiKbService } from './services/ai-kb';
import { createAiKbHandler } from './transport/ai-kb-http';
import { createSalesAgentHandler } from './transport/sales-agent-http';
import { SALES_AGENT_ROUTES } from './core/sales-agent';
import { QYN_OS_EMAIL_ANALYZE_ROUTE } from './core/qyn-os-email';
import { PostgresSalesCaseRepository } from './adapters/postgres/sales-case-repository';
import { createSalesCaseService } from './services/sales-cases';
import { createSalesCaseHandler } from './transport/sales-case-http';
import { PostgresQuoteCaseRepository } from './adapters/postgres/quote-case-repository';
import { createQuoteService, QUOTE_ROUTES } from './services/quotes';
import { createQuoteHandler } from './transport/quote-http';
import { PostgresTeamRepository } from './adapters/postgres/team-repository';
import { createTeamService } from './services/teams';
import { createTeamHandler } from './transport/team-http';
import { PostgresSampleMailRepository } from './adapters/postgres/sample-mail-repository';
import { createSampleMailService } from './services/sample-mail';
import { createSampleMailHandler } from './transport/sample-mail-http';
import { SAMPLE_MAIL_ROUTES } from './core/sample-mail';
import { isTeamRoute } from './core/teams';
import { PostgresContactMailAnalysisRepository } from './adapters/postgres/contact-mail-analysis-repository';
import { createContactMailAnalysisService } from './services/contact-mail-analysis';
import { createContactMailAnalysisHandler } from './transport/contact-mail-analysis-http';
import { CONTACT_MAIL_ANALYSIS_ROUTES } from './core/mail-analysis';
import { PostgresCustomerStatusRepository } from './adapters/postgres/customer-status-repository';
import { createCustomerStatusService } from './services/customer-status';
import { createCustomerStatusHandler } from './transport/customer-status-http';
import { CUSTOMER_STATUS_ROUTES } from './core/customer-status';
import { PostgresTeamAttentionRepository } from './adapters/postgres/team-attention-repository';
import { createTeamAttentionService } from './services/team-attention';
import { createTeamAttentionHandler } from './transport/team-attention-http';
import { TEAM_ATTENTION_ROUTES } from './core/team-attention';
import { PostgresTeamMonitoringRepository } from './adapters/postgres/team-monitoring-repository';
import { createTeamMonitoringService } from './services/team-monitoring';
import { createTeamMonitoringHandler } from './transport/team-monitoring-http';
import { TEAM_MONITORING_ROUTES } from './core/team-monitoring';
import { PostgresSalesPerformanceRepository } from './adapters/postgres/sales-performance-repository';
import { createSalesPerformanceService } from './services/sales-performance';
import { createSalesPerformanceHandler } from './transport/sales-performance-http';
import { SALES_PERFORMANCE_ROUTES } from './core/sales-performance';
import { resolveOnlineInstanceId } from './adapters/online-instance';
import { probeSchema } from './adapters/postgres/schema-probe';
import { createTradesparqClient } from './adapters/tradesparq-client';
import { createLeadSourceService } from './services/lead-source';
import { createLeadSourceHandler } from './transport/lead-source-http';
import { LEAD_SOURCE_ROUTES } from './core/lead-source';
import { PostgresLeadSourceCacheRepository } from './adapters/postgres/lead-source-cache-repository';
import { PostgresLeadSourcePoolRepository } from './adapters/postgres/lead-source-pool-repository';
import { PostgresLeadCandidateRepository } from './adapters/postgres/lead-candidate-repository';
import { createLeadSourcePoolService } from './services/lead-source-pool';
import { createLeadSourcePoolHandler } from './transport/lead-source-pool-http';
import { LEAD_SOURCE_POOL_ROUTES } from './core/lead-source-pool';
import { createLeadCandidateService } from './services/lead-candidate';
import { createLeadCandidateHandler } from './transport/lead-candidate-http';

const EXIT_FAILED = 1;
const SHUTDOWN_TIMEOUT_MS = 5000;
const MIGRATION_BENIGN = ['42501','42P07','42701','42710','already exists','must be owner','permission denied','权限','owner'];
async function migration(label:string, result:Promise<{ok:boolean;error?:unknown}>):Promise<void>{
  const value=await result;
  if(value.ok)return;
  const message=typeof value.error==='string'?value.error:String((value.error as any)?.message??value.error??'');
  if(MIGRATION_BENIGN.some(token=>message.includes(token))){
    serverLog.write('WARN','migrations',`${label} 未执行，按对象已存在处理并继续启动：${message}`);
    return;
  }
  throw new Error(`${label}被拒绝：${message}`);
}
async function main() {
  const config=readOnlineConfig(), databaseConfig=await resolveOnlineDatabaseConfig();
  serverLog.write("INFO","identity.runtime",`数据库连接配置 ${describePostgresConnection(databaseConfig)}`);
  const pool=new Pool(databaseConfig);
  await probeSchema(pool, serverLog);
  let started=false;
  try {
    const crm=new PostgresCrmRepository(pool,serverLog), repo=new PostgresAuthRepository(pool,serverLog);
    await migration('账号迁移', crm.migrate()); await migration('身份迁移', repo.migrate());
    const passwords=new PasswordAdapter(config.password_concurrency);
    await passwords.initialize();
    await initializeFixtures(repo,passwords,config.test_mode);
    const clock={now:()=>Date.now()}, instanceId=resolveOnlineInstanceId();
    const auth=createAuthService(repo,passwords,tokenAdapter,clock,config.session_ttl_seconds);
    const adminRepository=new PostgresAdminRepository(pool,serverLog);
    const admin=createAdminService(adminRepository,repo,passwords,tokenAdapter,clock,auth);
    const dashboard=createManagementDashboardService(adminRepository,tokenAdapter);
    const dataBrowser=createAdminDataBrowserService(adminRepository,tokenAdapter);
    const gate=new LoginRateGate(config,clock);
    const leadRepo=new PostgresLeadRepository(pool,serverLog), notificationRepo=new PostgresNotificationRepository(pool,serverLog);
    await migration('线索迁移', leadRepo.migrate()); await migration('通知迁移', notificationRepo.migrate());
    const assignmentGroupClient=await pool.connect();try{await migration('分配组迁移', migrateContactAssignmentGroups(assignmentGroupClient));}finally{assignmentGroupClient.release();}
    const taskRepo=new PostgresTaskRepository(pool,serverLog);
    await migration('任务迁移', taskRepo.migrate());
    const teamRepo=new PostgresTeamRepository(pool,serverLog);
    await migration('团队迁移', teamRepo.migrate());
    await migration('分配状态迁移', leadRepo.migrateAssignmentState());
    await migration('线索冲突迁移', leadRepo.migrateLeadMatch());
    const contactMailAnalysisRepo=new PostgresContactMailAnalysisRepository(pool,serverLog);
    await migration('邮件分析迁移', contactMailAnalysisRepo.migrate());
    const teamAttentionRepo=new PostgresTeamAttentionRepository(pool,serverLog);
    await migration('团队关注迁移', teamAttentionRepo.migrate());
    const mailLinkClient=await pool.connect();try{await migration('任务邮件关联迁移', migrateTaskMailLinkSchema(mailLinkClient));}finally{mailLinkClient.release();}
    const teamMonitoringRepo=new PostgresTeamMonitoringRepository(pool,serverLog);
    await migration('团队监控迁移', teamMonitoringRepo.migrate());
    const opportunityRepo=new PostgresOpportunityRepository(pool,serverLog);
    await migration('商机迁移', opportunityRepo.migrate());
    const overlapClient=await pool.connect();try{await migration('线索范围重叠迁移', migrateLeadOverlapSchema(overlapClient));}finally{overlapClient.release();}
    const salesPerformanceRepo=new PostgresSalesPerformanceRepository(pool,serverLog);
    await migration('销售绩效迁移', salesPerformanceRepo.migrate());
    const contactChangeRepo=new PostgresContactChangeRepository(pool,serverLog);
    await migration('联系人变化迁移', contactChangeRepo.migrate());
    const campaignRepo=new PostgresCampaignRepository(pool,serverLog);
    await migration('自动开发任务迁移', campaignRepo.migrate());
    const aiRepo=new PostgresAiRepository(pool,serverLog);
    await migration('AI 管理迁移', aiRepo.migrate());
    const sampleMailRepo=new PostgresSampleMailRepository(pool,serverLog);
    await migration('样例邮件迁移', sampleMailRepo.migrate());
    const ai=createAiService(aiRepo);
    const aiKbRepo=new PostgresAiKbRepository(pool,serverLog);
    await migration('KB Agent 凭证迁移', aiKbRepo.migrate());
    const aiKb=createAiKbService(aiKbRepo,aiRepo,serverLog);
    const aiKbHttp=createAiKbHandler(auth,aiKb);
    const salesAgentHttp=createSalesAgentHandler(auth,aiKb);
    const salesCaseRepo=new PostgresSalesCaseRepository(pool,serverLog);
    await migration('AI 销售工作流迁移', salesCaseRepo.migrate());
    const salesCases=createSalesCaseHandler(createSalesCaseService(salesCaseRepo,tokenAdapter));
    const quoteCases=createQuoteHandler(createQuoteService(new PostgresQuoteCaseRepository(pool,serverLog),tokenAdapter));
    const opportunities=createOpportunityHandler(createOpportunityService(opportunityRepo,tokenAdapter));
    const taskService=createTaskService(taskRepo,tokenAdapter);
    const tasks=createTaskHandler(taskService);
    const teams=createTeamHandler(createTeamService(teamRepo,tokenAdapter));
    const sampleMail=createSampleMailHandler(createSampleMailService(sampleMailRepo,tokenAdapter));
    const contactShares=createContactSharingHandler(createContactSharingService(leadRepo,tokenAdapter));
    const contactAssignments=createContactAssignmentHandler(createContactAssignmentService(leadRepo,tokenAdapter));
    const sendAcceptance=createSendAcceptanceHandler(createSendAcceptanceService(leadRepo,tokenAdapter));
    const contactMail=createContactMailHandler(createContactMailService(leadRepo,tokenAdapter));
    const contactMailAnalysis=createContactMailAnalysisHandler(createContactMailAnalysisService(contactMailAnalysisRepo,tokenAdapter));
    const customerStatus=createCustomerStatusHandler(createCustomerStatusService(new PostgresCustomerStatusRepository(pool,serverLog),tokenAdapter));
    const teamAttention=createTeamAttentionHandler(createTeamAttentionService(teamAttentionRepo,tokenAdapter));
    const teamMonitoring=createTeamMonitoringHandler(createTeamMonitoringService(teamMonitoringRepo,tokenAdapter));
    const salesPerformance=createSalesPerformanceHandler(createSalesPerformanceService(salesPerformanceRepo,tokenAdapter,clock));
    const leadService=createLeadService(leadRepo,tokenAdapter),leads=createCrmHandler(leadService),leadIngress=createLeadIngressHandler(leadService);
    const notifications=createEventsHandler(createNotificationService(notificationRepo,tokenAdapter));
    const contactChanges=createContactChangeHandler(createContactChangeService(contactChangeRepo,tokenAdapter));
    const campaigns=createCampaignHandler(createCampaignService(campaignRepo,tokenAdapter));
    const aiHttp=createAiHandler(auth,ai);
    const leadCandidateRepo=new PostgresLeadCandidateRepository(pool,serverLog);
    if(!(await leadCandidateRepo.migrate()).ok)throw new Error('候选库迁移被拒绝');
    const leadCandidates=createLeadCandidateHandler(createLeadCandidateService({auth,repo:leadCandidateRepo}));
    const leadSourceCacheRepo=new PostgresLeadSourceCacheRepository(pool,serverLog);
    if(!(await leadSourceCacheRepo.migrate()).ok)throw new Error('查询缓存迁移被拒绝');
    const leadSourcePoolRepo=new PostgresLeadSourcePoolRepository(pool,serverLog);
    if(!(await leadSourcePoolRepo.migrate()).ok)throw new Error('公海线索库迁移被拒绝');
    const leadSource=createLeadSourceHandler(createLeadSourceService({
      auth,
      tradesparq:createTradesparqClient(),
      cache:leadSourceCacheRepo,
      pool:leadSourcePoolRepo,
      clock,
      log:serverLog,
    }));
    const leadSourcePool=createLeadSourcePoolHandler(createLeadSourcePoolService({auth,repo:leadSourcePoolRepo}));
    const collaboration:import('./transport/http').BrowserHandler=async(request,response)=>{
      const route=new URL(request.url??'/','http://localhost').pathname;
      if(route===SALES_AGENT_ROUTES.guide){await salesAgentHttp(request,response);return;}
      if(route.startsWith('/api/ai/kb/')||route===QYN_OS_EMAIL_ANALYZE_ROUTE){await aiKbHttp(request,response);return;}
      if(route===AI_ROUTES.status||route===AI_ROUTES.chat||route===AI_ROUTES.receipts){await aiHttp(request,response);return;}
      if(route===CUSTOMER_STATUS_ROUTES.base||route.startsWith(`${CUSTOMER_STATUS_ROUTES.base}/`)){await customerStatus(request,response);return;}
      if(route==='/api/crm/sales-cases'||route.startsWith('/api/crm/sales-cases/')){await salesCases(request,response);return;}
      if(route===QUOTE_ROUTES.list||route.startsWith(`${QUOTE_ROUTES.list}/`)){await quoteCases(request,response);return;}
      if(route===LEAD_INGRESS_ROUTES.decision||route===LEAD_INGRESS_ROUTES.resolve){await leadIngress(request,response);return;}
      if(isTeamRoute(route)){await teams(request,response);return;}
      if(route===SAMPLE_MAIL_ROUTES.packages||route===SAMPLE_MAIL_ROUTES.upload||route.startsWith('/api/crm/sample-mail/')){await sampleMail(request,response);return;}
      if(Object.values(SEND_ACCEPTANCE_ROUTES).some(path=>path===route)){await sendAcceptance(request,response);return;}
      if(route===CONTACT_MAIL_ROUTE){await contactMail(request,response);return;}
      if(route===CONTACT_MAIL_ANALYSIS_ROUTES.analyses||route===CONTACT_MAIL_ANALYSIS_ROUTES.ai||route===CONTACT_MAIL_ANALYSIS_ROUTES.correct){await contactMailAnalysis(request,response);return;}
      if(route===TEAM_ATTENTION_ROUTES.items||route.startsWith(`${TEAM_ATTENTION_ROUTES.items}/`)){await teamAttention(request,response);return;}
      if(route===TEAM_MONITORING_ROUTES.overview||route.startsWith(`${TEAM_MONITORING_ROUTES.members}/`)||route.startsWith(`${TEAM_MONITORING_ROUTES.contacts}/`)||route.startsWith(`${TEAM_MONITORING_ROUTES.mail}/`)){await teamMonitoring(request,response);return;}
      if(route===SALES_PERFORMANCE_ROUTES.performance||route===SALES_PERFORMANCE_ROUTES.customerGrades||route.startsWith(`${SALES_PERFORMANCE_ROUTES.customerGrades}/`)){await salesPerformance(request,response);return;}
      if(route==='/api/crm/contact-shares'||route.startsWith('/api/crm/contact-shares/')){await contactShares(request,response);return;}
      if(/^\/api\/crm\/leads\/[^/]+\/assign$/.test(route)||route==='/api/crm/companies'||route.startsWith('/api/crm/companies/')||route==='/api/crm/contacts/delete'||route===CONTACT_ASSIGNMENT_ROUTES.assignments||route.startsWith(`${CONTACT_ASSIGNMENT_ROUTES.assignments}/`)||route===CONTACT_ASSIGNMENT_ROUTES.groups||route.startsWith(`${CONTACT_ASSIGNMENT_ROUTES.groups}/`)||route===CONTACT_ASSIGNMENT_ROUTES.expire||route===CONTACT_ASSIGNMENT_ROUTES.monitor||route.startsWith(`${CONTACT_ASSIGNMENT_ROUTES.monitor}/`)||route.startsWith('/api/crm/contacts/')){await contactAssignments(request,response);return;}
      if(route===TASK_ROUTES.tasks || route.startsWith(`${TASK_ROUTES.tasks}/`)){await tasks(request,response);return;}
      if(route===OPPORTUNITY_ROUTES.opportunities || route.startsWith(`${OPPORTUNITY_ROUTES.opportunities}/`)){await opportunities(request,response);return;}
      if(route===CONTACT_CHANGE_ROUTE){await contactChanges(request,response);return;}
      if(route===CAMPAIGN_ROUTES.campaigns||route.startsWith(`${CAMPAIGN_ROUTES.campaigns}/`)){await campaigns(request,response);return;}
      if(route===LEAD_SOURCE_ROUTES.tradesparq){await leadSource(request,response);return;}
      if(route===LEAD_SOURCE_POOL_ROUTES.list){await leadSourcePool(request,response);return;}
      if(route==='/api/crm/lead-candidates'||route.startsWith('/api/crm/lead-candidates/')){await leadCandidates(request,response);return;}
      await (route===NOTIFICATION_ROUTES.events || route===NOTIFICATION_ROUTES.feed || route.startsWith(`${NOTIFICATION_ROUTES.feed}/`) ? notifications : leads)(request,response);
    };
    const offlineIssuer=loadOfflineAccessIssuer(onlineRuntimeDirectory(),config.public_origin ?? `http://${config.host}:${config.port}`);
    const desktop=createDesktopAuthHandler(createDesktopSessionService(repo,passwords,tokenAdapter,clock,config.session_ttl_seconds,offlineIssuer),gate,config);
    const server=createOnlineServer(auth,gate,config,serverLog,instanceId,createAdminHandler(auth,admin,tokenAdapter,gate,config,createAdminStatic(undefined,{navigator:config.navigator_entry_url ?? config.navigator_url ?? ""}),createPasswordChangeService(repo,repo,passwords,tokenAdapter,auth),dashboard,dataBrowser,ai),collaboration,desktop);
    await new Promise<void>((resolve,reject) => { server.once("error",reject); server.listen(config.port,config.host,resolve); });
    started=true;
    const dispatcher=startNotificationDispatcher(notificationRepo,serverLog);
    const taskDispatcher=startTaskDispatcher(taskService,serverLog);
    const assignmentExpiryScheduler=startAssignmentExpiryScheduler(pool,serverLog);
    serverLog.write("INFO","identity.runtime",`中心服务就绪 ${config.host}:${config.port}`);
    let closing=false;
    const stop=() => {
      if(closing) return; closing=true;
      const timer=setTimeout(()=>{ server.closeAllConnections(); },SHUTDOWN_TIMEOUT_MS);
      server.close(()=>{ clearTimeout(timer); void Promise.all([taskDispatcher.stop(),dispatcher.stop(),assignmentExpiryScheduler.stop()]).then(()=>pool.end()).catch(()=>{ serverLog.write("ERROR","identity.runtime","连接池关闭失败"); process.exitCode=EXIT_FAILED; }); });
    };
    process.on("SIGTERM",stop); process.on("SIGINT",stop);
    server.on("error",()=>{ serverLog.write("ERROR","identity.runtime","服务运行错误"); process.exitCode=EXIT_FAILED; stop(); });
  } finally { if(!started) await pool.end(); }
}
void main().catch((error)=>{ const message=error instanceof Error ? error.message : "未知错误"; serverLog.write("ERROR","identity.runtime",`中心启动失败：${message}`); process.exitCode=EXIT_FAILED; });
