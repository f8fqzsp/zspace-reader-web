import type { BookChapter, ParsedBook } from '../../shared/contracts';
import { parseBookMeta } from './api';

const CHINESE_HEADING_RE =
  /^(?:第[零一二三四五六七八九十百千万两0-9]+[章回节卷集部篇话]|(?:序章|楔子|引子|前言|内容简介|番外|尾声|后记|终章)(?:[\s:：·—\-].*)?)/;
const ENGLISH_HEADING_RE = /^(?:Chapter|CHAPTER)\s+[0-9IVXLC]+\b/;

const FALLBACK_CHUNK_SIZE = 15000;

export function decodeTextBuffer(buf: ArrayBuffer): string {
  if (!buf || buf.byteLength === 0) return '';
  const bytes = new Uint8Array(buf);

  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf);
  }
  // UTF-16LE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf);
  }
  // UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf);
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('gb18030').decode(buf);
  }
}

export function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isChapterHeading(line: string): boolean {
  if (!line || line.length > 60) return false;
  return CHINESE_HEADING_RE.test(line) || ENGLISH_HEADING_RE.test(line);
}

function buildLines(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const ASCII_DIVIDER_RE = /^[=\-*~—─＿_]{5,}$/;
const NO_INDENT_START_RE = /^[-·•『【「（\[]/;

function formatLineHtml(line: string): string {
  if (ASCII_DIVIDER_RE.test(line)) {
    return '<hr class="reader-ascii-hr" />';
  }
  const escaped = escapeHtml(line);
  if (NO_INDENT_START_RE.test(line)) {
    return `<p class="no-indent">${escaped}</p>`;
  }
  return `<p>${escaped}</p>`;
}

function buildChapter(index: number, title: string, body: string, charOffset: number): BookChapter {
  const lines = buildLines(body);
  const plainText = lines.join('\n');
  const html = lines.map(formatLineHtml).join('\n');
  return {
    id: String(index),
    index,
    title,
    html,
    plainText,
    charCount: plainText.length,
    charOffset,
  };
}

interface RawChapter {
  title: string;
  body: string;
}

function splitChapters(text: string): RawChapter[] {
  const lines = text.split('\n');
  const chapters: RawChapter[] = [];
  let currentTitle: string | null = null;
  let currentLines: string[] = [];
  let preambleLines: string[] = [];

  const flush = () => {
    if (currentTitle !== null) {
      chapters.push({ title: currentTitle, body: currentLines.join('\n') });
      currentTitle = null;
      currentLines = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && isChapterHeading(trimmed)) {
      if (currentTitle !== null) {
        flush();
      } else if (preambleLines.some((l) => l.trim().length > 0)) {
        chapters.push({ title: '前言', body: preambleLines.join('\n') });
      }
      preambleLines = [];
      currentTitle = trimmed;
      currentLines = [];
    } else if (currentTitle !== null) {
      currentLines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  if (currentTitle !== null) {
    flush();
  } else if (chapters.length === 0 && preambleLines.some((l) => l.trim().length > 0)) {
    chapters.push({ title: '前言', body: preambleLines.join('\n') });
  }

  return chapters;
}

function splitFallbackChunks(text: string): string[] {
  const chunks: string[] = [];
  if (!text) return [''];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + FALLBACK_CHUNK_SIZE);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end);
      if (newline > start + Math.floor(FALLBACK_CHUNK_SIZE * 0.5)) {
        end = newline;
      }
    }
    if (end <= start) end = Math.min(text.length, start + FALLBACK_CHUNK_SIZE);
    chunks.push(text.slice(start, end));
    start = end;
    if (start < text.length && text[start] === '\n') start += 1;
  }
  return chunks;
}

function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function parseTxtBook(rawTitle: string, buf: ArrayBuffer): ParsedBook {
  const meta = parseBookMeta(rawTitle);
  const text = normalizeText(decodeTextBuffer(buf));

  let rawChapters = splitChapters(text);
  if (rawChapters.length < 2) {
    const chunks = splitFallbackChunks(text);
    rawChapters = chunks.map((chunk, i) => ({ title: `第 ${i + 1} 节`, body: chunk }));
  }

  const chapters: BookChapter[] = [];
  let totalChars = 0;
  rawChapters.forEach((raw, index) => {
    const chapter = buildChapter(index, raw.title, raw.body, totalChars);
    totalChars += chapter.charCount;
    chapters.push(chapter);
  });

  return {
    format: 'txt',
    title: meta.displayTitle,
    author: meta.author,
    chapters,
    totalChars,
    cleanup: () => {},
  };
}
