import JSZip from 'jszip';

import type { BookChapter, ParsedBook } from '../../shared/contracts';
import { parseBookMeta } from './api';

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

interface ManifestItem {
  id: string;
  path: string;
  mediaType: string;
  properties: string;
}

interface ZipContext {
  zip: JSZip;
  files: Map<string, string>;
}

function decodeXmlEntities(input: string): string {
  return String(input ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(input: string): string {
  return String(input ?? '').replace(/<[^>]*>/g, '');
}

function cleanText(input: string): string {
  return decodeXmlEntities(stripTags(input)).replace(/\s+/g, ' ').trim();
}

function normalizeZipPath(input: string): string {
  const parts = String(input ?? '').replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

function decodeHref(href: string): string {
  let s = String(href ?? '').trim();
  const hashIndex = s.indexOf('#');
  if (hashIndex >= 0) s = s.slice(0, hashIndex);
  const queryIndex = s.indexOf('?');
  if (queryIndex >= 0) s = s.slice(0, queryIndex);
  try {
    s = decodeURIComponent(s);
  } catch {
    /* 保留原样 */
  }
  return s.replace(/\\/g, '/').trim();
}

function dirnamePosix(path: string): string {
  const normalized = normalizeZipPath(path);
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(0, idx) : '';
}

function resolveFrom(baseFilePath: string, href: string): string {
  const decoded = decodeHref(href);
  if (!decoded) return '';
  if (decoded.startsWith('/')) return normalizeZipPath(decoded);
  const baseDir = dirnamePosix(baseFilePath);
  return normalizeZipPath(baseDir ? `${baseDir}/${decoded}` : decoded);
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(tag)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeXmlEntities(value);
  }
  return attrs;
}

function extractTags(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  return xml.match(re) ?? [];
}

function buildZipContext(zip: JSZip): ZipContext {
  const files = new Map<string, string>();
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const normalized = normalizeZipPath(name);
    files.set(normalized.toLowerCase(), name);
    try {
      files.set(decodeURIComponent(normalized).toLowerCase(), name);
    } catch {
      /* 忽略非法 URL 编码 */
    }
  }
  return { zip, files };
}

function findZipEntry(ctx: ZipContext, path: string): string | null {
  if (!path) return null;
  const key = normalizeZipPath(path).toLowerCase();
  return ctx.files.get(key) ?? null;
}

async function readZipText(ctx: ZipContext, path: string): Promise<string | null> {
  const actual = findZipEntry(ctx, path);
  if (!actual) return null;
  const file = ctx.zip.file(actual);
  if (!file) return null;
  return file.async('string');
}

async function readZipBytes(ctx: ZipContext, path: string): Promise<Uint8Array | null> {
  const actual = findZipEntry(ctx, path);
  if (!actual) return null;
  const file = ctx.zip.file(actual);
  if (!file) return null;
  return file.async('uint8array');
}

function createBlobUrl(bytes: Uint8Array, type: string, blobUrls: string[]): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer as ArrayBuffer], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    blobUrls.push(url);
    return url;
  } catch {
    return null;
  }
}

