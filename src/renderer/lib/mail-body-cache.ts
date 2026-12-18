import { sanitizeMailBodyHtml } from './mail-body-document';
import { hasMailBodyDecodingDamage, isProvisionalMailBody } from '../../shared/mail-body-quality';

const BODY_CACHE_LIMIT = 80;
const FAILURE_TTL_MS = 5 * 60_000;

export type MailBodyLoadResult =
  | { ok: true; data: string | null }
  | { ok: false; error: string };

export type MailBodyPeekResult =
  | { hit: true; data: string | null; error?: never }
  | { hit: true; data?: never; error: string }
  | { hit: false; data?: never; error?: never };

const bodyCache = new Map<number, string | null>();
const failureCache = new Map<number, { error: string; expiresAt: number }>();
const inFlight = new Map<number, Promise<MailBodyLoadResult>>();

function touchBody(messageId: number, html: string | null): void {
  bodyCache.delete(messageId);
  bodyCache.set(messageId, html);
  while (bodyCache.size > BODY_CACHE_LIMIT) {
    bodyCache.delete(bodyCache.keys().next().value as number);
  }
}

function touchFailure(messageId: number, error: string): void {
  failureCache.delete(messageId);
  failureCache.set(messageId, { error, expiresAt: Date.now() + FAILURE_TTL_MS });
  while (failureCache.size > BODY_CACHE_LIMIT) {
    failureCache.delete(failureCache.keys().next().value as number);
  }
}

export function peekMailBody(messageId: number): MailBodyPeekResult {
  if (bodyCache.has(messageId)) {
    const data = bodyCache.get(messageId) ?? null;
    if (hasMailBodyDecodingDamage(data)) {
      bodyCache.delete(messageId);
      return { hit: false };
    }
    touchBody(messageId, data);
    return { hit: true, data };
  }
  const failure = failureCache.get(messageId);
  if (!failure) return { hit: false };
  if (failure.expiresAt <= Date.now()) {
    failureCache.delete(messageId);
    return { hit: false };
  }
  return { hit: true, error: failure.error };
}

export function invalidateMailBody(messageId: number): void {
  bodyCache.delete(messageId);
  failureCache.delete(messageId);
}

export function clearMailBodyCache(): void {
  bodyCache.clear();
  failureCache.clear();
  inFlight.clear();
}

export function loadMailBody(messageId: number): Promise<MailBodyLoadResult> {
  const cached = peekMailBody(messageId);
  if (cached.hit) {
    return Promise.resolve(cached.error ? { ok: false, error: cached.error } : { ok: true, data: cached.data ?? null });
  }
  const pending = inFlight.get(messageId);
  if (pending) return pending;

  const request = window.api.invoke('inbox:getBody', messageId)
    .then((result: unknown): MailBodyLoadResult => {
      const response = result as { success?: boolean; data?: string; error?: string } | null;
      if (!response?.success) {
        const error = response?.error || '正文加载失败';
        touchFailure(messageId, error);
        return { ok: false, error };
      }
      const html = response.data ? sanitizeMailBodyHtml(response.data) : null;
      if (hasMailBodyDecodingDamage(html)) {
        bodyCache.delete(messageId);
        const error = '邮件正文编码异常，请重新打开邮件重试';
        touchFailure(messageId, error);
        return { ok: false, error };
      }
      // A preview may later be replaced by the full HTML from IMAP. Keeping it in the
      // long-lived cache would make the same mail switch between preview and reader layouts.
      if (isProvisionalMailBody(html)) bodyCache.delete(messageId);
      else touchBody(messageId, html);
      failureCache.delete(messageId);
      return { ok: true, data: html };
    })
    .catch((error: unknown): MailBodyLoadResult => {
      const failure = error instanceof Error ? error.message : '正文加载失败';
      touchFailure(messageId, failure);
      return { ok: false, error: failure };
    })
    .finally(() => {
      inFlight.delete(messageId);
    });
  inFlight.set(messageId, request);
  return request;
}
