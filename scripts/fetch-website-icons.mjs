#!/usr/bin/env node
/**
 * Dev-only icon fetcher for the 线索 -> 导航网站 directory.
 *
 * Visits each catalog site once and saves its icon under
 * src/renderer/assets/website-icons/<id>.<ext>. This never runs inside the app:
 * the renderer imports the bundled files, so opening the directory makes no
 * third-party request.
 *
 * Usage: node scripts/fetch-website-icons.mjs [--refresh]
 * Existing icons are kept unless --refresh forces a re-download.
 */

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_FILE = path.join(PROJECT_ROOT, 'src/shared/websites.ts');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'src/renderer/assets/website-icons');
const KNOWN_EXTENSIONS = ['png', 'ico', 'svg', 'jpg', 'webp'];
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ICON_BYTES = 400 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const CONCURRENCY = 6;
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFRESH = process.argv.includes('--refresh');
const MIN_ICON_PIXELS = 16;

// CDN 只作为构建期兜底，运行时不请求外网；cosco/customs/tradesparq 只返回字母占位图，禁止加入。
const CDN_FALLBACK_SOURCES = {
  facebook: ['https://favicon.im/facebook.com?larger=true'],
  google: ['https://favicon.im/google.com?larger=true', 'https://icon.horse/icon/google.com'],
  maersk: ['https://favicon.im/maersk.com?larger=true'],
  'single-window': ['https://icon.horse/icon/singlewindow.cn'],
  whatsapp: ['https://icon.horse/icon/web.whatsapp.com'],
};

function request(url, accept) {
  return fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'user-agent': DESKTOP_UA, accept },
  });
}

function assertHttps(url) {
  if (new URL(url).protocol !== 'https:') throw new Error('redirected off https');
}

function readAttribute(attrs, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : undefined;
}

function decodeEntities(value) {
  return value.replace(/&amp;/gi, '&').replace(/&#38;/g, '&').replace(/&#x26;/gi, '&');
}

function sizeScore(sizes) {
  if (!sizes) return 0;
  let best = 0;
  for (const part of sizes.toLowerCase().split(/\s+/)) {
    if (part === 'any') return 512;
    const match = /^(\d+)x(\d+)$/.exec(part);
    if (match) best = Math.max(best, Number(match[1]), Number(match[2]));
  }
  return best;
}

/** apple-touch-icon wins over rel=icon; within a kind the largest declared size wins. */
function collectIconLinks(html, pageUrl) {
  const links = [];
  const linkRe = /<link\b([^>]*)>/gi;
  let match;
  while ((match = linkRe.exec(html))) {
    const attrs = match[1] ?? '';
    const rel = (readAttribute(attrs, 'rel') ?? '').toLowerCase();
    const href = readAttribute(attrs, 'href');
    if (!href) continue;
    let kind = 0;
    if (/(^|\s)apple-touch-icon(-precomposed)?(\s|$)/.test(rel)) kind = 2;
    else if (/(^|\s)(shortcut\s+)?icon(\s|$)/.test(rel) || /(^|\s)fluid-icon(\s|$)/.test(rel)) kind = 1;
    if (!kind) continue;
    let resolved;
    try {
      resolved = new URL(decodeEntities(href.trim()), pageUrl);
    } catch {
      // Relative hrefs still resolve through pageUrl; a throw means malformed.
      continue;
    }
    if (resolved.protocol !== 'https:') continue;
    links.push({ url: resolved.href, kind, score: sizeScore(readAttribute(attrs, 'sizes')) });
  }
  links.sort((left, right) => right.kind - left.kind || right.score - left.score);
  return links;
}

function ascii(buffer, start, end) {
  return buffer.subarray(start, end).toString('latin1');
}

function sniffImage(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 4 && buffer[0] === 0 && buffer[1] === 0 && buffer[2] === 1 && buffer[3] === 0) return 'ico';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 12 && ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') return 'webp';
  const head = buffer.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'svg';
  return null;
}