function guessMime(path: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(path);
  const ext = match ? match[1].toLowerCase() : '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

async function replaceMatches(
  input: string,
  re: RegExp,
  fn: (match: string) => Promise<string>,
): Promise<string> {
  let result = '';
  let lastIndex = 0;
  for (const match of input.matchAll(re)) {
    const index = match.index ?? 0;
    result += input.slice(lastIndex, index);
    result += await fn(match[0]);
    lastIndex = index + match[0].length;
  }
  result += input.slice(lastIndex);
  return result;
}

async function replaceImageAttrs(
  html: string,
  ctx: ZipContext,
  xhtmlPath: string,
  blobUrls: string[],
  kind: 'img' | 'image',
): Promise<string> {
  const re = kind === 'img' ? /<img\b[^>]*>/gi : /<image\b[^>]*>/gi;
  return replaceMatches(html, re, async (tag) => {
    const attrs = parseAttrs(tag);
    const rawHref =
      kind === 'img'
        ? attrs.src
        : attrs.href ?? attrs['xlink:href'] ?? attrs['xlink:href'.toLowerCase()];
    if (!rawHref) return tag;
    const source = rawHref.trim();
    if (!source || /^(?:data:|https?:|blob:)/i.test(source)) return tag;

    const targetPath = resolveFrom(xhtmlPath, source);
    const bytes = await readZipBytes(ctx, targetPath);
    if (!bytes || bytes.byteLength === 0) return tag;
    const blobUrl = createBlobUrl(bytes, guessMime(targetPath), blobUrls);
    if (!blobUrl) return tag;

    if (kind === 'img') {
      return tag.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `src="${blobUrl}"`);
    }
    return tag.replace(
      /(\bxlink:href|\bhref)(\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
      (_m, name: string, eq: string) => `${name}${eq}"${blobUrl}"`,
    );
  });
}

function stripColorStyles(html: string): string {
  let out = html.replace(
    /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (_match, dq: string | undefined, sq: string | undefined) => {
      const raw = dq ?? sq ?? '';
      const kept = raw
        .split(';')
        .map((decl) => decl.trim())
        .filter((decl) => {
          if (!decl) return false;
          const prop = decl.split(':')[0].trim().toLowerCase();
          return !(prop === 'color' || prop === 'background' || prop === 'background-color');
        });
      if (kept.length === 0) return '';
      return `style="${kept.join('; ').replace(/"/g, '&quot;')}"`;
    },
  );
  // 同时移除硬编码的颜色属性（bgcolor/background/color）
  out = out.replace(/\s(?:bgcolor|background|color)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return out;
}

function compactProtocolValue(value: string): string {
  return decodeXmlEntities(value).replace(/[\u0000-\u0020\u007f]+/g, '').trim().toLowerCase();
}

function hasDangerousProtocol(value: string): boolean {
  const compact = compactProtocolValue(value);
  return compact.startsWith('javascript:') || compact.startsWith('vbscript:');
}

function isAllowedAnchorProtocol(value: string): boolean {
  const compact = compactProtocolValue(value);
  return (
    compact.startsWith('http:') ||
    compact.startsWith('https:') ||
    compact.startsWith('mailto:') ||
    compact.startsWith('tel:')
  );
}

function stripDangerousAttributes(html: string): string {
  // 移除所有 on* 事件属性（onclick/onerror/onload 等）
  let out = html.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // 移除 javascript:/vbscript: 协议的 href/src/xlink:href 属性
  out = out.replace(
    /(\s(?:href|src|xlink:href)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, _prefix: string, dq?: string, sq?: string, bare?: string) => {
      const raw = dq ?? sq ?? bare ?? '';
      return hasDangerousProtocol(raw) ? '' : match;
    },
  );
  return out;
}

function neutralizeRelativeAnchors(html: string): string {
  // 注：链接为内嵌章节内容，仅保留绝对外链，避免点击相对链接跳离 SPA 到 404
  return html.replace(/<a\b[^>]*>/gi, (tag) =>
    tag.replace(
      /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (match, _prefix: string, dq?: string, sq?: string, bare?: string) => {
        const raw = dq ?? sq ?? bare ?? '';
        return isAllowedAnchorProtocol(raw) ? match : '';
      },
    ),
  );
}

function htmlToPlainText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|section|article|blockquote|pre)\s*>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n');
  const withoutTags = withBreaks.replace(/<[^>]*>/g, '');
  return decodeXmlEntities(withoutTags)
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

async function sanitizeXhtml(
  rawHtml: string,
  ctx: ZipContext,
  xhtmlPath: string,
  blobUrls: string[],
): Promise<string> {
  let html = rawHtml.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  html = html.replace(/<(script|style|iframe|object|embed|link)\b[^>]*\/?>/gi, '');
  html = html.replace(/<\/?(?:form|base|meta)\b[^>]*>/gi, '');

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html);
  let content = bodyMatch ? bodyMatch[1] : html;

  content = await replaceImageAttrs(content, ctx, xhtmlPath, blobUrls, 'img');
  content = await replaceImageAttrs(content, ctx, xhtmlPath, blobUrls, 'image');
  content = stripDangerousAttributes(content);
  content = neutralizeRelativeAnchors(content);
  content = stripColorStyles(content);
  return content;
}

