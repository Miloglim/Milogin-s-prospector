export interface CapturedContactList {
  /** One block per contact, separated by one blank line. */
  text: string;
  /** Best-effort company title for the current list page. */
  company: string;
  url: string;
  count: number;
  /** Diagnostics from the injected script; absent only on legacy normalized payloads. */
  stats?: ContactCaptureStats;
}

export interface ContactCaptureStats {
  emailTotal: number;      // 全文档邮箱数
  containerEmails: number; // 选中容器内邮箱数
  rowCandidates: number;   // 行策略找到的候选行数
  blocks: number;          // 最终条数
  mode: 'rows' | 'line-window' | 'paragraphs' | 'none';
}

export interface ContactCaptureSignal {
  signature: string;
  count: number;
  company: string;
}

export const CAPTURE_SITE_IDS: readonly string[] = ['waimao'];

const WAIMAO_CAPTURE_HOST = 'waimao.office.163.com';
const NETEASE_APEX = '163.com';
const WAIMAO_HOST_LABEL = 'waimao';
const TRAILING_DOT = /\.$/;

/** Waimao is the only capture surface. Keep the allowlist literal, not suffix-only. */
export function isCaptureAllowedHost(host: string): boolean {
  const normalized = String(host ?? '').trim().toLowerCase().replace(TRAILING_DOT, '');
  if (!normalized) return false;
  if (normalized === WAIMAO_CAPTURE_HOST || normalized.endsWith(`.${WAIMAO_CAPTURE_HOST}`)) {
    return true;
  }
  return normalized.endsWith(`.${NETEASE_APEX}`)
    && normalized.split('.').includes(WAIMAO_HOST_LABEL);
}

const EMAIL_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const URL_ONLY_LINE = /^(https?:\/\/|www\.)\S+$/i;
const BARE_DOMAIN_LINE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;

export const CONTACT_CAPTURE_NOISE_LINES = [
  'icon',
  'ai',
  '深挖联系人',
  '一键营销',
  '隐藏公共邮箱地址',
] as const;

export function normalizeCaptureText(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ');
}

export function isEmailLine(line: string): boolean {
  return EMAIL_TEXT.test(line);
}

export function isCaptureNoiseLine(line: string): boolean {
  const lowered = line.trim().toLowerCase();
  return CONTACT_CAPTURE_NOISE_LINES.some(noise => noise === lowered);
}

export function isCaptureUrlLine(line: string): boolean {
  if (line.includes('@')) return false;
  return URL_ONLY_LINE.test(line) || BARE_DOMAIN_LINE.test(line);
}

/**
 * Shared page-side helpers for the probe and the full capture.
 *
 * Plain ES5 on purpose: it is interpolated into scripts that run inside a third-party
 * page. Keeping findCompany here means both scripts use exactly one company rule.
 */
