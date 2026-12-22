import type {
  BookFormat,
  BookItem,
  BookmarkPayload,
  BookmarkRecord,
  CategoryItem,
  HomeCategoryGroup,
  LoginRequest,
  PaginatedList,
  ParsedBookMeta,
  ReadRecordInput,
  SessionResponse,
  ZSpaceEnvelope,
} from '../../shared/contracts';

export class ApiError extends Error {
  status?: number;
  code?: string;

  constructor(
    message: string,
    statusOrOptions?: number | { status?: number; code?: string },
    code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    if (typeof statusOrOptions === 'number') {
      this.status = statusOrOptions;
      this.code = code;
    } else if (statusOrOptions) {
      this.status = statusOrOptions.status;
      this.code = statusOrOptions.code;
    }
  }
}

type QueryValue = string | number | boolean | undefined | null;
type QueryParams = Record<string, QueryValue>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

async function readJsonSafe(resp: Response): Promise<unknown> {
  const text = await resp.text().catch(() => '');
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function buildQuery(params?: QueryParams): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

async function requestAuth<T>(path: string, init?: RequestInit): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(path, {
      credentials: 'same-origin',
      ...init,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ApiError(message || '网络请求失败');
  }
  const payload = await readJsonSafe(resp);
  if (!resp.ok) {
    const message = isRecord(payload)
      ? firstString(payload.msg, payload.message, payload.error)
      : '';
    const code = isRecord(payload) ? firstString(payload.code) : '';
    throw new ApiError(message || `请求失败（HTTP ${resp.status}）`, resp.status, code || undefined);
  }
  return payload as T;
}

async function requestZReader<T>(path: string, init?: RequestInit): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`/api/zreader/${path.replace(/^\/+/, '')}`, {
      credentials: 'same-origin',
      ...init,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ApiError(message || '网络请求失败');
  }

  const payload = await readJsonSafe(resp);
  const envelope = isRecord(payload) ? (payload as unknown as ZSpaceEnvelope<unknown>) : null;
  const code = envelope ? firstString(envelope.code) : '';
  const msg = envelope ? firstString(envelope.msg, (payload as Record<string, unknown>).message) : '';

  if (
    (resp.status === 401 || code === 'N001208') &&
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function'
  ) {
    window.dispatchEvent(new CustomEvent('zreader:auth-expired'));
  }

  if (!resp.ok) {
    throw new ApiError(msg || `请求失败（HTTP ${resp.status}）`, resp.status, code || undefined);
  }
  if (!envelope) {
    throw new ApiError('响应格式异常：缺少 JSON 信封', resp.status, code || undefined);
  }
  if (code !== '200') {
    throw new ApiError(msg || `请求失败（code=${code || 'unknown'}）`, resp.status, code || undefined);
  }
  return envelope.data as T;
}

