import { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Search, Trash2, X } from 'lucide-react';
import type {
  BookChapter,
  BookmarkPayload,
  BookmarkRecord,
} from '../../shared/contracts';

export type ReaderSidebarTab = 'toc' | 'bookmarks' | 'search';

export interface ReaderSidebarProps {
  open: boolean;
  activeTab: ReaderSidebarTab;
  onTabChange: (tab: ReaderSidebarTab) => void;
  onClose: () => void;
  chapters: BookChapter[];
  currentChapterIndex: number;
  onSelectChapter: (index: number) => void;
  bookmarks: BookmarkRecord[];
  onJumpBookmark: (bm: BookmarkPayload) => void;
  onAddBookmark: () => void;
  onDeleteBookmark: (id: number) => void;
  onJumpSearchResult: (chapterIndex: number, query: string) => void;
}

const TABS: { value: ReaderSidebarTab; label: string }[] = [
  { value: 'toc', label: '目录' },
  { value: 'bookmarks', label: '书签' },
  { value: 'search', label: '搜索' },
];

const MAX_SEARCH_RESULTS = 100;

interface ParsedBookmark {
  record: BookmarkRecord;
  payload: BookmarkPayload;
  progressText: string;
  timeText: string;
  snippet: string;
}

interface SearchHit {
  key: string;
  chapterIndex: number;
  chapterTitle: string;
  before: string;
  match: string;
  after: string;
}

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function parseBookmarkRecord(record: BookmarkRecord): BookmarkPayload | null {
  try {
    const raw: unknown = JSON.parse(record.bookmark);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    return {
      chapterId: asString(obj.chapterId),
      chapterName: asString(obj.chapterName),
      desc: asString(obj.desc),
      fileIndex: asString(obj.fileIndex),
      fileProgress: asString(obj.fileProgress),
      pageIndex: asString(obj.pageIndex),
      textPosition: asString(obj.textPosition),
      time: asString(obj.time),
    };
  } catch {
    return null;
  }
}

function resolveProgressText(payload: BookmarkPayload): string {
  const desc = payload.desc.trim();
  if (desc && /%/.test(desc) && desc.length <= 16) return desc;
  const frac = Number.parseFloat(payload.fileProgress);
  if (Number.isFinite(frac)) {
    const pct = Math.min(100, Math.max(0, frac * 100));
    return `${pct.toFixed(1)}%`;
  }
  const match = /-?\d+(?:\.\d+)?/.exec(desc);
  return match ? `${match[0]}%` : '';
}