const WAIMAO_PAGE_HELPERS_SCRIPT = String.raw`
  var EMAIL_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  var URL_ONLY_LINE = /^(https?:\/\/|www\.)\S+$/i;
  var BARE_DOMAIN_LINE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;
  var MIN_COMPANY_LENGTH = 2;
  var MAX_COMPANY_LENGTH = 80;
  var BLOCK_TAG_NAMES = { SCRIPT: true, STYLE: true, TEMPLATE: true, NOSCRIPT: true, HEAD: true, TITLE: true, SVG: true };
  // Only true page navigation is excluded; detail panels commonly live in aside/header/footer.
  var CHROME_TAG_NAMES = { NAV: true };
  var GENERIC_SECTION_LABELS = ['相关产品', '联系人', '公司信息', '联系方式', '主营产品', '企业信息', '网站相关图片', '搜索结果', '全球搜索', '数据获客', '客户线索整理', '海关数据', '市场洞察'];
  var TITLE_SITE_WORDS = ['网易', '外贸通', '登录', 'waimao'];

  function normalizeText(value) {
    return String(value == null ? '' : value)
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ');
  }

  function elementText(element) {
    if (!element) return '';
    var text = typeof element.innerText === 'string' ? element.innerText : '';
    if (!text) text = element.textContent || '';
    return normalizeText(text);
  }

  function isBlockedTag(element) {
    var tag = element && element.tagName ? element.tagName.toUpperCase() : '';
    return !!BLOCK_TAG_NAMES[tag];
  }

  function isUrlLine(line) {
    if (line.indexOf('@') !== -1) return false;
    return URL_ONLY_LINE.test(line) || BARE_DOMAIN_LINE.test(line);
  }

  function isPhoneLine(line) {
    return /^\+\d[\d\s\-().]*$/.test(line);
  }

  function isChromeRegion(element) {
    var node = element;
    while (node && node !== document.body) {
      var tag = node.tagName ? node.tagName.toUpperCase() : '';
      if (CHROME_TAG_NAMES[tag]) return true;
      if (node.getAttribute) {
        var role = node.getAttribute('role');
        if (role === 'navigation') return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  function isPureNumberText(value) {
    return /^[\d\s.,+\-()]+$/.test(value);
  }

  function isGenericSectionLabel(value) {
    var compact = value.replace(/\s+/g, '');
    for (var index = 0; index < GENERIC_SECTION_LABELS.length; index += 1) {
      if (compact === GENERIC_SECTION_LABELS[index]) return true;
    }
    return false;
  }

  function containsTitleSiteWord(value) {
    var lowered = value.toLowerCase();
    for (var index = 0; index < TITLE_SITE_WORDS.length; index += 1) {
      if (lowered.indexOf(TITLE_SITE_WORDS[index].toLowerCase()) !== -1) return true;
    }
    return false;
  }

  function latinLetterCount(value) {
    var matches = value.match(/[A-Za-z]/g);
    return matches ? matches.length : 0;
  }

  function headingFontSize(element) {
    try {
      if (!window.getComputedStyle) return 0;
      var size = parseFloat(window.getComputedStyle(element).fontSize);
      return isFinite(size) ? size : 0;
    } catch (error) {
      return 0;
    }
  }

  function headingBounds(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    try {
      return element.getBoundingClientRect() || null;
    } catch (error) {
      return null;
    }
  }

  function cleanCompany(value) {
    var text = normalizeText(value).replace(/\s+/g, ' ').trim();
    if (text.length < MIN_COMPANY_LENGTH || text.length > MAX_COMPANY_LENGTH) return '';
    if (EMAIL_TEXT.test(text) || isUrlLine(text)) return '';
    if (/(?:https?:\/\/|www\.)/i.test(text)) return '';
    if (isPhoneLine(text) || isPureNumberText(text)) return '';
    return text;
  }

  function stripTitleSiteWords(value) {
    var parts = value.split(/\s*[-|–—·|_]\s*/);
    var kept = [];
    for (var index = 0; index < parts.length; index += 1) {
      var part = parts[index].replace(/网易|外贸通|登录|waimao/gi, '').replace(/\s+/g, ' ').trim();
      if (!part) continue;
      kept.push(part);
    }
    var text = kept.join(' ').trim();
    text = text.replace(/^[-|–—·|_\s]+/, '').replace(/[-|–—·|_\s]+$/, '');
    return text;
  }

  function companyFromTitle() {
    var raw = normalizeText(document.title || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    var text = stripTitleSiteWords(raw);
    if (text.length < 3 || text.length > MAX_COMPANY_LENGTH) return '';
    if (containsTitleSiteWord(text)) return '';
    if (latinLetterCount(text) < 2) return '';
    if (EMAIL_TEXT.test(text) || isUrlLine(text)) return '';
    if (/(?:https?:\/\/|www\.)/i.test(text)) return '';
    return text;
  }

  function findCompany() {
    // Highest priority: Waimao's CSS-module company name span, e.g. companyDetail-module--name--Q6eEV.
    // Read textContent (not innerText) to avoid soft line-break \n; turn <br> into a space so
    // adjacent words do not glue, then let cleanCompany fold whitespace and validate.
    var nameNodes = document.querySelectorAll('span[class*="companyDetail"][class*="name"]');
    for (var nameIndex = 0; nameIndex < nameNodes.length; nameIndex += 1) {
      var nameClone = nameNodes[nameIndex].cloneNode(true);
      var nameBreaks = nameClone.getElementsByTagName('br');
      while (nameBreaks.length) {
        nameBreaks[0].parentNode.replaceChild(document.createTextNode(' '), nameBreaks[0]);
      }
      var nameText = cleanCompany(nameClone.textContent || '');
      if (nameText) return nameText;
    }
    var headings = document.querySelectorAll('h1, h2, h3, [role="heading"]');
    var best = null;
    for (var index = 0; index < headings.length; index += 1) {
      var heading = headings[index];
      if (isBlockedTag(heading) || isChromeRegion(heading)) continue;
      var rect = headingBounds(heading);
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      var text = cleanCompany(elementText(heading));
      if (!text || isGenericSectionLabel(text)) continue;
      var fontSize = headingFontSize(heading);
      if (!best || rect.top < best.top || (rect.top === best.top && fontSize > best.fontSize)) {
        best = { text: text, top: rect.top, fontSize: fontSize };
      }
    }
    if (best) return best.text;
    return companyFromTitle();
  }
`;

