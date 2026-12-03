const BASE = '读取本页联系人失败';
const MAX_DETAIL = 60;
const STALE_PATTERN = /no handler registered|IPC 通道未授权/i;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message ?? '';
  if (typeof error === 'string') return error;
  if (error === null || error === undefined) return '';
  try {
    return String(error);
  } catch {
    /* 无法字符串化的异常视为无信息，避免二次抛错。 */
    return '';
  }
}

/**
 * Turns a readContacts rejection into a user-facing message. A missing IPC
 * handler means the running main process is older than the renderer bundle.
 */
export function describeReadContactsFailure(error: unknown): { code: 'STALE_MAIN' | 'INTERNAL'; message: string } {
  const text = errorText(error).trim();
  if (STALE_PATTERN.test(text)) {
    return { code: 'STALE_MAIN', message: '程序已更新，请彻底退出后重新打开再读取' };
  }
  if (!text) {
    return { code: 'INTERNAL', message: BASE.slice(0, 6) };
  }
  const detail = text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL) : text;
  return { code: 'INTERNAL', message: `${BASE}：${detail}` };
}
