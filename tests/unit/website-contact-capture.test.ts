import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { parseContacts } from '../../src/shared/contact-parser';
import {
  CONTACT_CAPTURE_NOISE_LINES,
  WAIMAO_CONTACT_CAPTURE_SCRIPT,
  WAIMAO_CONTACT_PROBE_SCRIPT,
  isCaptureAllowedHost,
  isCaptureNoiseLine,
  isCaptureUrlLine,
  isEmailLine,
  normalizeCaptureText,
  type CapturedContactList,
} from '../../src/shared/website-contact-capture';

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'LI',
  'UL',
  'OL',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'NAV',
  'MAIN',
  'H1',
  'H2',
  'H3',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TD',
  'TH',
]);

function innerTextOf(root: HTMLElement): string {
  let text = '';
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      text += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    const tag = element.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') return;
    if (tag === 'BR') {
      text += '\n';
      return;
    }
    const block = BLOCK_TAGS.has(tag);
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

interface HeadingRectSpec {
  top: number;
  width?: number;
  height?: number;
}

function installHeadingRects(doc: Document, overrides: Record<string, HeadingRectSpec> = {}): void {
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, [role="heading"]'));
  headings.forEach((element, index) => {
    const text = (element.textContent ?? '').trim();
    const spec = overrides[text] ?? { top: 100 + index * 10 };
    const width = spec.width ?? 400;
    const height = spec.height ?? 30;
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: spec.top,
        left: 0,
        right: width,
        bottom: spec.top + height,
        width,
        height,
        x: 0,
        y: spec.top,
        toJSON: () => ({}),
      }),
    });
  });
}

function runCapture(
  html: string,
  url = 'https://waimao.office.163.com/contact/list',
  headingRects: Record<string, HeadingRectSpec> = {},
): CapturedContactList {
  const doc = new JSDOM(html, { url });
  installInnerText(doc.window);
  installHeadingRects(doc.window.document, headingRects);
  Object.defineProperty(doc.window.document, 'hidden', { configurable: true, value: false });
  const run = new Function(
    'document',
    'location',
    'window',
    'return ' + WAIMAO_CONTACT_CAPTURE_SCRIPT,
  ) as (
    document: Document,
    location: Location,
    window: Window,
  ) => CapturedContactList;
  return run(doc.window.document, doc.window.location, doc.window);
}

function runProbe(
  html: string,
  url = 'https://waimao.office.163.com/company/list',
  headingRects: Record<string, HeadingRectSpec> = {},
): { signature: string; count: number; company: string } {
  const doc = new JSDOM(html, { url });
  installInnerText(doc.window);
  installHeadingRects(doc.window.document, headingRects);
  Object.defineProperty(doc.window.document, 'hidden', { configurable: true, value: false });
  const run = new Function(
    'document',
    'location',
    'window',
    'return ' + WAIMAO_CONTACT_PROBE_SCRIPT,
  ) as (
    document: Document,
    location: Location,
    window: Window,
  ) => { signature: string; count: number; company: string };
  return run(doc.window.document, doc.window.location, doc.window);
}

function contactRow(name: string, title: string, email: string, phone: string, tag: string): string {
  return [
    '<div class="contact-row">',
    `${name}<br>`,
    `${title}<br>`,
    `${email}<br>`,
    `${phone}<br>`,
    '<button type="button">深挖联系人</button><br>',
    `${tag}`,
    '</div>',
  ].join('');
}

const CONTACT_ROWS = [
  contactRow('Daisy Chend', 'Sales Manager', 'daisy@lym.example', '+52 55 1234 5678', 'WCA'),
  contactRow('Carlos Ruiz', 'Operations Director', 'carlos@lym.example', '+52 55 8765 4321', '采购'),
  contactRow('Mei Lin', 'Ocean Freight Buyer', 'mei@lym.example', '+86 138 0000 0000', 'VIP'),
];