function buildTocTitleMap(
  entries: { href: string; title: string }[],
  baseFilePath: string,
  spinePaths: string[],
): Map<number, string> {
  const map = new Map<number, string>();
  const spineIndex = new Map<string, number>();
  spinePaths.forEach((path, index) => {
    const key = normalizeZipPath(path).toLowerCase();
    if (!spineIndex.has(key)) spineIndex.set(key, index);
  });
  for (const entry of entries) {
    if (!entry.title) continue;
    const target = resolveFrom(baseFilePath, entry.href);
    if (!target) continue;
    const index = spineIndex.get(target.toLowerCase());
    if (index === undefined) continue;
    if (!map.has(index)) map.set(index, entry.title);
  }
  return map;
}

function parseNavEntries(navHtml: string): { href: string; title: string }[] {
  const entries: { href: string; title: string }[] = [];
  const navBlocks = navHtml.match(/<nav\b[^>]*>[\s\S]*?<\/nav\s*>/gi) ?? [];
  let target = navBlocks.find((block) => /epub:type\s*=\s*["'][^"']*\btoc\b/i.test(block));
  if (!target) target = navBlocks[0] ?? navHtml;

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(target)) !== null) {
    const attrs = parseAttrs(`<a ${match[1]}>`);
    const href = attrs.href ?? '';
    const title = cleanText(match[2]);
    if (href && title) entries.push({ href, title });
  }
  return entries;
}

function parseNcxEntries(ncxXml: string): { href: string; title: string }[] {
  const entries: { href: string; title: string }[] = [];
  const re = /<text\b[^>]*>([\s\S]*?)<\/text\s*>|<content\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  let lastTitle = '';
  while ((match = re.exec(ncxXml)) !== null) {
    if (match[0].toLowerCase().startsWith('<text')) {
      lastTitle = cleanText(match[1] ?? '');
    } else {
      const attrs = parseAttrs(match[0]);
      const src = attrs.src ?? '';
      if (src) entries.push({ href: src, title: lastTitle || '章节' });
      lastTitle = '';
    }
  }
  return entries;
}

function headingFromHtml(html: string): string {
  const headingMatch = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]\s*>/i.exec(html);
  if (headingMatch) {
    const text = cleanText(headingMatch[1]);
    if (text && text.length <= 80) return text;
  }
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (titleMatch) {
    const text = cleanText(titleMatch[1]);
    if (text && text.length <= 80) return text;
  }
  return '';
}