/**
 * Self-contained expression for webContents.executeJavaScript(script, true).
 *
 * Keep this as plain ES5 JavaScript: it runs inside a third-party page before any
 * Prospector module exists there. It reads innerText only and never mutates the DOM.
 */
export const WAIMAO_CONTACT_CAPTURE_SCRIPT = String.raw`(function () {
  'use strict';

${WAIMAO_PAGE_HELPERS_SCRIPT}
  var EMAIL_ALL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  var NOISE_LINES = ['icon', 'ai', '深挖联系人', '一键营销', '隐藏公共邮箱地址'];
  var ROW_MAX_CHARS = 400;
  var CONTACT_SEPARATOR = '\n\n';

  function currentUrl() {
    return location && typeof location.href === 'string' ? location.href : '';
  }

  function emailCount(text) {
    var matches = text.match(EMAIL_ALL);
    return matches ? matches.length : 0;
  }

  function isNoiseLine(line) {
    var lowered = line.toLowerCase();
    for (var index = 0; index < NOISE_LINES.length; index += 1) {
      if (lowered === NOISE_LINES[index]) return true;
    }
    return false;
  }

  function isNameLine(line) {
    return !EMAIL_TEXT.test(line)
      && !isPhoneLine(line)
      && !isUrlLine(line)
      && /[A-Za-z\u00c0-\u024f\u4e00-\u9fff]/.test(line);
  }

  function depthOf(element) {
    var depth = 0;
    var node = element;
    while (node && node.parentElement) {
      depth += 1;
      node = node.parentElement;
    }
    return depth;
  }

  function findListContainer() {
    var root = document.body || document.documentElement;
    if (!root) return null;
    var elements = root.querySelectorAll('*');
    var best = null;
    for (var index = 0; index < elements.length; index += 1) {
      var element = elements[index];
      if (isBlockedTag(element)) continue;
      var count = emailCount(elementText(element));
      if (count <= 0) continue;
      var depth = depthOf(element);
      if (!best || count > best.count || (count === best.count && depth > best.depth)) {
        best = { element: element, count: count, depth: depth };
      }
    }
    return best ? best.element : null;
  }

  function hasEmailDescendant(element) {
    var descendants = element.querySelectorAll('*');
    for (var index = 0; index < descendants.length; index += 1) {
      var descendant = descendants[index];
      if (isBlockedTag(descendant)) continue;
      if (emailCount(elementText(descendant)) > 0) return true;
    }
    return false;
  }

  function rowRootForAnchor(anchor) {
    var row = anchor;
    var parent = row.parentElement;
    while (parent) {
      var tag = parent.tagName ? parent.tagName.toUpperCase() : '';
      if (tag === 'HTML' || tag === 'BODY') break;
      if (isChromeRegion(parent)) break;
      var text = elementText(parent);
      if (emailCount(text) !== 1) break;
      if (text.length > ROW_MAX_CHARS) break;
      row = parent;
      parent = row.parentElement;
    }
    return row;
  }

  function addRow(rows, candidate) {
    for (var index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index] === candidate) return;
      if (candidate.contains(rows[index])) {
        rows.splice(index, 1);
        continue;
      }
      if (rows[index].contains(candidate)) return;
    }
    rows.push(candidate);
  }

  function findRows(container) {
    var elements = [container];
    var descendants = container.querySelectorAll('*');
    for (var index = 0; index < descendants.length; index += 1) {
      elements.push(descendants[index]);
    }

    var rows = [];
    for (var rowIndex = 0; rowIndex < elements.length; rowIndex += 1) {
      var element = elements[rowIndex];
      if (isBlockedTag(element) || isChromeRegion(element)) continue;
      if (emailCount(elementText(element)) <= 0) continue;
      if (hasEmailDescendant(element)) continue;
      addRow(rows, rowRootForAnchor(element));
    }
    return rows;
  }

  function contactLines(element) {
    var sourceLines = elementText(element).split('\n');
    var lines = [];
    for (var index = 0; index < sourceLines.length; index += 1) {
      var line = sourceLines[index].trim();
      if (!line) continue;
      if (isNoiseLine(line) || isUrlLine(line)) continue;
      lines.push(line);
    }
    return lines;
  }

  function hasNameBeforeEmail(lines, emailIndex) {
    for (var index = 0; index < emailIndex; index += 1) {
      if (isNameLine(lines[index])) return true;
    }
    return false;
  }

  function contactBlock(element) {
    var lines = contactLines(element);
    var emailIndex = -1;
    for (var index = 0; index < lines.length; index += 1) {
      if (EMAIL_TEXT.test(lines[index])) {
        emailIndex = index;
        break;
      }
    }
    if (emailIndex === -1 || !hasNameBeforeEmail(lines, emailIndex)) return '';
    return lines.join('\n');
  }

  function fallbackBlocks(container) {
    if (!container || emailCount(elementText(container)) <= 0) return [];
    var segments = elementText(container).split(/\n\s*\n/);
    var blocks = [];
    for (var segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      var sourceLines = segments[segmentIndex].split('\n');
      var lines = [];
      for (var lineIndex = 0; lineIndex < sourceLines.length; lineIndex += 1) {
        var line = sourceLines[lineIndex].trim();
        if (!line) continue;
        if (isNoiseLine(line) || isUrlLine(line)) continue;
        lines.push(line);
      }
      if (!lines.length) continue;
      var hasEmail = false;
      for (var emailIndex = 0; emailIndex < lines.length; emailIndex += 1) {
        if (EMAIL_TEXT.test(lines[emailIndex])) {
          hasEmail = true;
          break;
        }
      }
      if (hasEmail) blocks.push(lines.join('\n'));
    }
    return blocks;
  }

  function lineWindowBlocks(container) {
    if (!container) return [];
    var text = elementText(container);
    if (emailCount(text) <= 0) return [];
    var sourceLines = text.split('\n');
    var lines = [];
    for (var lineIndex = 0; lineIndex < sourceLines.length; lineIndex += 1) {
      var line = sourceLines[lineIndex].trim();
      if (!line) continue;
      lines.push(line);
    }

    var consumed = {};
    var blocks = [];
    for (var emailIndex = 0; emailIndex < lines.length; emailIndex += 1) {
      if (consumed[emailIndex]) continue;
      if (!EMAIL_TEXT.test(lines[emailIndex])) continue;

      // Walk backwards for at most two name/title lines. Break at consumed or email
      // lines so one record never borrows lines from the previous record.
      var before = [];
      for (var back = emailIndex - 1; back >= 0 && before.length < 2; back -= 1) {
        if (consumed[back]) break;
        var prev = lines[back];
        if (EMAIL_TEXT.test(prev)) break;
        if (isPhoneLine(prev) || isNoiseLine(prev) || isUrlLine(prev)) continue;
        before.unshift(back);
      }

      var hasName = false;
      for (var nameIndex = 0; nameIndex < before.length; nameIndex += 1) {
        if (isNameLine(lines[before[nameIndex]])) {
          hasName = true;
          break;
        }
      }
      if (!hasName) continue;

      // At most one trailing line becomes the tag. Alternate email lines are skipped
      // rather than treated as tags, but other email anchors stay available.
      var tagIndex = -1;
      for (var forward = emailIndex + 1; forward < lines.length; forward += 1) {
        if (consumed[forward]) break;
        var next = lines[forward];
        if (isNoiseLine(next) || isUrlLine(next)) continue;
        if (EMAIL_TEXT.test(next)) continue;
        tagIndex = forward;
        break;
      }

      var record = [];
      for (var beforeIndex = 0; beforeIndex < before.length; beforeIndex += 1) {
        record.push(lines[before[beforeIndex]]);
        consumed[before[beforeIndex]] = true;
      }
      record.push(lines[emailIndex]);
      consumed[emailIndex] = true;
      if (tagIndex !== -1) {
        record.push(lines[tagIndex]);
        consumed[tagIndex] = true;
      }
      blocks.push(record.join('\n'));
    }
    return blocks;
  }

  var SKELETON_TOP = 3;
  var SKELETON_ANCESTOR_LIMIT = 6;
  var SKELETON_MAX_LENGTH = 4000;
  var SKELETON_CLASS_MAX = 120;
  var SKELETON_ID_MAX = 40;

  function clipShapeText(value, max) {
    var text = String(value == null ? '' : value);
    return text.length > max ? text.slice(0, max) : text;
  }

  function shapeLineCount(text) {
    var lines = text.split('\n');
    var count = 0;
    for (var index = 0; index < lines.length; index += 1) {
      if (lines[index].trim()) count += 1;
    }
    return count;
  }

  function shapeNode(element, text, emails) {
    return {
      tagName: element.tagName ? element.tagName.toLowerCase() : '',
      id: clipShapeText(element.id, SKELETON_ID_MAX),
      className: clipShapeText(element.className, SKELETON_CLASS_MAX),
      children: element.children ? element.children.length : 0,
      lines: shapeLineCount(text),
      emails: emails
    };
  }

  function shapeAncestors(element) {
    var ancestors = [];
    var parent = element.parentElement;
    while (parent && ancestors.length < SKELETON_ANCESTOR_LIMIT) {
      ancestors.push({
        tagName: parent.tagName ? parent.tagName.toLowerCase() : '',
        className: clipShapeText(parent.className, SKELETON_CLASS_MAX),
        emails: emailCount(elementText(parent))
      });
      parent = parent.parentElement;
    }
    return ancestors;
  }

  /* Structure only: tag/id/class/counts. Never copy page text into the payload. */
  function buildSkeleton() {
    try {
      var all = document.querySelectorAll('*');
      var ranked = [];
      for (var index = 0; index < all.length; index += 1) {
        /* Skip head/style/script and similar carriers; they match emails but hold no contact rows. */
        if (isBlockedTag(all[index])) continue;
        var text = elementText(all[index]);
        var emails = emailCount(text);
        if (emails > 0) ranked.push({ element: all[index], text: text, emails: emails });
      }
      ranked.sort(function (left, right) { return right.emails - left.emails; });
      var elements = [];
      var limit = ranked.length < SKELETON_TOP ? ranked.length : SKELETON_TOP;
      for (var rank = 0; rank < limit; rank += 1) {
        elements.push({
          element: shapeNode(ranked[rank].element, ranked[rank].text, ranked[rank].emails),
          ancestors: shapeAncestors(ranked[rank].element)
        });
      }
      var payload = { truncated: false, elements: elements };
      while (JSON.stringify(payload).length > SKELETON_MAX_LENGTH) {
        var last = elements[elements.length - 1];
        if (last && last.ancestors.length) {
          last.ancestors.pop();
        } else if (elements.length) {
          elements.pop();
        } else {
          break;
        }
        payload.truncated = true;
      }
      return payload;
    } catch (error) {
      return { truncated: true, elements: [] };
    }
  }

  try {
    var stats = {
      emailTotal: 0,
      containerEmails: 0,
      rowCandidates: 0,
      blocks: 0,
      mode: 'none'
    };
    var root = document.body || document.documentElement;
    stats.emailTotal = root ? emailCount(elementText(root)) : 0;

    var container = findListContainer();
    var company = findCompany();
    if (!container) {
      return { text: '', company: company, url: currentUrl(), count: 0, stats: stats, skeleton: buildSkeleton() };
    }
    stats.containerEmails = emailCount(elementText(container));

    var rows = findRows(container);
    stats.rowCandidates = rows.length;
    var blocks = [];
    for (var index = 0; index < rows.length; index += 1) {
      var block = contactBlock(rows[index]);
      if (block) blocks.push(block);
    }
    if (blocks.length) {
      stats.mode = 'rows';
    } else {
      blocks = lineWindowBlocks(container);
      if (blocks.length) {
        stats.mode = 'line-window';
      } else {
        blocks = fallbackBlocks(container);
        if (blocks.length) stats.mode = 'paragraphs';
      }
    }
    stats.blocks = blocks.length;

    return {
      text: blocks.join(CONTACT_SEPARATOR),
      company: company,
      url: currentUrl(),
      count: blocks.length,
      stats: stats,
      skeleton: blocks.length === 0 ? buildSkeleton() : null
    };
  } catch (error) {
    // The injected script must never break the host page; return a serializable diagnosis.
    return {
      text: '',
      company: '',
      url: currentUrl(),
      count: 0,
      stats: stats,
      skeleton: buildSkeleton(),
      error: String((error && error.message) || error)
    };
  }
})();`;

