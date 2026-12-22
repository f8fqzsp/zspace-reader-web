import { describe, expect, it } from 'vitest';

import {
  normalizeBookPaths,
  normalizePemPublicKey,
  normalizeVirtualPath,
} from './pathNormalizer.js';

describe('normalizeVirtualPath', () => {
  it('转换 /tmp/zfsv3 公共目录', () => {
    expect(normalizeVirtualPath('/tmp/zfsv3/sata11/public/books/a.epub')).toBe(
      '/sata11/public/books/a.epub',
    );
    expect(normalizeVirtualPath('/tmp/zfsv3/sata11/public')).toBe('/sata11/public');
  });

  it('转换 /tmp/zfsv3 用户目录为 my/data', () => {
    expect(normalizeVirtualPath('/tmp/zfsv3/sata11/alice/data/novel/b.txt')).toBe(
      '/sata11/my/data/novel/b.txt',
    );
    expect(normalizeVirtualPath('/tmp/zfsv3/sata11/alice/data')).toBe('/sata11/my/data');
  });

  it('转换 /tmp/zfsv2/zenith_sata 公共目录为 sata1', () => {
    expect(normalizeVirtualPath('/tmp/zfsv2/zenith_sata/public/books/c.mobi')).toBe(
      '/sata1/public/books/c.mobi',
    );
  });

  it('转换 /tmp/zfsv2/zenith_sata 用户目录为 sata1/my/data', () => {
    expect(normalizeVirtualPath('/tmp/zfsv2/zenith_sata/bob/data/x/y.pdf')).toBe(
      '/sata1/my/data/x/y.pdf',
    );
  });

  it('已规范的虚拟路径保持不变', () => {
    expect(normalizeVirtualPath('/sata11/my/data/novel/b.txt')).toBe(
      '/sata11/my/data/novel/b.txt',
    );
    expect(normalizeVirtualPath('/sata1/public/books/c.mobi')).toBe('/sata1/public/books/c.mobi');
  });

  it('空字符串保持不变', () => {
    expect(normalizeVirtualPath('')).toBe('');
  });
});

describe('normalizePemPublicKey', () => {
  const body = 'A'.repeat(128) + 'B'.repeat(40);
  const pemWithHeader = `-----BEGIN PUBLIC KEY-----\n${body.slice(0, 64)}\n${body.slice(64, 128)}\n${body.slice(128)}\n-----END PUBLIC KEY-----`;

  it('已包含 PEM 头尾时规范化换行并保持结构', () => {
    const raw = `  -----BEGIN PUBLIC KEY-----\r\n${body.slice(0, 64)}\r\n${body.slice(64, 128)}\r\n${body.slice(128)}\r\n-----END PUBLIC KEY-----  `;
    expect(normalizePemPublicKey(raw)).toBe(pemWithHeader);
  });

  it('无 PEM 头尾时每 64 字符换行并包裹头尾', () => {
    const raw = `  ${body.slice(0, 64)}  \n ${body.slice(64, 128)}\n${body.slice(128)}  `;
    const result = normalizePemPublicKey(raw);
    expect(result).toBe(pemWithHeader);
    expect(result.startsWith('-----BEGIN PUBLIC KEY-----\n')).toBe(true);
    expect(result.endsWith('\n-----END PUBLIC KEY-----')).toBe(true);
    const lines = result.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toHaveLength(64);
    expect(lines[2]).toHaveLength(64);
    expect(lines[3]).toHaveLength(40);
  });

  it('空字符串返回空字符串', () => {
    expect(normalizePemPublicKey('')).toBe('');
    expect(normalizePemPublicKey('   ')).toBe('');
  });
});

describe('normalizeBookPaths', () => {
  it('递归规范化嵌套数组对象中的 file_path', () => {
    const input = {
      code: '200',
      data: {
        count: 2,
        list: [
          {
            book_id: '1',
            file_path: '/tmp/zfsv3/sata11/alice/data/novel/a.epub',
            extra: { file_path: '/tmp/zfsv3/sata11/public/b.txt', other: 1 },
          },
          {
            book_id: '2',
            file_path: '/tmp/zfsv2/zenith_sata/bob/data/c.mobi',
            file_path_list: ['/tmp/zfsv3/sata11/alice/data/d.txt'],
          },
        ],
      },
    };

    const result = normalizeBookPaths(input);

    expect(result.data.list[0].file_path).toBe('/sata11/my/data/novel/a.epub');
    expect(result.data.list[0].extra.file_path).toBe('/sata11/public/b.txt');
    expect(result.data.list[0].extra.other).toBe(1);
    expect(result.data.list[1].file_path).toBe('/sata1/my/data/c.mobi');
    // 非 file_path 字段名不处理
    expect(result.data.list[1].file_path_list).toEqual([
      '/tmp/zfsv3/sata11/alice/data/d.txt',
    ]);
    expect(result.code).toBe('200');
    // 不修改原对象
    expect(input.data.list[0].file_path).toBe(
      '/tmp/zfsv3/sata11/alice/data/novel/a.epub',
    );
  });

  it('保留非对象与空值', () => {
    expect(normalizeBookPaths(null)).toBeNull();
    expect(normalizeBookPaths('abc')).toBe('abc');
    expect(normalizeBookPaths([1, 'x', null])).toEqual([1, 'x', null]);
  });
});