function postZReader<T>(path: string, body: unknown): Promise<T> {
  return requestZReader<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// 标题 / 展示辅助
// ---------------------------------------------------------------------------

const EDITION_RE =
  /[（(【[][^（()）【】[\]]*(?:校对|全本|完本|精校|全集|未删减|修订|典藏|出版|珍藏|epub|txt|mobi)[^（()）【】[\]]*[）)】\]]/gi;

function cleanupEditionMarks(input: string): string {
  return input
    .replace(EDITION_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseBookMeta(rawTitle: string): ParsedBookMeta {
  const rawInput = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  let format: BookFormat = 'unknown';
  let subject = rawInput;

  const extMatch = /\.(txt|epub|mobi)$/i.exec(subject);
  if (extMatch) {
    format = extMatch[1].toLowerCase() as BookFormat;
    subject = subject.slice(0, extMatch.index).trim();
  }

  let author = '';
  let title = '';

  // 作者：xxx / 作者:xxx / 作者 xxx
  const authorMatch =
    /(?:作者|作\s*者)\s*[:：]\s*(.+)$/.exec(subject) ??
    /(?:作者|作\s*者)\s+(.+)$/.exec(subject);
  let rest = subject;
  if (authorMatch) {
    author = cleanupEditionMarks(authorMatch[1]).replace(/\s*(?:著|编著|原著)$/i, '').trim();
    rest = subject.slice(0, authorMatch.index).trim();
  }

  // 《书名》
  const bracketMatch = /《([^《》]+)》/.exec(rest) ?? /《([^《》]+)》/.exec(subject);
  if (bracketMatch) {
    title = bracketMatch[1].trim();
    if (!author) {
      const after = subject.slice(subject.indexOf(bracketMatch[0]) + bracketMatch[0].length).trim();
      const tailAuthor = /^[-—–_·\s]*(?:作者[:：\s]*)?(.+)$/.exec(after);
      if (tailAuthor) {
        const candidate = cleanupEditionMarks(tailAuthor[1]).replace(/\s*(?:著|编著|原著)$/i, '').trim();
        if (candidate && candidate !== '作者') author = candidate;
      }
    }
  } else if (!author) {
    // 书名 - 作者
    const dashMatch = /^(.+?)\s+[-—–_]\s+(.+)$/.exec(rest);
    if (dashMatch) {
      title = cleanupEditionMarks(dashMatch[1]);
      author = cleanupEditionMarks(dashMatch[2]).replace(/\s*(?:著|编著|原著)$/i, '').trim();
    } else {
      // 书名（作者）或 纯书名
      const parenAuthor = /^(.+?)[（(]([^（）()]+)[）)]\s*$/.exec(rest);
      title = cleanupEditionMarks(rest);
      if (parenAuthor && !/校对|全本|完本|精校|全集|未删减|修订|典藏/.test(parenAuthor[2])) {
        title = cleanupEditionMarks(parenAuthor[1]);
        author = cleanupEditionMarks(parenAuthor[2]);
      }
    }
  } else {
    title = cleanupEditionMarks(rest);
  }

  title = title.replace(/^[《\s]+|[》\s]+$/g, '').trim();
  if (!title) title = cleanupEditionMarks(subject) || rawInput;

  return {
    displayTitle: title,
    author: author.trim(),
    format,
  };
}

export function formatFileSize(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

export function parseProgressPercent(progress?: string): number {
  if (typeof progress !== 'string') return 0;
  const match = /-?\d+(?:\.\d+)?/.exec(progress.replace(/,/g, ''));
  if (!match) return 0;
  const value = Number.parseFloat(match[0]);
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export function formatProgressPercent(value: number): string {
  const safe = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const clamped = Math.min(100, Math.max(0, safe));
  return `${clamped.toFixed(2)}%`;
}

export function getCoverUrl(cover?: string): string | null {
  const value = typeof cover === 'string' ? cover.trim() : '';
  if (!value) return null;
  if (value.startsWith('/api/cover/')) return value;
  if (value.startsWith('/zreader_static/')) {
    return `/api/cover/${value.slice('/zreader_static/'.length)}`;
  }
  if (value === '/zreader_static') return null;
  if (/^https?:\/\//i.test(value) || value.startsWith('data:')) return value;
  if (value.startsWith('/')) return value;
  return `/api/cover/${value.replace(/^\/+/, '')}`;
}

export function getBookFileUrl(filePath: string): string {
  return `/api/book/file?path=${encodeURIComponent(filePath)}`;
}

export function getBookConvertUrl(filePath: string): string {
  return `/api/book/convert?path=${encodeURIComponent(filePath)}`;
}

// ---------------------------------------------------------------------------
// 鉴权
// ---------------------------------------------------------------------------

export async function getSession(): Promise<SessionResponse> {
  return requestAuth<SessionResponse>('/api/auth/me', { method: 'GET' });
}

export async function login(payload: LoginRequest): Promise<SessionResponse> {
  const session = await requestAuth<SessionResponse>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  if (isRecord(session) && session.authenticated === false) {
    const message = firstString(
      (session as unknown as Record<string, unknown>).message,
      (session as unknown as Record<string, unknown>).msg,
    );
    throw new ApiError(message || '登录失败');
  }
  return session;
}

export async function logout(): Promise<void> {
  await requestAuth<unknown>('/api/auth/logout', { method: 'POST' });
}

// ---------------------------------------------------------------------------
// 分类与书库
// ---------------------------------------------------------------------------

export async function getCategories(): Promise<CategoryItem[]> {
  const data = await requestZReader<PaginatedList<CategoryItem> | CategoryItem[] | null>(
    'category/list',
    { method: 'GET' },
  );
  if (Array.isArray(data)) return data;
  if (isRecord(data) && Array.isArray(data.list)) return data.list;
  return [];
}

export async function getHomeCategoryBooks(): Promise<HomeCategoryGroup[]> {
  const data = await requestZReader<HomeCategoryGroup[] | null>('home/category/book', {
    method: 'GET',
  });
  return Array.isArray(data) ? data : [];
}

function normalizePaginated<T>(data: unknown): PaginatedList<T> {
  if (isRecord(data) && Array.isArray(data.list)) {
    return data as unknown as PaginatedList<T>;
  }
  return { count: 0, list: [] };
}

export async function getBookshelf(params?: {
  page?: number;
  page_size?: number;
  sort_field?: string;
  order?: string;
}): Promise<PaginatedList<BookItem>> {
  const data = await requestZReader<unknown>(
    `bookshelf${buildQuery(params as QueryParams | undefined)}`,
    { method: 'GET' },
  );
  return normalizePaginated<BookItem>(data);
}

export async function getRecentlyRead(params?: {
  page?: number;
  page_size?: number;
  sort_field?: string;
  order?: string;
}): Promise<PaginatedList<BookItem>> {
  const data = await requestZReader<unknown>(
    `recently/read${buildQuery(params as QueryParams | undefined)}`,
    { method: 'GET' },
  );
  return normalizePaginated<BookItem>(data);
}

export async function getBooks(params: {
  category_id: string;
  page?: number;
  page_size?: number;
  sort_field?: string;
  order?: string;
  file_ext?: string;
  read_status?: string;
}): Promise<PaginatedList<BookItem>> {
  const data = await requestZReader<unknown>(
    `books${buildQuery(params as QueryParams)}`,
    { method: 'GET' },
  );
  return normalizePaginated<BookItem>(data);
}

export async function getBooksFolder(params: {
  category_id: string;
  file_path?: string;
  page?: number;
  page_size?: number;
  sort_field?: string;
  order?: string;
  file_ext?: string;
}): Promise<PaginatedList<BookItem>> {
  const data = await requestZReader<unknown>(
    `books/folder${buildQuery(params as QueryParams)}`,
    { method: 'GET' },
  );
  return normalizePaginated<BookItem>(data);
}

export async function searchBooks(params: {
  keyword: string;
  page?: number;
  page_size?: number;
  sort_field?: string;
  order?: string;
}): Promise<PaginatedList<BookItem>> {
  const data = await requestZReader<unknown>(
    `books/search${buildQuery(params as QueryParams)}`,
    { method: 'GET' },
  );
  return normalizePaginated<BookItem>(data);
}

export async function refreshCategory(categoryId: string, files?: string[]): Promise<void> {
  const body: Record<string, unknown> = { category_id: categoryId };
  if (Array.isArray(files) && files.length > 0) body['files[]'] = files;
  await postZReader<unknown>('manage/file/refresh', body);
}

// ---------------------------------------------------------------------------
// 进度、书签、书架与置顶
// ---------------------------------------------------------------------------

export async function getBookRecord(filePath: string): Promise<BookItem> {
  const data = await requestZReader<BookItem | null>(
    `record${buildQuery({ file_path: filePath })}`,
    { method: 'GET' },
  );
  return (data ?? ({} as BookItem)) as BookItem;
}

export async function saveReadRecord(input: ReadRecordInput): Promise<void> {
  await postZReader<unknown>('read/record', input);
}

export function saveReadRecordBeacon(input: ReadRecordInput): void {
  void fetch('/api/zreader/read/record', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    keepalive: true,
    credentials: 'same-origin',
  }).catch(() => undefined);
}

export async function getBookmarks(
  bookId: string,
  categoryId: string,
): Promise<BookmarkRecord[]> {
  const data = await requestZReader<BookmarkRecord[] | null>(
    `bookmark${buildQuery({ book_id: bookId, category_id: categoryId })}`,
    { method: 'GET' },
  );
  return Array.isArray(data) ? data : [];
}

export async function addBookmark(
  bookId: string,
  categoryId: string,
  payload: BookmarkPayload,
): Promise<void> {
  await postZReader<unknown>('bookmark/add', {
    category_id: categoryId,
    book_id: bookId,
    bookmark: JSON.stringify(payload),
  });
}

export async function deleteBookmark(
  bookId: string,
  categoryId: string,
  bookmarkIds: number[],
): Promise<void> {
  await postZReader<unknown>('bookmark/delete', {
    category_id: categoryId,
    book_id: bookId,
    'bookmark_id[]': bookmarkIds,
  });
}

function shelfData(categoryId: string, bookId: string): { data: string } {
  return { data: JSON.stringify([{ category_id: categoryId, book_id: bookId }]) };
}

export async function addToBookshelf(categoryId: string, bookId: string): Promise<void> {
  await postZReader<unknown>('bookshelf/add', shelfData(categoryId, bookId));
}

export async function removeFromBookshelf(categoryId: string, bookId: string): Promise<void> {
  await postZReader<unknown>('bookshelf/delete', shelfData(categoryId, bookId));
}

export async function setPin(categoryId: string, bookId: string): Promise<void> {
  await postZReader<unknown>('books/pin', { category_id: categoryId, book_id: bookId });
}

export async function removePin(categoryId: string, bookId: string): Promise<void> {
  await postZReader<unknown>('books/pin/del', { category_id: categoryId, book_id: bookId });
}

export async function removeRecentRead(categoryId: string, bookId: string): Promise<void> {
  await postZReader<unknown>('books/read/del', { category_id: categoryId, book_id: bookId });
}