function realisticContactRow(name: string, title: string, email: string, tag: string): string {
  return [
    '<div class="contact-row">',
    `<div class="cell"><span>${name}</span><div>${title}</div></div>`,
    `<div class="cell"><span>${email}</span></div>`,
    `<div class="cell"><span>${tag}</span><div><button type="button">深挖联系人</button></div></div>`,
    '</div>',
  ].join('');
}

const REALISTIC_CONTACT_ROWS = [
  realisticContactRow('Daisy Chend', 'Sales Manager', 'daisy@lym.example', '大数据挖掘'),
  realisticContactRow('Carlos Ruiz', 'Operations Director', 'carlos@lym.example', '采购线索'),
  realisticContactRow('Mei Lin', 'Ocean Freight Buyer', 'mei@lym.example', 'WCA'),
];

function tableContactRow(name: string, title: string, email: string, tag: string): string {
  return [
    '<tr>',
    `<td>${name}</td>`,
    `<td>${title}</td>`,
    `<td><a>${email}</a></td>`,
    `<td>${tag}</td>`,
    '</tr>',
  ].join('');
}

const TABLE_CONTACT_ROWS = [
  tableContactRow('Daisy Chend', 'Sales Manager', 'daisy@lym.example', '大数据挖掘'),
  tableContactRow('Carlos Ruiz', 'Operations Director', 'carlos@lym.example', '采购线索'),
  tableContactRow('Mei Lin', 'Ocean Freight Buyer', 'mei@lym.example', 'WCA'),
];

function mailtoContactRow(name: string, title: string, email: string, tag: string): string {
  return [
    '<div class="contact-row">',
    `<div class="cell"><span>${name}</span><div>${title}</div></div>`,
    `<div class="cell"><a href="mailto:${email}">${email}</a></div>`,
    `<div class="cell"><span>${tag}</span></div>`,
    '</div>',
  ].join('');
}

const MAILTO_CONTACT_ROWS = [
  mailtoContactRow('Daisy Chend', 'Sales Manager', 'daisy@lym.example', '大数据挖掘'),
  mailtoContactRow('Carlos Ruiz', 'Operations Director', 'carlos@lym.example', '采购线索'),
];

function detailPanelRow(name: string, title: string, email: string, tag: string): string {
  return [
    '<div class="contact-row">',
    `<div class="identity"><span>${name}</span><div>${title}</div></div>`,
    `<div class="mail"><span>${email}</span></div>`,
    `<div class="source"><span>${tag}</span></div>`,
    '</div>',
  ].join('');
}

const DETAIL_PANEL_ROWS = [
  detailPanelRow('Daisy Chend', 'Sales Manager', 'daisy@lym.example', '社交网站'),
  detailPanelRow('Carlos Ruiz', 'Operations Director', 'carlos@lym.example', '社交网站'),
];