function resolveTimeText(payload: BookmarkPayload, record: BookmarkRecord): string {
  let ts = Number.parseFloat(payload.time);
  if (!Number.isFinite(ts) || ts <= 0) ts = record.created_on;
  if (!Number.isFinite(ts) || ts <= 0) ts = record.updated_on;
  if (!Number.isFinite(ts) || ts <= 0) return '';
  if (ts < 1e11) ts *= 1000;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function ReaderSidebar({
  open,
  activeTab,
  onTabChange,
  onClose,
  chapters,
  currentChapterIndex,
  onSelectChapter,
  bookmarks,
  onJumpBookmark,
  onAddBookmark,
  onDeleteBookmark,
  onJumpSearchResult,
}: ReaderSidebarProps) {
  const [tocFilter, setTocFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const activeChapterRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  /* ---- Search debounce (keeps typing responsive on large books) ---- */
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => setSearchQuery(trimmed), 160);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  /* ---- Auto scroll active chapter into view ---- */
  useEffect(() => {
    if (!open || activeTab !== 'toc') return;
    const raf = requestAnimationFrame(() => {
      const node = activeChapterRef.current;
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, activeTab, currentChapterIndex, tocFilter, chapters]);

  /* ---- Focus search input when opening search tab ---- */
  useEffect(() => {
    if (!open || activeTab !== 'search') return;
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [open, activeTab]);

  /* ---- Clear filters when sidebar closes ---- */
  useEffect(() => {
    if (open) return;
    setTocFilter('');
    setSearchInput('');
    setSearchQuery('');
  }, [open]);

  const filteredChapters = useMemo(() => {
    const keyword = tocFilter.trim().toLowerCase();
    const list = chapters.map((chapter, index) => ({ chapter, index }));
    if (!keyword) return list;
    return list.filter(({ chapter, index }) => {
      const title = (chapter.title || '').toLowerCase();
      return title.includes(keyword) || String(index + 1) === keyword;
    });
  }, [chapters, tocFilter]);

  const parsedBookmarks = useMemo<ParsedBookmark[]>(() => {
    const result: ParsedBookmark[] = [];
    for (const record of bookmarks) {
      const payload = parseBookmarkRecord(record);
      if (!payload) continue;
      const progressText = resolveProgressText(payload);
      const timeText = resolveTimeText(payload, record);
      const desc = payload.desc.trim();
      const snippet = desc && !/%$/.test(desc) ? desc : '';
      result.push({ record, payload, progressText, timeText, snippet });
    }
    result.sort((a, b) => {
      const ta = Number.parseFloat(a.payload.time) || a.record.created_on || 0;
      const tb = Number.parseFloat(b.payload.time) || b.record.created_on || 0;
      return tb - ta;
    });
    return result;
  }, [bookmarks]);

  const searchResult = useMemo(() => {
    const query = searchQuery;
    if (!query) return { hits: [] as SearchHit[], truncated: false };
    const lowerQuery = query.toLowerCase();
    const hits: SearchHit[] = [];
    let truncated = false;

    for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
      const chapter = chapters[chapterIndex];
      const text = chapter.plainText || '';
      if (!text) continue;
      const lowerText = text.toLowerCase();
      let from = 0;
      for (;;) {
        const matchIndex = lowerText.indexOf(lowerQuery, from);
        if (matchIndex < 0) break;
        if (hits.length >= MAX_SEARCH_RESULTS) {
          truncated = true;
          break;
        }
        const start = Math.max(0, matchIndex - 28);
        const end = Math.min(text.length, matchIndex + query.length + 44);
        const beforeRaw = text.slice(start, matchIndex).replace(/\s+/g, ' ');
        const afterRaw = text.slice(matchIndex + query.length, end).replace(/\s+/g, ' ');
        hits.push({
          key: `${chapterIndex}-${matchIndex}`,
          chapterIndex,
          chapterTitle: chapter.title || `第 ${chapterIndex + 1} 章`,
          before: `${start > 0 ? '…' : ''}${beforeRaw}`,
          match: text.slice(matchIndex, matchIndex + query.length),
          after: `${afterRaw}${end < text.length ? '…' : ''}`,
        });
        from = matchIndex + Math.max(1, query.length);
      }
      if (truncated) break;
    }
    return { hits, truncated };
  }, [chapters, searchQuery]);

  return (
    <>
      <div
        className={`reader-sidebar-backdrop${open ? ' open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={`reader-sidebar${open ? ' open' : ''}`}
        aria-label="阅读导航"
        aria-hidden={!open}
      >
        <div className="reader-sidebar-header">
          <div className="reader-sidebar-tabs" role="tablist" aria-label="侧栏功能">
            {TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.value}
                className={`reader-sidebar-tab${activeTab === tab.value ? ' active' : ''}`}
                onClick={() => onTabChange(tab.value)}
              >
                {tab.label}
                {tab.value === 'bookmarks' && bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="reader-sidebar-close"
            onClick={onClose}
            aria-label="关闭侧栏"
            title="关闭侧栏"
          >
            <X size={17} />
          </button>
        </div>

        <div className="reader-sidebar-body">
          {activeTab === 'toc' && (
            <>
              <div className="reader-toc-filter">
                <div className="reader-input-wrap">
                  <Search size={14} className="reader-input-icon" aria-hidden="true" />
                  <input
                    className="reader-input"
                    type="text"
                    placeholder="筛选章节标题或序号…"
                    aria-label="筛选章节"
                    value={tocFilter}
                    onChange={(event) => setTocFilter(event.target.value)}
                  />
                </div>
              </div>
              <div className="reader-toc-list" role="list">
                {filteredChapters.map(({ chapter, index }) => {
                  const active = index === currentChapterIndex;
                  return (
                    <button
                      key={chapter.id || String(index)}
                      type="button"
                      ref={active ? activeChapterRef : undefined}
                      className={`reader-toc-item${active ? ' active' : ''}`}
                      title={chapter.title}
                      onClick={() => onSelectChapter(index)}
                    >
                      <span className="reader-toc-index">{index + 1}</span>
                      <span className="reader-toc-title">{chapter.title || `第 ${index + 1} 章`}</span>
                    </button>
                  );
                })}
                {filteredChapters.length === 0 && (
                  <div className="reader-sidebar-empty">没有匹配的章节</div>
                )}
              </div>
            </>
          )}

          {activeTab === 'bookmarks' && (
            <>
              <button type="button" className="reader-sidebar-action" onClick={onAddBookmark}>
                <BookmarkPlus size={15} />
                添加当前位置书签
              </button>
              {parsedBookmarks.length === 0 ? (
                <div className="reader-sidebar-empty">
                  还没有书签
                  <br />
                  点击上方按钮或按 B 键添加当前位置书签
                </div>
              ) : (
                <div className="reader-bookmark-list">
                  {parsedBookmarks.map(({ record, payload, progressText, timeText, snippet }) => (
                    <div className="reader-bookmark-item" key={record.bookmark_id}>
                      <button
                        type="button"
                        className="reader-bookmark-main"
                        onClick={() => onJumpBookmark(payload)}
                        title="跳转到该书签"
                      >
                        <span className="reader-bookmark-chapter">
                          {payload.chapterName || `第 ${Number.parseInt(payload.chapterId, 10) + 1 || 1} 章`}
                        </span>
                        {snippet && <span className="reader-bookmark-desc">{snippet}</span>}
                        <span className="reader-bookmark-meta">
                          {progressText && (
                            <span className="reader-bookmark-progress">{progressText}</span>
                          )}
                          {timeText && <span>{timeText}</span>}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="reader-bookmark-del"
                        onClick={() => onDeleteBookmark(record.bookmark_id)}
                        aria-label="删除书签"
                        title="删除书签"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {activeTab === 'search' && (
            <>
              <div className="reader-search-box">
                <div className="reader-input-wrap">
                  <Search size={14} className="reader-input-icon" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    className="reader-input"
                    type="text"
                    placeholder="搜索全书内容…"
                    aria-label="书内搜索"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                </div>
              </div>

              {searchQuery ? (
                <>
                  <div className="reader-search-summary">
                    {searchResult.hits.length > 0
                      ? `共找到 ${searchResult.hits.length} 条${searchResult.truncated ? '（仅展示前 100 条）' : ''}`
                      : `未找到 “${searchQuery}” 相关内容`}
                  </div>
                  {searchResult.hits.length > 0 && (
                    <div className="reader-search-results">
                      {searchResult.hits.map((hit) => (
                        <button
                          key={hit.key}
                          type="button"
                          className="reader-search-result"
                          onClick={() => onJumpSearchResult(hit.chapterIndex, searchQuery)}
                        >
                          <span className="reader-search-result-chapter">{hit.chapterTitle}</span>
                          <span className="reader-search-snippet">
                            {hit.before}
                            <mark>{hit.match}</mark>
                            {hit.after}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="reader-sidebar-empty">
                  输入关键词，实时检索全书章节内容
                  <br />
                  最多展示 100 条匹配结果
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
}

export default ReaderSidebar;
