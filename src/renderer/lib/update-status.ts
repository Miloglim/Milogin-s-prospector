export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  version: string | null;
  releaseDate: string | null;
  notes: string | null;
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number | null;
  etaSeconds: number | null;
  error: string | null;
  checkedAt: string | null;
  downloadedAt: string | null;
}

export const EMPTY_UPDATE_STATE: UpdateState = {
  phase: 'idle', currentVersion: '', version: null, releaseDate: null, notes: null,
  percent: 0, bytesPerSecond: 0, transferred: 0, total: null, etaSeconds: null,
  error: null, checkedAt: null, downloadedAt: null,
};

const UPDATE_ERROR_HINTS: Array<[RegExp, string]> = [
  [/please check update first/i, '更新信息未就绪，请稍后再试'],
  [/already.*download|up.to.date|no update/i, '已是最新版本'],
  [/rate limit|HTTP 403/i, '更新发布源请求受限，请稍后重试'],
  [/404|Not Found/i, '更新发布源未找到，请联系维护者'],
  [/certificate|SSL|TLS|self[- ]signed|unable to verify/i, '网络证书校验失败（企业代理常见），请换网络后重试'],
  [/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|net::|Failed|download/i, '网络不通或超时，稍后重试'],
];

export function friendlyUpdateError(message?: string | null): string {
  const value = (message || '').trim();
  if (!value) return '更新失败，请重试';
  for (const [pattern, text] of UPDATE_ERROR_HINTS) if (pattern.test(value)) return text;
  return '更新失败，详情见日志';
}

export function formatUpdateSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatUpdateSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `约 ${Math.ceil(seconds)} 秒`;
  if (seconds < 3600) return `约 ${Math.ceil(seconds / 60)} 分钟`;
  return `约 ${(seconds / 3600).toFixed(1)} 小时`;
}

export function formatCheckedAt(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}
