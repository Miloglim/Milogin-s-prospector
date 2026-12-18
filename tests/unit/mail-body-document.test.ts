import { describe, expect, it } from 'vitest';
import { buildMailBodyDocument, normalizeMailBodyHtml, sanitizeMailBodyHtml } from '../../src/renderer/lib/mail-body-document';

describe('mail body document', () => {
  it('wraps a fragment with compact spacing styles', () => {
    const doc = buildMailBodyDocument('<p>Hello</p>')!;
    expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(doc).toContain('line-height:1.55');
    expect(doc).toContain('<body><p>Hello</p></body>');
  });

  it('injects styles into an existing document instead of nesting it', () => {
    const doc = buildMailBodyDocument('<html><head><title>x</title></head><body><p>Hi</p></body></html>')!;
    expect(doc.match(/<html/g)).toHaveLength(1);
    expect(doc.indexOf('<style>')).toBeGreaterThan(doc.indexOf('<head>'));
    expect(doc.indexOf('<style>')).toBeLessThan(doc.indexOf('</head>'));
    expect(doc).not.toContain('<body><p>Hi</p></body></html></html>');
  });

  it('collapses blank-line runs but keeps paragraph breaks', () => {
    expect(normalizeMailBodyHtml('a<br><br><br><br>b')).toBe('a<br><br>b');
    expect(normalizeMailBodyHtml('a<br>b')).toBe('a<br>b');
  });

  it('keeps normal inline images and omits only the oversized tail', () => {
    const small = `<img src="data:image/png;base64,${'A'.repeat(1_000)}">`;
    expect(sanitizeMailBodyHtml(small)).toBe(small);

    const image = `<img src="data:image/png;base64,${'A'.repeat(5_000_000)}">`;
    const raw = `<html><body>${image}${image}${image}<p>Readable text</p></body></html>`;
    const cleaned = sanitizeMailBodyHtml(raw);
    expect(cleaned).toContain('已省略 1 张内嵌图片');
    expect(cleaned).toContain('<p>Readable text</p>');
    expect(cleaned.length).toBeLessThan(raw.length);
  });
});