/**
 * Cheap read-only probe for single-page company switches.
 * It reads body text plus the same findCompany rule as the full capture.
 */
export const WAIMAO_CONTACT_PROBE_SCRIPT = String.raw`(function () {
  'use strict';

${WAIMAO_PAGE_HELPERS_SCRIPT}
  var EMAIL_ALL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

  try {
    if (document.hidden) return { signature: '', count: 0, company: '' };
    var body = document.body;
    // Read text-node textContent directly instead of innerText: no layout is forced. Joining with
    // a separator keeps emails in adjacent elements from gluing together, so the signature rule is
    // unchanged. Hidden nodes are still included, acceptable for a change signal only.
    var parts = [];
    var walker = body ? document.createTreeWalker(body, 4, null) : null;
    var node = walker ? walker.nextNode() : null;
    while (node) {
      if (node.nodeValue) parts.push(node.nodeValue);
      node = walker.nextNode();
    }
    var text = normalizeText(parts.join('\n'));
    var matches = text.match(EMAIL_ALL) || [];
    var count = matches.length;
    var firstEmails = [];
    for (var index = 0; index < matches.length && firstEmails.length < 3; index += 1) {
      firstEmails.push(matches[index]);
    }
    var company = findCompany();
    return {
      signature: company + '|' + count + '|' + firstEmails.join(','),
      count: count,
      company: company
    };
  } catch (error) {
    return { signature: '', count: 0, company: '' };
  }
})();`;
