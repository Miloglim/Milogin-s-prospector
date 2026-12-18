// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMailBodyCache, invalidateMailBody, loadMailBody, peekMailBody } from '../../src/renderer/lib/mail-body-cache';

describe('shared mail body cache', () => {
  const invoke = vi.fn();

  beforeEach(() => {
    clearMailBodyCache();
    invoke.mockReset();
    Object.defineProperty(window, 'api', { configurable: true, value: { invoke } });
  });

  it('deduplicates concurrent loads and reuses the successful body', async () => {
    invoke.mockResolvedValue({ success: true, data: '<p>Full body</p>' });

    const [first, second] = await Promise.all([loadMailBody(11), loadMailBody(11)]);
    const third = await loadMailBody(11);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ ok: true, data: '<p>Full body</p>' });
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(peekMailBody(11)).toEqual({ hit: true, data: '<p>Full body</p>' });
  });

  it('does not pin a provisional preview over a later full body', async () => {
    invoke.mockResolvedValueOnce({ success: true, data: '<div data-prospector-body-source="preview"><p>Preview body</p></div>' });
    invoke.mockResolvedValueOnce({ success: true, data: '<html><body><p>Full formatted body</p></body></html>' });

    await loadMailBody(15);
    expect(peekMailBody(15)).toEqual({ hit: false });
    expect(await loadMailBody(15)).toMatchObject({ ok: true, data: expect.stringContaining('Full formatted body') });
  });

  it('caches a missing body until an explicit retry', async () => {
    invoke.mockResolvedValueOnce({ success: false, error: '邮件正文为空' });

    expect(await loadMailBody(12)).toEqual({ ok: false, error: '邮件正文为空' });
    expect(await loadMailBody(12)).toEqual({ ok: false, error: '邮件正文为空' });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(peekMailBody(12)).toEqual({ hit: true, error: '邮件正文为空' });

    invalidateMailBody(12);
    invoke.mockResolvedValueOnce({ success: true, data: '<p>Recovered</p>' });

    expect(await loadMailBody(12)).toEqual({ ok: true, data: '<p>Recovered</p>' });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('drops a cached body that was decoded with replacement characters', async () => {
    invoke.mockResolvedValueOnce({ success: true, data: '\uFFFD٥\uFFFD杙\uFFFDZ\uFFFD\uFFFDiz\uFFFD\uFFFD' });
    expect(await loadMailBody(13)).toEqual({ ok: false, error: '邮件正文编码异常，请重新打开邮件重试' });
    expect(peekMailBody(13)).toEqual({ hit: true, error: '邮件正文编码异常，请重新打开邮件重试' });
    invalidateMailBody(13);
    invoke.mockResolvedValueOnce({ success: true, data: '<p>Recovered body</p>' });
    expect(await loadMailBody(13)).toEqual({ ok: true, data: '<p>Recovered body</p>' });
  });

  it('does not discard a large body for a handful of isolated replacement characters', async () => {
    const large = `${'\uFFFD'.repeat(8)}${'<p>legitimate body</p>'.repeat(400)}`;
    invoke.mockResolvedValueOnce({ success: true, data: large });
    expect(await loadMailBody(14)).toMatchObject({ ok: true });
  });
});
