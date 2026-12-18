// 主进程 IO 组合根；服务层通过注入端口编排实时查询。
import { randomUUID } from "crypto";
import { createNavigatorQueries } from "../services/navigator-quotes.service";
import { mapRemoteRow, mapRemoteSpace } from "../services/rate-sync.service";
import { queryNavigatorRates, navigatorAuthorizationEpoch } from "./navigator-auth.adapter";
import { ensureNavigatorPartnerKey, navigatorPartnerEpoch, queryNavigatorPartnerRows } from "./navigator-partner.adapter";
const queries = createNavigatorQueries({
  authorize: async () => {
    try { await ensureNavigatorPartnerKey(); return { ok: true as const }; }
    catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "Navigator Partner API 授权失败" };
    }
  },
  query: async (filters, queryId, kind) => {
    // 查价主链只走中心账号自动获取的 Partner API，不再回退个人 Navigator 登录。
    if (kind === 'rates') return queryNavigatorPartnerRows(filters, queryId);
    return queryNavigatorRates(filters, queryId, kind);
  },
  epoch: () => navigatorPartnerEpoch() + navigatorAuthorizationEpoch(), queryId: randomUUID, now: Date.now,
  mapRate: mapRemoteRow, mapSpace: mapRemoteSpace,
});
export const { listQuotes, listQuoteRaws, countQuotes, listSpaces } = queries;