function jpegSize(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function webpSize(buffer) {
  const chunk = ascii(buffer, 12, 16);
  if (chunk === 'VP8X' && buffer.length >= 30) {
    return {
      width: 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)),
      height: 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)),
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L' && buffer.length >= 25) {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function svgSize(buffer) {
  const text = buffer.subarray(0, 4096).toString('utf8');
  const tag = /<svg[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const width = /(?:^|\s)width\s*=\s*["']?\s*([\d.]+)/i.exec(tag)?.[1];
  const height = /(?:^|\s)height\s*=\s*["']?\s*([\d.]+)/i.exec(tag)?.[1];
  if (width && height) return { width: Number(width), height: Number(height) };
  const viewBox = /(?:^|\s)viewBox\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
  if (!viewBox) return null;
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  return parts.length === 4 ? { width: parts[2], height: parts[3] } : null;
}

function imageSize(buffer, ext) {
  if (ext === 'png') {
    return buffer.length >= 24 ? { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) } : null;
  }
  if (ext === 'ico') {
    if (buffer.length < 22) return null;
    // Multi-resolution ICOs list several entries; judge by the largest one.
    const count = buffer.readUInt16LE(4);
    let width = 0;
    let height = 0;
    for (let index = 0; index < count; index += 1) {
      const offset = 6 + index * 16;
      if (offset + 2 > buffer.length) break;
      width = Math.max(width, buffer[offset] === 0 ? 256 : buffer[offset]);
      height = Math.max(height, buffer[offset + 1] === 0 ? 256 : buffer[offset + 1]);
    }
    return width > 0 ? { width, height } : null;
  }
  if (ext === 'jpg') return jpegSize(buffer);
  if (ext === 'webp') return webpSize(buffer);
  if (ext === 'svg') return svgSize(buffer);
  return null;
}

function validatedSize(buffer, ext) {
  const size = imageSize(buffer, ext);
  if (!size) return null;
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
  if (size.width < MIN_ICON_PIXELS || size.height < MIN_ICON_PIXELS) return null;
  return size;
}

async function fetchHomepage(url) {
  const res = await request(url, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  assertHttps(res.url);
  const buffer = Buffer.from(await res.arrayBuffer());
  return buffer.subarray(0, MAX_HTML_BYTES).toString('utf8');
}

async function downloadIcon(url) {
  const res = await request(url, 'image/png,image/x-icon,image/vnd.microsoft.icon,image/svg+xml,image/*;q=0.8,*/*;q=0.5');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  assertHttps(res.url);
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > MAX_ICON_BYTES) throw new Error(`too large (${Math.round(declared / 1024)} KB)`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) throw new Error('empty response');
  if (buffer.length > MAX_ICON_BYTES) throw new Error(`too large (${Math.round(buffer.length / 1024)} KB)`);
  const ext = sniffImage(buffer);
  if (!ext) throw new Error(`not an image (${res.headers.get('content-type') ?? 'unknown type'})`);
  const size = validatedSize(buffer, ext);
  if (!size) throw new Error(`unusable ${ext} icon (min ${MIN_ICON_PIXELS}px)`);
  return { buffer, ext, size };
}

async function resolveIcon(entry) {
  const failures = [];
  const candidates = [];
  try {
    const html = await fetchHomepage(entry.url);
    for (const link of collectIconLinks(html, entry.url)) candidates.push(link.url);
  } catch (error) {
    failures.push(`homepage: ${error.message}`);
  }
  try {
    candidates.push(`${new URL(entry.url).origin}/favicon.ico`);
  } catch {
    failures.push('catalog url unparsable');
  }
  // Whitelisted build-time fallbacks only; the running app never calls these.
  for (const source of CDN_FALLBACK_SOURCES[entry.id] ?? []) candidates.push(source);
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      const icon = await downloadIcon(candidate);
      return { ...icon, source: candidate, failures };
    } catch (error) {
      failures.push(`${candidate}: ${error.message}`);
    }
  }
  return { failures };
}

function readCatalog(source) {
  const entries = [];
  const seen = new Set();
  const entryRe = /id:\s*'([a-z0-9-]+)'[^}]*?url:\s*'(https:\/\/[^']+)'/g;
  for (const match of source.matchAll(entryRe)) {
    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, url: match[2] });
  }
  return entries;
}

async function removeOtherExtensions(id, ext) {
  for (const known of KNOWN_EXTENSIONS) {
    if (known === ext) continue;
    await rm(path.join(OUTPUT_DIR, `${id}.${known}`), { force: true });
  }
}

async function saveIcon(id, ext, buffer) {
  await mkdir(OUTPUT_DIR, { recursive: true });
  await removeOtherExtensions(id, ext);
  await writeFile(path.join(OUTPUT_DIR, `${id}.${ext}`), buffer);
}

async function existingIcon(id) {
  for (const ext of KNOWN_EXTENSIONS) {
    try {
      const buffer = await readFile(path.join(OUTPUT_DIR, `${id}.${ext}`));
      if (buffer.length > MAX_ICON_BYTES) continue;
      if (sniffImage(buffer) !== ext) continue;
      const size = validatedSize(buffer, ext);
      if (size) return { ext, buffer, size };
    } catch {
      // Absent for this extension; try the next one.
    }
  }
  return null;
}

async function main() {
  const entries = readCatalog(await readFile(CATALOG_FILE, 'utf8'));
  if (entries.length === 0) throw new Error(`no website entries parsed from ${CATALOG_FILE}`);

  const results = new Array(entries.length);
  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const index = cursor++;
      const entry = entries[index];
      if (!REFRESH) {
        const kept = await existingIcon(entry.id);
        if (kept) {
          results[index] = { entry, ...kept, kept: true };
          continue;
        }
      }
      results[index] = { entry, ...(await resolveIcon(entry)) };
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, worker));

  let hits = 0;
  let keptCount = 0;
  let downloaded = 0;
  for (const result of results) {
    const id = result.entry.id.padEnd(16);
    if (!result.buffer) {
      console.log(`skip ${id} ${result.failures.join('; ') || 'no candidate'}`);
      continue;
    }
    const dims = `${result.size.width}x${result.size.height}`.padEnd(10);
    const size = `${(result.buffer.length / 1024).toFixed(1)} KB`.padEnd(9);
    if (result.kept) {
      await removeOtherExtensions(result.entry.id, result.ext);
      hits += 1;
      keptCount += 1;
      console.log(`keep ${id} ${result.ext.padEnd(4)} ${dims} ${size} ${result.entry.id}.${result.ext}`);
      continue;
    }
    await saveIcon(result.entry.id, result.ext, result.buffer);
    hits += 1;
    downloaded += 1;
    console.log(`ok   ${id} ${result.ext.padEnd(4)} ${dims} ${size} ${result.source}`);
  }
  const total = results.length;
  const rate = Math.round((hits / total) * 100);
  const files = (await readdir(OUTPUT_DIR)).length;
  console.log(`\nSaved ${hits}/${total} icons (${rate}%): kept ${keptCount}, downloaded ${downloaded}`);
  console.log(`Asset files: ${files} in ${path.relative(PROJECT_ROOT, OUTPUT_DIR)}`);
}

main().catch(error => {
  console.error(`fetch-website-icons failed: ${error.message}`);
  process.exitCode = 1;
});
