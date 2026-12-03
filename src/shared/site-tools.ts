export type SiteToolId = 'contact-parser';

export interface SiteTool {
  id: SiteToolId;
  siteId: string;
  label: string;
}

/** 已定制侧栏工具的站点登记表；目录角标与站内工具栏共用这一份判断。 */
export const SITE_TOOLS: readonly SiteTool[] = [
  { id: 'contact-parser', siteId: 'waimao', label: '客户线索整理' },
];

export function siteToolFor(siteId: string): SiteTool | undefined {
  return SITE_TOOLS.find(tool => tool.siteId === siteId);
}