describe('website contact capture', () => {
  it('captures contact rows from a Waimao-like list and parses back into contacts', () => {
    const html = `<!doctype html>
      <body>
        <nav class="side-nav">
          <div>AI</div>
          <div>sales@nav.example</div>
        </nav>
        <h1>LYM LOGISTICA</h1>
        <div class="contact-list">${CONTACT_ROWS.join('')}</div>
        <div class="outside-card">Outside Person<br>outside@example.com</div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(CONTACT_ROWS.length);
    expect(result.url).toBe('https://waimao.office.163.com/contact/list');
    expect(result.company).toBe('LYM LOGISTICA');
    expect(parsed).toHaveLength(CONTACT_ROWS.length);
    expect(parsed[0]).toMatchObject({
      name: 'Daisy Chend',
      title: 'Sales Manager',
      email: 'daisy@lym.example',
      phone: '+52 55 1234 5678',
      tag: 'WCA',
    });
    expect(parsed[1]).toMatchObject({
      name: 'Carlos Ruiz',
      title: 'Operations Director',
      email: 'carlos@lym.example',
      phone: '+52 55 8765 4321',
      tag: '采购',
    });
    expect(parsed[2]).toMatchObject({
      name: 'Mei Lin',
      title: 'Ocean Freight Buyer',
      email: 'mei@lym.example',
      phone: '+86 138 0000 0000',
      tag: 'VIP',
    });
    expect(result.text).not.toContain('深挖联系人');
    expect(result.text).not.toContain('sales@nav.example');
    expect(result.text).not.toContain('outside@example.com');
  });

  it('returns an empty capture when the page contains no email address', () => {
    const html = `<!doctype html>
      <body>
        <main>
          <h1>NO CONTACTS LTD</h1>
          <div class="contact-list">
            <div class="contact-row">Daisy Chend<br>Sales Manager</div>
          </div>
        </main>
      </body>`;

    const result = runCapture(html);

    expect(result.count).toBe(0);
    expect(result.text).toBe('');
  });

  it('expands a nested email span upward to the real contact row', () => {
    const html = `<!doctype html>
      <body>
        <nav class="side-nav"><div>AI</div><div>sales@nav.example</div></nav>
        <h1>LYM LOGISTICA</h1>
        <div class="contact-list">${REALISTIC_CONTACT_ROWS.join('')}</div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(REALISTIC_CONTACT_ROWS.length);
    expect(result.company).toBe('LYM LOGISTICA');
    expect(parsed).toHaveLength(REALISTIC_CONTACT_ROWS.length);
    expect(parsed[0]).toMatchObject({
      name: 'Daisy Chend',
      title: 'Sales Manager',
      email: 'daisy@lym.example',
      tag: '大数据挖掘',
    });
    expect(parsed.map(contact => contact.tag)).toEqual(['大数据挖掘', '采购线索', 'WCA']);
    expect(result.text).not.toContain('深挖联系人');
    expect(result.text).not.toContain('sales@nav.example');
  });

  it('expands a table cell email anchor upward to the table row', () => {
    const html = `<!doctype html>
      <body>
        <h1>LYM LOGISTICA</h1>
        <div class="contact-list">
          <table><tbody>${TABLE_CONTACT_ROWS.join('')}</tbody></table>
        </div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(TABLE_CONTACT_ROWS.length);
    expect(result.company).toBe('LYM LOGISTICA');
    expect(parsed).toHaveLength(TABLE_CONTACT_ROWS.length);
    expect(parsed[0]).toMatchObject({
      name: 'Daisy Chend',
      title: 'Sales Manager',
      email: 'daisy@lym.example',
      tag: '大数据挖掘',
    });
    expect(parsed.map(contact => contact.email)).toEqual([
      'daisy@lym.example',
      'carlos@lym.example',
      'mei@lym.example',
    ]);
  });

  it('keeps mailto anchor text as the row email', () => {
    const html = `<!doctype html>
      <body>
        <div class="contact-list">${MAILTO_CONTACT_ROWS.join('')}</div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(MAILTO_CONTACT_ROWS.length);
    expect(parsed).toHaveLength(MAILTO_CONTACT_ROWS.length);
    expect(parsed.map(contact => contact.email)).toEqual([
      'daisy@lym.example',
      'carlos@lym.example',
    ]);
    expect(parsed.map(contact => contact.tag)).toEqual(['大数据挖掘', '采购线索']);
  });

  it('falls back to blank-line paragraph blocks when row extraction yields nothing', () => {
    const html = `<!doctype html>
      <body>
        <div class="contact-list">
          <div class="contact-row">Daisy Chend<br>Sales Manager<br><span>daisy@lym.example</span><br>alt.daisy@lym.example<br>大数据挖掘</div>
          <div>&nbsp;</div>
          <div class="contact-row">Carlos Ruiz<br>Operations Director<br><span>carlos@lym.example</span><br>alt.carlos@lym.example<br>采购线索</div>
        </div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(2);
    expect(parsed).toHaveLength(2);
    expect(parsed.map(contact => contact.name)).toEqual(['Daisy Chend', 'Carlos Ruiz']);
    expect(parsed.map(contact => contact.tag)).toEqual(['大数据挖掘', '采购线索']);
  });

  it('does not turn an email in the left navigation into a contact row', () => {
    const html = `<!doctype html>
      <body>
        <nav class="side-nav">
          <div>导航联系人<br>nav.owner@example.com</div>
          <div>一键营销</div>
        </nav>
        <h1>LYM LOGISTICA</h1>
        <div class="contact-list">${CONTACT_ROWS.join('')}</div>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(3);
    expect(parsed.map(contact => contact.email)).toEqual([
      'daisy@lym.example',
      'carlos@lym.example',
      'mei@lym.example',
    ]);
    expect(result.text).not.toContain('nav.owner@example.com');
    expect(result.text).not.toContain('导航联系人');
  });

  it('captures contact rows inside a detail aside panel', () => {
    const html = `<!doctype html>
      <body>
        <header class="app-header"><div>support@waimao.example</div></header>
        <main>
          <h1>LYM LOGISTICA</h1>
          <aside class="detail-panel">
            <div class="panel-head">联系人 6</div>
            ${DETAIL_PANEL_ROWS.join('')}
          </aside>
        </main>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(2);
    expect(result.stats.mode).toBe('rows');
    expect(result.stats.rowCandidates).toBe(2);
    expect(result.stats.emailTotal).toBe(3);
    expect(result.stats.containerEmails).toBe(2);
    expect(result.stats.blocks).toBe(2);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      name: 'Daisy Chend',
      title: 'Sales Manager',
      email: 'daisy@lym.example',
      tag: '社交网站',
    });
    expect(parsed[1]).toMatchObject({
      name: 'Carlos Ruiz',
      title: 'Operations Director',
      email: 'carlos@lym.example',
      tag: '社交网站',
    });
  });

  it('falls back to an email line window when rows share no row element', () => {
    const html = `<!doctype html>
      <body>
        <main>
          <h1>LYM LOGISTICA</h1>
          <div class="detail-panel">
            <p>Daisy Chend</p>
            <p>Sales Manager</p>
            <p>daisy@lym.example</p>
            <p>社交网站</p>
            <p>Carlos Ruiz</p>
            <p>Operations Director</p>
            <p>carlos@lym.example</p>
            <p>社交网站</p>
          </div>
        </main>
      </body>`;

    const result = runCapture(html);
    const parsed = parseContacts(result.text);

    expect(result.count).toBe(2);
    expect(result.stats.mode).toBe('line-window');
    expect(result.stats.rowCandidates).toBe(2);
    expect(result.stats.emailTotal).toBe(2);
    expect(result.stats.containerEmails).toBe(2);
    expect(result.stats.blocks).toBe(2);
    expect(parsed).toHaveLength(2);
    expect(parsed.map(contact => contact.name)).toEqual(['Daisy Chend', 'Carlos Ruiz']);
    expect(parsed.map(contact => contact.email)).toEqual([
      'daisy@lym.example',
      'carlos@lym.example',
    ]);
    expect(parsed.map(contact => contact.tag)).toEqual(['社交网站', '社交网站']);
  });

  it('allows only the Waimao host and its fixed 163.com variants', () => {
    expect(isCaptureAllowedHost('waimao.office.163.com')).toBe(true);
    expect(isCaptureAllowedHost('sales.waimao.office.163.com')).toBe(true);
    expect(isCaptureAllowedHost('waimao.163.com')).toBe(true);
    expect(isCaptureAllowedHost('waimao.office.163.com.evil.com')).toBe(false);
    expect(isCaptureAllowedHost('evil-waimao.163.com')).toBe(false);
    expect(isCaptureAllowedHost('example.com')).toBe(false);
  });

  it('reads the Waimao CSS-module company name span before any heading', () => {
    const companyName = 'MIXAIR GROUP FREIGHT FORWARDER E LOGÍSTICA E CONSULTORIA';
    const html = `<!doctype html>
      <body>
        <h2>全球搜索</h2>
        <div class="companyDetail-module--header">
          <div class="companyDetail-module--actions">
            <button>一键裂变</button><button>录入线索</button>
          </div>
          <span class="companyDetail-module--name--Q6eEV">MIXAIR GROUP FREIGHT FORWARDER E<br>LOGÍSTICA E CONSULTORIA</span>
        </div>
        <div class="contact-list">${DETAIL_PANEL_ROWS.join('')}</div>
      </body>`;

    const result = runCapture(html, undefined, {
      '全球搜索': { top: 10, width: 300, height: 24 },
    });
    const probe = runProbe(html, undefined, {
      '全球搜索': { top: 10, width: 300, height: 24 },
    });

    expect(result.company).toBe(companyName);
    expect(result.company).not.toContain('一键裂变');
    expect(result.company).not.toContain('录入线索');
    expect(result.company).not.toContain('\n');
    expect(probe.company).toBe(result.company);
    expect(result.count).toBe(2);
  });

  it('picks the topmost company heading instead of the section closest to the list', () => {
    const companyName = 'MIXAIR GROUP FREIGHT FORWARDER E LOGÍSTICA E CONSULTORIA';
    const html = `<!doctype html>
      <body>
        <div class="detail-panel">
          <div class="company-head"><h1>${companyName}</h1></div>
          <dl class="company-meta">
            <dt>国家地区</dt><dd>巴西</dd>
            <dt>所属行业</dt><dd>货运代理</dd>
            <dt>主营产品</dt><dd>海运、空运</dd>
          </dl>
          <section class="website-images"><h2>网站相关图片</h2></section>
          <section class="products"><h3>相关产品</h3></section>
          <section class="contacts">
            <h3>联系人</h3>
            <div class="contact-list">${DETAIL_PANEL_ROWS.join('')}</div>
          </section>
        </div>
      </body>`;

    const result = runCapture(html, undefined, {
      [companyName]: { top: 80, width: 600, height: 40 },
      '网站相关图片': { top: 520, width: 300, height: 24 },
      '相关产品': { top: 640, width: 300, height: 24 },
      '联系人': { top: 760, width: 300, height: 24 },
    });

    expect(result.company).toBe(companyName);
    expect(result.count).toBe(2);
  });

  it('leaves the company empty when only a generic section heading exists', () => {
    const html = `<!doctype html>
      <body>
        <div class="detail-panel">
          <h3>相关产品</h3>
          <div class="contact-list">${DETAIL_PANEL_ROWS[0]}</div>
        </div>
      </body>`;

    const result = runCapture(html, undefined, {
      '相关产品': { top: 640, width: 300, height: 24 },
    });

    expect(result.company).toBe('');
    expect(result.count).toBe(1);
  });

  it('derives the company from document.title after stripping site words', () => {
    const html = `<!doctype html>
      <html>
        <head><title>MIXAIR GROUP - 网易外贸通</title></head>
        <body>
          <div class="contact-list">${DETAIL_PANEL_ROWS[0]}</div>
        </body>
      </html>`;

    const result = runCapture(html);

    // 只保留标题中站点词所在段之外的主段，避免把“网易外贸通”带进公司名。
    expect(result.company).toBe('MIXAIR GROUP');
    expect(result.count).toBe(1);
  });

  it('exposes text helpers used by the capture contract', () => {
    expect(normalizeCaptureText('A\r\nB\u00a0C')).toBe('A\nB C');
    expect(isEmailLine('daisy@example.com')).toBe(true);
    expect(isEmailLine('Sales Manager')).toBe(false);
    expect(isCaptureNoiseLine('ICON')).toBe(true);
    for (const noise of CONTACT_CAPTURE_NOISE_LINES) {
      expect(isCaptureNoiseLine(noise.toUpperCase())).toBe(true);
    }
    expect(isCaptureNoiseLine('采购')).toBe(false);
    expect(isCaptureUrlLine('https://example.com/about')).toBe(true);
    expect(isCaptureUrlLine('linkedin.com/in/mei')).toBe(true);
    expect(isCaptureUrlLine('mei@example.com')).toBe(false);
  });
});
