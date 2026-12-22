import { describe, expect, it } from 'vitest';

import { parseBookMeta, parseProgressPercent } from './api';
import { decodeTextBuffer, escapeHtml, parseTxtBook } from './txtParser';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function utf8Buffer(text: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(text));
}

describe('decodeTextBuffer', () => {
  it('decodes plain UTF-8 without BOM', () => {
    expect(decodeTextBuffer(utf8Buffer('你好，世界！'))).toBe('你好，世界！');
  });

  it('decodes UTF-8 with BOM', () => {
    const body = new TextEncoder().encode('带 BOM 的文本');
    const bytes = new Uint8Array(3 + body.length);
    bytes.set([0xef, 0xbb, 0xbf], 0);
    bytes.set(body, 3);
    expect(decodeTextBuffer(toArrayBuffer(bytes))).toBe('带 BOM 的文本');
  });

  it('decodes UTF-16LE with BOM', () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59]);
    expect(decodeTextBuffer(toArrayBuffer(bytes))).toBe('你好');
  });

  it('decodes UTF-16BE with BOM', () => {
    const bytes = new Uint8Array([0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d]);
    expect(decodeTextBuffer(toArrayBuffer(bytes))).toBe('你好');
  });

  it('falls back to GB18030 for invalid UTF-8 bytes', () => {
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);
    expect(decodeTextBuffer(toArrayBuffer(gbk))).toBe('中文测试');
  });
});

describe('escapeHtml', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<p class="x">Tom & Jerry's</p>`)).toBe(
      '&lt;p class=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/p&gt;',
    );
  });
});

describe('parseTxtBook', () => {
  it('splits Chinese chapter headings and builds paragraphs', () => {
    const text = [
      '第一章 初入江湖',
      '张三走进客栈。',
      '他看到 <奇怪> 的招牌 & 招牌下的人。',
      '第二章 夜雨',
      '窗外下起了雨。',
      'Chapter 3 The End',
      'It was over.',
    ].join('\r\n');

    const book = parseTxtBook('《江湖行》（校对版全本）作者：李四.txt', utf8Buffer(text));

    expect(book.format).toBe('txt');
    expect(book.title).toBe('江湖行');
    expect(book.author).toBe('李四');
    expect(book.chapters).toHaveLength(3);
    expect(book.chapters.map((c) => c.title)).toEqual([
      '第一章 初入江湖',
      '第二章 夜雨',
      'Chapter 3 The End',
    ]);
    expect(book.chapters[0].id).toBe('0');
    expect(book.chapters[0].index).toBe(0);
    expect(book.chapters[0].html).toContain('<p>张三走进客栈。</p>');
    expect(book.chapters[0].html).toContain('&lt;奇怪&gt;');
    expect(book.chapters[0].html).toContain('&amp;');
    expect(book.chapters[0].plainText).toBe('张三走进客栈。\n他看到 <奇怪> 的招牌 & 招牌下的人。');
    expect(book.chapters[1].charOffset).toBe(book.chapters[0].charCount);
    expect(book.chapters[2].charOffset).toBe(
      book.chapters[0].charCount + book.chapters[1].charCount,
    );
    expect(book.totalChars).toBe(
      book.chapters.reduce((sum, chapter) => sum + chapter.charCount, 0),
    );
    expect(typeof book.cleanup).toBe('function');
  });

  it('recognizes special Chinese headings', () => {
    const text = ['楔子：旧事', '很久以前。', '尾声', '故事结束了。'].join('\n');
    const book = parseTxtBook('短篇.txt', utf8Buffer(text));
    expect(book.chapters.map((c) => c.title)).toEqual(['楔子：旧事', '尾声']);
  });

  it('falls back to numbered sections when no chapters are found', () => {
    const paragraph = '这是一段没有章节标题的正文内容。'.repeat(25);
    const paragraphs = Array.from({ length: 85 }, () => paragraph);
    const book = parseTxtBook('无章节.txt', utf8Buffer(paragraphs.join('\n\n')));

    expect(book.chapters.length).toBeGreaterThanOrEqual(3);
    expect(book.chapters[0].title).toBe('第 1 节');
    expect(book.chapters[1].title).toBe('第 2 节');
    expect(book.chapters.every((c) => c.charCount <= 16000)).toBe(true);
    expect(book.totalChars).toBeGreaterThan(30000);
    expect(book.chapters[1].charOffset).toBe(book.chapters[0].charCount);
  });
});

describe('parseBookMeta', () => {
  it('parses 《书名》（校对版全本）作者：xxx.txt', () => {
    expect(parseBookMeta('《书名》（校对版全本）作者：xxx.txt')).toEqual({
      displayTitle: '书名',
      author: 'xxx',
      format: 'txt',
    });
  });

  it('parses 书名 - 作者.epub', () => {
    expect(parseBookMeta('书名 - 作者.epub')).toEqual({
      displayTitle: '书名',
      author: '作者',
      format: 'epub',
    });
  });

  it('parses 《书名》 author and mobi extension', () => {
    expect(parseBookMeta('《三体》作者：刘慈欣.mobi')).toEqual({
      displayTitle: '三体',
      author: '刘慈欣',
      format: 'mobi',
    });
  });

  it('treats unknown extensions as unknown', () => {
    const meta = parseBookMeta('平凡的世界');
    expect(meta.displayTitle).toBe('平凡的世界');
    expect(meta.author).toBe('');
    expect(meta.format).toBe('unknown');
  });
});

describe('parseProgressPercent', () => {
  it('parses percentage strings into 0..100', () => {
    expect(parseProgressPercent('18.16%')).toBeCloseTo(18.16, 5);
    expect(parseProgressPercent('0%')).toBe(0);
    expect(parseProgressPercent('100.00%')).toBe(100);
    expect(parseProgressPercent('150%')).toBe(100);
    expect(parseProgressPercent('-8%')).toBe(0);
  });

  it('returns 0 for empty or invalid input', () => {
    expect(parseProgressPercent(undefined)).toBe(0);
    expect(parseProgressPercent('')).toBe(0);
    expect(parseProgressPercent('abc')).toBe(0);
  });
});
