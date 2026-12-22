import type { BookFormat, BookItem, ParsedBook } from '../../shared/contracts';
import { getBookConvertUrl, getBookFileUrl } from './api';
import { parseEpubBook } from './epubParser';
import { parseTxtBook } from './txtParser';

export interface LoadBookOptions {
  onProgress?: (info: {
    phase: 'downloading' | 'converting' | 'parsing';
    percent: number | null;
    loadedBytes: number;
    totalBytes: number;
    message: string;
  }) => void;
  signal?: AbortSignal;
}

function detectFormat(book: BookItem): BookFormat {
  const candidates = [book.file_path, book.title];
  for (const candidate of candidates) {
    const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(candidate || '');
    if (!match) continue;
    const ext = match[1].toLowerCase();
    if (ext === 'txt' || ext === 'epub' || ext === 'mobi') return ext;
  }
  return 'unknown';
}

function createAbortError(): Error {
  const err = new Error('加载已取消');
  err.name = 'AbortError';
  return err;
}

function parseContentLength(resp: Response): number {
  const raw = resp.headers.get('content-length');
  if (!raw) return 0;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function loadBook(book: BookItem, options: LoadBookOptions = {}): Promise<ParsedBook> {
  const { onProgress, signal } = options;
  if (signal?.aborted) throw createAbortError();

  const format = detectFormat(book);
  if (format === 'unknown') {
    throw new Error(`不支持的书籍格式：${book.title || book.file_path || '未知文件'}`);
  }

  const isMobi = format === 'mobi';
  const url = isMobi
    ? getBookConvertUrl(book.file_path)
    : getBookFileUrl(book.file_path);
  const transferPhase: 'downloading' | 'converting' = isMobi ? 'converting' : 'downloading';
  const transferMessage = isMobi ? '正在由 NAS 将 MOBI 转换为 EPUB…' : '正在下载书籍…';

  let loadedBytes = 0;
  let totalBytes = 0;
  const emit = (
    phase: 'downloading' | 'converting' | 'parsing',
    percent: number | null,
    message: string,
  ) => {
    onProgress?.({
      phase,
      percent,
      loadedBytes,
      totalBytes,
      message,
    });
  };

  emit(transferPhase, null, transferMessage);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw createAbortError();
    if (err instanceof Error && err.name === 'AbortError') throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`下载失败：${message || '网络请求异常'}`);
  }

  if (!resp.ok) {
    let detail = '';
    try {
      const text = await resp.text();
      if (text.trim()) {
        try {
          const payload: unknown = JSON.parse(text);
          if (typeof payload === 'object' && payload !== null) {
            const record = payload as Record<string, unknown>;
            detail =
              (typeof record.msg === 'string' && record.msg) ||
              (typeof record.message === 'string' && record.message) ||
              '';
          }
        } catch {
          detail = text.trim().slice(0, 120);
        }
      }
    } catch {
      /* 忽略错误正文读取失败 */
    }
    throw new Error(
      isMobi
        ? `MOBI 转换失败（HTTP ${resp.status}）${detail ? `：${detail}` : ''}`
        : `下载书籍失败（HTTP ${resp.status}）${detail ? `：${detail}` : ''}`,
    );
  }

  totalBytes = parseContentLength(resp);

  let buffer: ArrayBuffer;
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => undefined);
          throw createAbortError();
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        chunks.push(value);
        loadedBytes += value.byteLength;
        const percent =
          totalBytes > 0 ? Math.min(100, (loadedBytes / totalBytes) * 100) : null;
        emit(transferPhase, percent, transferMessage);
      }
    } catch (err) {
      if (signal?.aborted) throw createAbortError();
      throw err;
    }

    const merged = new Uint8Array(loadedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buffer = merged.buffer as ArrayBuffer;
    if (totalBytes > 0) emit(transferPhase, 100, transferMessage);
  } else {
    buffer = await resp.arrayBuffer();
    loadedBytes = buffer.byteLength;
    if (totalBytes === 0) totalBytes = loadedBytes;
    emit(transferPhase, 100, transferMessage);
  }

  if (signal?.aborted) throw createAbortError();
  emit('parsing', null, '正在解析书籍内容…');

  const rawTitle = book.title || book.file_path || '';
  let parsed: ParsedBook;
  if (format === 'txt') {
    parsed = parseTxtBook(rawTitle, buffer);
  } else {
    // EPUB 以及由 NAS 转换得到的 MOBI（转换结果均为 EPUB 格式）
    parsed = await parseEpubBook(rawTitle, buffer);
  }

  if (format === 'mobi') {
    parsed.format = 'mobi';
  }
  return parsed;
}
