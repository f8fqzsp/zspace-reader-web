/**
 * Shared API & domain contracts for ZSpace Reader Web (极阅读 PC 网页端).
 * READ-ONLY contract for parallel implementation slices.
 *
 * Implicit semantic boundaries:
 * - ZSpaceEnvelope.code is a string ("200" means success).
 * - file_path exposed by our BFF is always normalized to virtual path format:
 *   e.g. "/sata11/my/data/..." or "/sata11/public/...".
 * - read_progress is a percentage string with two decimals, e.g. "18.16%".
 * - read_chapter_id is a 0-based chapter/spine index encoded as string, e.g. "0", "12".
 * - read_page and text_position are strings representing page/offset within chapter.
 * - Binary flags (is_system, is_dir, have_read, read_finished, add_shelf, pin) are 0 | 1.
 * - bookmark field inside BookmarkRecord is a JSON-encoded BookmarkPayload string.
 */

export interface ZSpaceEnvelope<T> {
  code: string;
  msg: string;
  ts?: number;
  data: T;
}

export interface PaginatedList<T> {
  count: number;
  list: T[];
  adding?: number;
  refreshing?: number;
}

export interface CategoryItem {
  category_id: string;
  category_name: string;
  is_system: 0 | 1 | number;
}

export interface BookItem {
  book_id: string;
  title: string;
  cover: string; // e.g. "/zreader_static/xxx.jpg" or ""
  words: string;
  chapters: string;
  file_size: number;
  file_path: string; // Normalized virtual path, e.g. "/sata11/my/data/..."
  file_modify_time: number;
  category_name: string;
  is_system: 0 | 1 | number;
  is_dir: 0 | 1 | number;
  category_id: string;
  have_read?: 0 | 1 | number;
  read_time?: number;
  read_chapter?: string;
  read_chapter_id?: string;
  read_page?: string;
  read_progress?: string; // e.g. "18.16%"
  read_progress_ext?: string;
  read_finished?: 0 | 1 | number;
  read_status?: number;
  text_position?: string;
  font_size?: string;
  add_shelf?: 0 | 1 | number;
  pin?: 0 | 1 | number;
}

export interface HomeCategoryGroup {
  category_id: string;
  category_name: string;
  books: BookItem[];
}

/**
 * Parsed JSON stored in BookmarkRecord.bookmark (compatible with ZSpace mobile ZReader).
 */
export interface BookmarkPayload {
  chapterId: string;
  chapterName: string;
  desc: string; // e.g. "18.16%" or snippet
  fileIndex: string; // same as chapterId for EPUB/TXT
  fileProgress: string; // "0".."1" fraction within chapter
  pageIndex: string; // 0-based page index as string
  textPosition: string;
  time: string; // epoch ms as string
}

export interface BookmarkRecord {
  bookmark_id: number;
  book_id: string;
  category_id: string;
  bookmark: string; // JSON-encoded BookmarkPayload
  created_on: number;
  updated_on: number;
}

export interface ReadRecordInput {
  category_id: string;
  book_id: string;
  read_chapter: string;
  read_chapter_id: string;
  read_page: string;
  read_progress: string; // e.g. "18.16%"
  read_finished: '0' | '1';
  text_position: string;
  font_size: string;
  read_progress_ext?: string;
}

export interface AuthUser {
  username: string;
  nickname?: string;
  avatar?: string;
}

export interface LoginRequest {
  nasUrl?: string;
  username?: string;
  password?: string;
  token?: string;
}

export interface SessionResponse {
  authenticated: boolean;
  user?: AuthUser;
  nasUrl: string;
  nasName?: string;
  nasUrlLocked?: boolean;
  message?: string;
}

export type BookFormat = 'txt' | 'epub' | 'mobi' | 'unknown';

export interface BookChapter {
  id: string; // 0-based index as string, matches ZReader read_chapter_id
  index: number;
  title: string;
  html: string;
  plainText: string;
  charCount: number;
  charOffset: number; // cumulative char offset before this chapter
}

export interface ParsedBook {
  format: BookFormat;
  title: string;
  author: string;
  coverUrl?: string;
  chapters: BookChapter[];
  totalChars: number;
  cleanup: () => void; // revokes any created Blob URLs
}

export type ReaderTheme = 'paper' | 'white' | 'sage' | 'night';
export type ReaderFont = 'serif' | 'kai' | 'sans';
export type ReaderLayout = 'paged-auto' | 'paged-single' | 'paged-double' | 'scroll';

export interface ReaderSettings {
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number; // 14..28
  lineHeight: number; // 1.5..2.2
  contentWidth: number; // 680..1100
  layout: ReaderLayout;
  textIndent?: boolean;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'sans',
  fontSize: 18,
  lineHeight: 1.9,
  contentWidth: 800,
  layout: 'paged-auto',
  textIndent: true,
};

export interface ParsedBookMeta {
  displayTitle: string;
  author: string;
  format: BookFormat;
}