export async function parseEpubBook(rawTitle: string, buf: ArrayBuffer): Promise<ParsedBook> {
  const fallbackMeta = parseBookMeta(rawTitle);
  const blobUrls: string[] = [];
  const cleanup = () => {
    for (const url of blobUrls.splice(0)) {
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch {
        /* 忽略撤销失败 */
      }
    }
  };

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch (err) {
    cleanup();
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`EPUB 文件解析失败：${message || '不是合法的 EPUB 压缩包'}`);
  }

  const ctx = buildZipContext(zip);

  const containerXml = (await readZipText(ctx, 'META-INF/container.xml')) ?? '';
  const rootfileMatch = /<rootfile\b[^>]*>/i.exec(containerXml);
  let opfPath = rootfileMatch ? parseAttrs(rootfileMatch[0])['full-path'] ?? '' : '';
  if (!opfPath) {
    const fallbackOpf = [...ctx.files.keys()].find((key) => key.endsWith('.opf'));
    if (fallbackOpf) opfPath = ctx.files.get(fallbackOpf) ?? '';
  }
  if (!opfPath) {
    cleanup();
    throw new Error('EPUB 解析失败：缺少 OPF 文件');
  }
  opfPath = normalizeZipPath(opfPath);

  const opfXml = (await readZipText(ctx, opfPath)) ?? '';
  if (!opfXml) {
    cleanup();
    throw new Error('EPUB 解析失败：无法读取 OPF 内容');
  }

  const titleTag = /<(?:[\w.-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?title\s*>/i.exec(opfXml);
  const creatorTag =
    /<(?:[\w.-]+:)?creator\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?creator\s*>/i.exec(opfXml);
  const metaTitle = titleTag ? cleanText(titleTag[1]) : '';
  const metaAuthor = creatorTag ? cleanText(creatorTag[1]) : '';

  // manifest
  const manifestItems: ManifestItem[] = [];
  const manifestById = new Map<string, ManifestItem>();
  for (const tag of extractTags(opfXml, 'item')) {
    const attrs = parseAttrs(tag);
    if (!attrs.id || !attrs.href) continue;
    const item: ManifestItem = {
      id: attrs.id,
      path: resolveFrom(opfPath, attrs.href),
      mediaType: (attrs['media-type'] ?? '').toLowerCase(),
      properties: attrs.properties ?? '',
    };
    manifestItems.push(item);
    manifestById.set(item.id, item);
  }

  // spine
  const spineTag = /<spine\b[^>]*>/i.exec(opfXml);
  const spineAttrs = spineTag ? parseAttrs(spineTag[0]) : {};
  const spineTocId = spineAttrs.toc ?? '';
  const spineItems: ManifestItem[] = [];
  for (const tag of extractTags(opfXml, 'itemref')) {
    const attrs = parseAttrs(tag);
    const idref = attrs.idref ?? '';
    if (!idref) continue;
    const item = manifestById.get(idref);
    if (!item) continue;
    const isHtml =
      item.mediaType.includes('html') ||
      /\.(?:xhtml?|html?)$/i.test(item.path) ||
      item.mediaType === '';
    if (isHtml) spineItems.push(item);
  }

  const spinePaths = spineItems.map((item) => item.path);

  // 目录：优先 EPUB3 nav，其次 NCX
  let tocTitles = new Map<number, string>();
  const navItem = manifestItems.find((item) => /(^|\s)nav(\s|$)/i.test(item.properties));
  if (navItem) {
    const navHtml = await readZipText(ctx, navItem.path);
    if (navHtml) {
      const entries = parseNavEntries(navHtml);
      if (entries.length > 0) {
        tocTitles = buildTocTitleMap(entries, navItem.path, spinePaths);
      }
    }
  }
  if (tocTitles.size === 0) {
    const ncxItem =
      manifestItems.find((item) => item.mediaType === 'application/x-dtbncx+xml') ??
      (spineTocId ? manifestById.get(spineTocId) : undefined) ??
      manifestItems.find((item) => /\.ncx$/i.test(item.path));
    if (ncxItem) {
      const ncxXml = await readZipText(ctx, ncxItem.path);
      if (ncxXml) {
        const entries = parseNcxEntries(ncxXml);
        if (entries.length > 0) {
          tocTitles = buildTocTitleMap(entries, ncxItem.path, spinePaths);
        }
      }
    }
  }

  // 封面（可选）
  let coverUrl: string | undefined;
  const chapters: BookChapter[] = [];
  let totalChars = 0;
  try {
    const coverMeta = /<meta\b[^>]*name\s*=\s*["']cover["'][^>]*>/i.exec(opfXml);
    const coverId = coverMeta ? parseAttrs(coverMeta[0]).content ?? '' : '';
    const coverItem =
      manifestItems.find((item) => /(^|\s)cover-image(\s|$)/i.test(item.properties)) ??
      (coverId ? manifestById.get(coverId) : undefined);
    if (coverItem) {
      const coverBytes = await readZipBytes(ctx, coverItem.path);
      if (coverBytes && coverBytes.byteLength > 0) {
        const url = createBlobUrl(
          coverBytes,
          coverItem.mediaType || guessMime(coverItem.path),
          blobUrls,
        );
        if (url) coverUrl = url;
      }
    }

    for (let index = 0; index < spineItems.length; index += 1) {
      const item = spineItems[index];
      const rawHtml = (await readZipText(ctx, item.path)) ?? '';
      const html = rawHtml
        ? await sanitizeXhtml(rawHtml, ctx, item.path, blobUrls)
        : '';
      const plainText = htmlToPlainText(html);
      const title =
        tocTitles.get(index) ||
        headingFromHtml(rawHtml) ||
        (spineItems.length === 1 && metaTitle ? metaTitle : `第 ${index + 1} 章`);

      const chapter: BookChapter = {
        id: String(index),
        index,
        title,
        html,
        plainText,
        charCount: plainText.length,
        charOffset: totalChars,
      };
      totalChars += chapter.charCount;
      chapters.push(chapter);
    }
  } catch (err) {
    cleanup();
    throw err;
  }

  return {
    format: 'epub',
    title: metaTitle || fallbackMeta.displayTitle,
    author: metaAuthor || fallbackMeta.author,
    coverUrl,
    chapters,
    totalChars,
    cleanup,
  };
}
