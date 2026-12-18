import { ipcMain } from "electron";
import { IPC } from "../contract";
import * as Ai from "../services/ai.service";
import { getBackcheckReport } from "../services/company.service";
import { failResult } from "../errors";
import { Log } from "../logger";
import { createSalesAgentGuideService } from "../services/sales-agent-guide.service";

export function registerAiIPC() {
  // 配置状态
  ipcMain.handle(IPC.AI.STATUS, () => ({ success: true as const, data: Ai.isAiConfigured() }));

  // API 密钥状态（不返回明文）
  ipcMain.handle(IPC.AI.GET_KEYS, () => Ai.getApiKeyStatus());
  // 写入密钥到 .env（空值=清除）
  ipcMain.handle(IPC.AI.SET_KEY, (_e, input: { name?: string; value?: string }) => {
    if (!input?.name) return failResult("缺少密钥名");
    return Ai.setApiKey(input.name as Ai.ApiKeyName, input.value ?? "");
  });

  // AI 开发信：自动带上该公司已存的背调报告（若有）
  ipcMain.handle(IPC.AI.GENERATE_DRAFT, async (_e, input: Ai.EmailDraftInput) => {
    if (!input?.companyName?.trim() || !input?.contactName?.trim()) return failResult("公司名和联系人必填");
    if (!input.language) return failResult("请选择语言");
    const backcheck = getBackcheckReport(input.companyName) as Ai.BackcheckReport | null;
    return Ai.generateEmailDraft({ ...input, backcheck });
  });

  // AI 邮件总结
  ipcMain.handle(IPC.AI.SUMMARIZE_EMAIL, async (_e, input: Ai.EmailSummaryInput) => {
    if (!input?.subject && !input?.bodyPreview) return failResult("邮件内容为空");
    return Ai.summarizeEmail(input);
  });

  // 销售任务卡：复用中心 KB Agent，仅在主进程持有中心会话令牌。
  ipcMain.removeHandler(IPC.SALES_AGENT.guide);
  ipcMain.handle(IPC.SALES_AGENT.guide, async (_e, input: unknown) => createSalesAgentGuideService().guide(input));

  // AI 追问建议：基于一轮问答产出 2-3 条下一步可问的短问题（失败回空由前端兜底）
  ipcMain.handle(IPC.AI.FOLLOW_UPS, async (_e, input: { userText?: string; aiText?: string }) => {
    return await Ai.suggestFollowUps({ userText: input?.userText ?? "", aiText: input?.aiText ?? "" });
  });
}
