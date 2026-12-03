// @vitest-environment jsdom
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { WAIMAO_CONTACT_CAPTURE_SCRIPT } from '../../src/shared/website-contact-capture';

interface SkeletonNode {
  tagName: string;
  id: string;
  className: string;
  children: number;
  lines: number;
  emails: number;
}

interface SkeletonEntry {
  element: SkeletonNode;
  ancestors: Array<{ tagName: string; className: string; emails: number }>;
}

interface CaptureResult {
  text: string;
  company: string;
  url: string;
  count: number;
  stats: {
    emailTotal: number;
    containerEmails: number;
    rowCandidates: number;
    blocks: number;
    mode: string;
  };
  skeleton: { truncated: boolean; elements: SkeletonEntry[] } | null;
}

function runCapture(html: string, url = 'https://waimao.office.163.com/contact/list'): CaptureResult {
  const dom = new JSDOM(html, { url });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return (this as HTMLElement).textContent ?? '';
    },
  });
  const run = new Function(
    'document',
    'location',
    'window',
    'return ' + WAIMAO_CONTACT_CAPTURE_SCRIPT,
  ) as (document: Document, location: Location, window: Window) => CaptureResult;
  return run(dom.window.document, dom.window.location, dom.window);
}

describe('website contact capture skeleton', () => {
  it('returns a structure-only skeleton when the page has an email but no contact row', () => {
    const result = runCapture(
      '<!doctype html><html class="orphan-page"><body class="orphan-page">Reach the desk at buyer@example.com<div class="empty-slot"></div></body></html>',
    );

    expect(result.count).toBe(0);
    expect(result.stats.emailTotal).toBeGreaterThan(0);
    expect(result.skeleton).not.toBeNull();

    const skeleton = result.skeleton!;
    expect(skeleton.truncated).toBe(false);
    expect(skeleton.elements.length).toBeGreaterThan(0);
    const first = skeleton.elements[0]!;
    expect(first.element.className).toBe('orphan-page');
    expect(typeof first.element.children).toBe('number');
    expect(first.element.children).toBeGreaterThanOrEqual(1);
    expect(first.element.emails).toBeGreaterThan(0);

    const serialized = JSON.stringify(skeleton);
    for (const field of ['tagName', 'id', 'className', 'children', 'lines', 'emails']) {
      expect(serialized).toContain(`"${field}"`);
    }
    expect(serialized.length).toBeLessThanOrEqual(4000);
    expect(serialized).not.toContain('buyer@example.com');
    expect(serialized).not.toContain('Reach the desk');
  });

  it('returns null skeleton when contacts were captured', () => {
    const result = runCapture(
      '<!doctype html><html><body><div class="contact-row">Daisy Chend<br>Sales Manager<br>daisy@lym.example</div></body></html>',
    );

    expect(result.count).toBeGreaterThan(0);
    expect(result.skeleton).toBeNull();
  });

  it('ignores emails that only exist in head/style', () => {
    const result = runCapture(
      '<!doctype html><html><head><title>Login</title><style>.x::after{content:"a@head.example b@head.example"}</style></head><body><div class="empty-slot"></div></body></html>',
    );

    expect(result.count).toBe(0);
    const elements = result.skeleton?.elements ?? [];
    const headOrStyleEmails = elements.filter(
      entry => (entry.element.tagName === 'head' || entry.element.tagName === 'style') && entry.element.emails > 0,
    );
    expect(headOrStyleEmails).toHaveLength(0);
  });
});
