import { describe, expect, it } from 'vitest';
import { decodeDownloadedTextPart, pickBodyFallbackUid } from '../../src/main/services/inbox-net.service';
import { inlineImageParts, preferredTextPart } from '../../src/main/core/mime-text-part';

describe('inbox body decoding', () => {
  it('keeps UTF-8 Chinese after imapflow has already decoded the part', () => {
    const decoded = decodeDownloadedTextPart({ part: '1', type: 'text/html' }, Buffer.from('<p>你好，客户</p>', 'utf8'));
    expect(decoded.bodyHtml).toBe('<p>你好，客户</p>');
    expect(decoded.bodyHtml).not.toContain('Ã');
    expect(decoded.bodyHtml).not.toContain('ä½');
  });

  it('wraps decoded plain text without re-decoding MIME headers', () => {
    const decoded = decodeDownloadedTextPart({ part: '1', type: 'text/plain' }, Buffer.from('中文正文', 'utf8'));
    expect(decoded.bodyText).toBe('中文正文');
    expect(decoded.bodyHtml).toBe('<pre>中文正文</pre>');
  });

  it('decodes raw legacy charset bytes when imapflow left them unconverted', () => {
    const raw = Buffer.from([0xdd, 0x79, 0x69, 0x20, 0x67, 0xfc, 0x6e, 0x6c, 0x65, 0x72]);
    const decoded = decodeDownloadedTextPart({ part: '1', type: 'text/plain', charset: 'windows-1254' }, raw);
    expect(decoded.bodyText).toBe('İyi günler');
  });

  it('does not double-decode an already converted legacy-charset part', () => {
    const decoded = decodeDownloadedTextPart({
      part: '1', type: 'text/plain', charset: 'windows-1254',
    }, Buffer.from('İyi günler', 'utf8'));
    expect(decoded.bodyText).toBe('İyi günler');
  });
});

describe('legacy body fallback lookup', () => {
  const target = '2026-12-14T11:00:15.000Z';
  it('picks a unique nearby UID when Message-ID subject are both missing', () => {
    expect(pickBodyFallbackUid([
      { uid: 10, date: '2026-12-14T10:59:00.000Z' },
      { uid: 11, date: target },
    ], Date.parse(target))).toBe(11);
  });

  it('uses sender to disambiguate nearby messages', () => {
    expect(pickBodyFallbackUid([
      { uid: 12, date: target, fromEmail: 'a@example.test' },
      { uid: 13, date: target, fromEmail: 'b@example.test' },
    ], Date.parse(target), 'b@example.test')).toBe(13);
  });

  it('refuses two equally near candidates without sender evidence', () => {
    expect(pickBodyFallbackUid([
      { uid: 12, date: target },
      { uid: 13, date: target },
    ], Date.parse(target))).toBeNull();
  });
});

describe('inline image MIME parts', () => {
  it('carries the text part charset from bodyStructure parameters', () => {
    expect(preferredTextPart({
      type: 'multipart/alternative',
      childNodes: [{ part: '2', type: 'text/html', parameters: new Map([['charset', 'windows-1254']]) }],
    })).toEqual({ part: '2', type: 'text/html', size: undefined, charset: 'windows-1254' });
  });

  it('collects cid image leaves and strips angle brackets', () => {
    const parts = inlineImageParts({
      type: 'multipart/related',
      childNodes: [
        { part: '1', type: 'text/html' },
        { part: '2', type: 'image/png', id: '<image001.png@example>', disposition: 'inline' },
        { part: '3', type: 'image/jpeg', disposition: 'attachment' },
      ],
    });
    expect(parts).toEqual([{ part: '2', type: 'image/png', contentId: 'image001.png@example' }]);
  });
});
