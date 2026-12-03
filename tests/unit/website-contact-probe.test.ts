import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  WAIMAO_CONTACT_PROBE_SCRIPT,
  type ContactCaptureSignal,
} from '../../src/shared/website-contact-capture';

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'BODY', 'MAIN', 'SECTION']);

function innerTextOf(root: HTMLElement): string {
  let text = '';
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      text += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    const block = BLOCK_TAGS.has(element.tagName);
    if (block && text && !text.endsWith('\n')) text += '\n';
    element.childNodes.forEach(visit);
    if (block && text && !text.endsWith('\n')) text += '\n';
  };
  visit(root);
  return text;
}

function installInnerText(window: Window): void {
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return innerTextOf(this as HTMLElement);
    },
  });
}

function headingRects(doc: Document): void {
  for (const element of Array.from(doc.querySelectorAll('h1, h2, h3, [role="heading"]'))) {
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 10,
        left: 0,
        right: 400,
        bottom: 40,
        width: 400,
        height: 30,
        x: 0,
        y: 10,
        toJSON: () => ({}),
      }),
    });
  }
}

function runProbe(html: string): ContactCaptureSignal {
  const dom = new JSDOM(html, { url: 'https://waimao.office.163.com/company/list' });
  installInnerText(dom.window);
  headingRects(dom.window.document);
  Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: false });
  const run = new Function(
    'document',
    'location',
    'window',
    'return ' + WAIMAO_CONTACT_PROBE_SCRIPT,
  ) as (document: Document, location: Location, window: Window) => ContactCaptureSignal;
  return run(dom.window.document, dom.window.location, dom.window);
}

function page(company: string, emails: string[]): string {
  return `<!doctype html><html><head><title>${company} - 网易外贸通</title></head>
    <body><h1>${company}</h1>${emails.map(email => `<p>${email}</p>`).join('')}</body></html>`;
}

describe('waimao contact probe script', () => {
  it('returns count, company, and a stable first-three-email signature', () => {
    const signal = runProbe(page('Acme Trading', [
      'alice@acme.example',
      'bob@acme.example',
      'carol@acme.example',
      'dave@acme.example',
    ]));

    expect(signal.company).toBe('Acme Trading');
    expect(signal.count).toBe(4);
    expect(signal.signature).toBe('Acme Trading|4|alice@acme.example,bob@acme.example,carol@acme.example');
  });

  it('keeps the signature identical for the same DOM', () => {
    const html = page('Acme Trading', ['alice@acme.example', 'bob@acme.example']);

    expect(runProbe(html)).toEqual(runProbe(html));
  });

  it('changes the signature when the single-page app swaps companies', () => {
    const first = runProbe(page('Acme Trading', ['alice@acme.example']));
    const second = runProbe(page('Beta Logistics', ['bob@beta.example']));

    expect(second.company).toBe('Beta Logistics');
    expect(second.signature).not.toBe(first.signature);
  });

  it('returns an empty signal when the page cannot be read', () => {
    const brokenDocument = {
      get body(): never {
        throw new Error('body is unavailable');
      },
    };
    const run = new Function(
      'document',
      'location',
      'window',
      'return ' + WAIMAO_CONTACT_PROBE_SCRIPT,
    ) as (document: Document, location: Location, window: Window) => ContactCaptureSignal;

    expect(run(brokenDocument as unknown as Document, {} as Location, {} as Window)).toEqual({
      signature: '',
      count: 0,
      company: '',
    });
  });

  it('returns an empty signal while the page is hidden', () => {
    const dom = new JSDOM(page('Acme Trading', ['alice@acme.example']), {
      url: 'https://waimao.office.163.com/company/list',
    });
    installInnerText(dom.window);
    headingRects(dom.window.document);
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: true });
    const run = new Function(
      'document',
      'location',
      'window',
      'return ' + WAIMAO_CONTACT_PROBE_SCRIPT,
    ) as (document: Document, location: Location, window: Window) => ContactCaptureSignal;

    expect(run(dom.window.document, dom.window.location, dom.window)).toEqual({
      signature: '',
      count: 0,
      company: '',
    });
  });
});
