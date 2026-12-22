import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookmarkPlus,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  List,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  RotateCw,
  ScrollText,
  Search,
  Sun,
  Type,
} from 'lucide-react';
import {
  DEFAULT_READER_SETTINGS,
  type BookChapter,
  type BookItem,
  type BookmarkPayload,
  type BookmarkRecord,
  type ParsedBook,
  type ReadRecordInput,
  type ReaderFont,
  type ReaderLayout,
  type ReaderSettings,
  type ReaderTheme,
} from '../../shared/contracts';
import {
  addBookmark,
  deleteBookmark,
  formatFileSize,
  formatProgressPercent,
  getBookmarks,
  getBookRecord,
  parseBookMeta,
  parseProgressPercent,
  saveReadRecord,
  saveReadRecordBeacon,
} from '../lib/api';
import { loadBook } from '../lib/bookLoader';
import { resolveEffectiveLayout, resolveTapZone } from '../lib/readerLayout';
import { ReaderSettingsPanel } from './ReaderSettingsPanel';
import { ReaderSidebar, type ReaderSidebarTab } from './ReaderSidebar';
import '../styles/reader.css';

export interface ReaderViewProps {
  book: BookItem;
  onBack: () => void;
}

const SETTINGS_STORAGE_KEY = 'zspace_reader_settings_v3';
const PAGE_GAP = 64;
const WHEEL_COOLDOWN_MS = 260;
const SYNC_DEBOUNCE_MS = 3000;
const EMPTY_CHAPTERS: BookChapter[] = [];

type SyncStatus = 'saved' | 'saving' | 'dirty';

interface LoadState {
  phase: 'downloading' | 'converting' | 'parsing';
  percent: number | null;
  loadedBytes: number;
  totalBytes: number;
  message: string;
  error: string | null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function errorMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : '';
  return message || fallback;
}

function loadReaderSettings(): ReaderSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_READER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReaderSettings> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_READER_SETTINGS;

    const theme: ReaderTheme =
      parsed.theme === 'paper' ||
      parsed.theme === 'white' ||
      parsed.theme === 'sage' ||
      parsed.theme === 'night'
        ? parsed.theme
        : DEFAULT_READER_SETTINGS.theme;
    const font: ReaderFont =
      parsed.font === 'serif' || parsed.font === 'kai' || parsed.font === 'sans'
        ? parsed.font
        : DEFAULT_READER_SETTINGS.font;
    const layout: ReaderLayout =
      parsed.layout === 'paged-auto' ||
      parsed.layout === 'scroll' ||
      parsed.layout === 'paged-single' ||
      parsed.layout === 'paged-double'
        ? parsed.layout
        : DEFAULT_READER_SETTINGS.layout;
    const fontSize =
      typeof parsed.fontSize === 'number'
        ? Math.round(clamp(parsed.fontSize, 14, 28))
        : DEFAULT_READER_SETTINGS.fontSize;
    const lineHeight =
      typeof parsed.lineHeight === 'number'
        ? Math.round(clamp(parsed.lineHeight, 1.5, 2.2) * 100) / 100
        : DEFAULT_READER_SETTINGS.lineHeight;
    const contentWidth =
      typeof parsed.contentWidth === 'number'
        ? Math.round(clamp(parsed.contentWidth, 680, 1100))
        : DEFAULT_READER_SETTINGS.contentWidth;
    const textIndent =
      typeof parsed.textIndent === 'boolean'
        ? parsed.textIndent
        : DEFAULT_READER_SETTINGS.textIndent;

    return { theme, font, fontSize, lineHeight, contentWidth, layout, textIndent };
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

function recordKey(input: ReadRecordInput): string {
  return [
    input.read_chapter_id,
    input.read_page,
    input.text_position,
    input.read_progress,
    input.read_finished,
    input.font_size,
  ].join('|');
}

function chapterIndexAtFraction(
  chapters: BookChapter[],
  totalChars: number,
  fraction: number,
): number {
  if (!chapters.length) return 0;
  if (totalChars <= 0) return 0;
  const target = clamp01(fraction) * totalChars;
  let lo = 0;
  let hi = chapters.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const chapter = chapters[mid];
    if (chapter.charOffset + chapter.charCount <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function mergeRecord(base: BookItem, record: BookItem): BookItem {
  if (!record || typeof record !== 'object') return base;
  const merged: BookItem = { ...base };
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value === '') continue;
    (merged as unknown as Record<string, unknown>)[key] = value;
  }
  return merged;
}

function resolveRestore(
  record: BookItem,
  parsed: ParsedBook,
): { chapterIndex: number; fraction: number } {
  const chapters = parsed.chapters;
  if (!chapters.length) return { chapterIndex: 0, fraction: 0 };

  const progress = parseProgressPercent(record.read_progress);
  const progressFraction = progress > 0 ? progress / 100 : 0;

  let index = Number.parseInt(record.read_chapter_id ?? '', 10);
  if (!Number.isFinite(index) || index < 0 || index >= chapters.length) {
    index = chapterIndexAtFraction(chapters, parsed.totalChars, progressFraction);
  }

  const chapter = chapters[index];
  let fraction = 0;
  const textPosition = Number.parseFloat(record.text_position ?? '');
  if (Number.isFinite(textPosition) && textPosition >= 0 && chapter.charCount > 0) {
    fraction = textPosition / chapter.charCount;
  } else if (progressFraction > 0 && parsed.totalChars > 0) {
    const globalPos = progressFraction * parsed.totalChars;
    fraction = chapter.charCount > 0 ? (globalPos - chapter.charOffset) / chapter.charCount : 0;
  }
  return { chapterIndex: index, fraction: clamp01(fraction) };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return target.isContentEditable;
}

const ChapterBody = memo(function ChapterBody({ chapter }: { chapter: BookChapter }) {
  const hasHeading = /<h[1-3]\b/i.test(chapter.html || '');
  return (
    <article className="reader-chapter">
      {!hasHeading && <h1 className="reader-chapter-title">{chapter.title}</h1>}
      <div
        className="reader-content"
        dangerouslySetInnerHTML={{ __html: chapter.html || '' }}
      />
    </article>
  );
});

export function ReaderView({ book, onBack }: ReaderViewProps) {
  /* ---- Settings ---- */
  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());

  /* ---- Book loading ---- */
  const [parsed, setParsed] = useState<ParsedBook | null>(null);
  const [loadState, setLoadState] = useState<LoadState>({
    phase: 'downloading',
    percent: null,
    loadedBytes: 0,
    totalBytes: 0,
    message: '正在准备书籍…',
    error: null,
  });
  const [retryTick, setRetryTick] = useState(0);

  /* ---- Reading position ---- */
  const [chapterIndex, setChapterIndex] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [pageStride, setPageStride] = useState(0);
  const [pagedReady, setPagedReady] = useState(false);
  const [scrollFraction, setScrollFraction] = useState(0);
  const [positionVersion, setPositionVersion] = useState(0);
  const [stageWidth, setStageWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );

  /* ---- Data & UI ---- */
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<ReaderSidebarTab>('toc');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('saved');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  /* ---- Refs ---- */
  const parsedRef = useRef<ParsedBook | null>(null);
  const recordRef = useRef<BookItem>(book);
  const currentFractionRef = useRef(0);
  const latestInputRef = useRef<ReadRecordInput | null>(null);
  const lastSentKeyRef = useRef('');
  const exitSavedRef = useRef(false);
  const userInteractedRef = useRef(false);
  const columnsRef = useRef(1);
  const layoutRef = useRef<ReaderLayout>(settings.layout);
  const sidebarOpenRef = useRef(false);
  const settingsOpenRef = useRef(false);
  const bookmarkReqSeqRef = useRef(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageViewportRef = useRef<HTMLDivElement | null>(null);
  const pageColumnsRef = useRef<HTMLDivElement | null>(null);

  const measureRafRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const suppressScrollRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastWheelTurnRef = useRef(0);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => undefined);
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);

  /* ---- Toast ---- */
  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2200);
  }, []);

  /* ---- Chrome stays calm & reachable ---- */
  const wakeChrome = useCallback(() => {
    /* intentionally no-op: top/bottom chrome remains steadily visible */
  }, []);

  /* ---- Position restore ---- */
  const applyRestore = useCallback((pb: ParsedBook, record: BookItem) => {
    const restored = resolveRestore(record, pb);
    currentFractionRef.current = restored.fraction;
    setChapterIndex(restored.chapterIndex);
    setPageIndex(0);
    setPagedReady(false);
    setScrollFraction(restored.fraction);
    setPositionVersion((value) => value + 1);
  }, []);

  /* ---- Record building ---- */
  const buildRecordFor = useCallback(
    (pb: ParsedBook, idx: number, within: number, page: number): ReadRecordInput | null => {
      const chapter = pb.chapters[idx];
      if (!chapter) return null;
      const fraction = clamp01(within);
      const globalFraction =
        pb.totalChars > 0
          ? clamp01((chapter.charOffset + fraction * chapter.charCount) / pb.totalChars)
          : 0;
      const finished = idx === pb.chapters.length - 1 && fraction >= 0.985;
      return {
        category_id: book.category_id,
        book_id: book.book_id,
        read_chapter: chapter.title,
        read_chapter_id: String(idx),
        read_page: settings.layout === 'scroll' ? '0' : String(Math.max(0, page)),
        read_progress: formatProgressPercent(globalFraction * 100),
        read_finished: finished ? '1' : '0',
        text_position: String(Math.round(fraction * chapter.charCount)),
        font_size: String(settings.fontSize),
      };
    },
    [book.category_id, book.book_id, settings.layout, settings.fontSize],
  );

  /* ---- Pagination measurement ---- */
  const measurePaged = useCallback(() => {
    const viewport = pageViewportRef.current;
    const inner = pageColumnsRef.current;
    if (!viewport || !inner) return;
    const width = viewport.clientWidth;
    if (width <= 0) return;
    const cols = columnsRef.current;
    const gap = cols === 2 ? PAGE_GAP : 0;
    const stride = cols === 2 ? width + gap : width;
    const scrollWidth = inner.scrollWidth;
    const pages = Math.max(1, Math.ceil((scrollWidth - 4) / stride));
    setPageStride(stride);
    setTotalPages(pages);
    const fraction = clamp01(currentFractionRef.current);
    const nextPage =
      pages <= 1
        ? 0
        : Math.min(pages - 1, Math.max(0, Math.round(fraction * (pages - 1))));
    if (pages > 1) {
      currentFractionRef.current = nextPage / (pages - 1);
    }
    setPageIndex(nextPage);
    setPagedReady(true);
  }, []);

  const scheduleMeasure = useCallback(() => {
    if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current);
    measureRafRef.current = requestAnimationFrame(() => {
      measureRafRef.current = null;
      measurePaged();
    });
  }, [measurePaged]);

  /* ---- Derived values ---- */
  const meta = useMemo(
    () => parseBookMeta(book.title || book.file_path || ''),
    [book.title, book.file_path],
  );
  const displayTitle = parsed?.title || meta.displayTitle || book.title || '未命名书籍';
  const author = parsed?.author || meta.author;

  const chapters = parsed?.chapters ?? EMPTY_CHAPTERS;
  const chapter = chapters[chapterIndex] ?? null;

  const withinFraction =
    settings.layout === 'scroll'
      ? clamp01(scrollFraction)
      : pagedReady
        ? totalPages <= 1
          ? 0
          : clamp01(currentFractionRef.current)
        : clamp01(currentFractionRef.current);

  const globalFraction =
    parsed && chapter && parsed.totalChars > 0
      ? clamp01((chapter.charOffset + withinFraction * chapter.charCount) / parsed.totalChars)
      : 0;
  const progressPercent = globalFraction * 100;
  const progressLabel = formatProgressPercent(progressPercent);

  const effectiveLayout = resolveEffectiveLayout(settings.layout, stageWidth);
  const columns = effectiveLayout === 'paged-double' ? 2 : 1;
  const layoutMode = settings.layout === 'scroll' ? 'scroll' : 'paged';

  columnsRef.current = columns;
  layoutRef.current = settings.layout;
  sidebarOpenRef.current = sidebarOpen;
  settingsOpenRef.current = settingsOpen;

  const currentRecord = parsed
    ? buildRecordFor(
        parsed,
        chapterIndex,
        withinFraction,
        settings.layout === 'scroll' ? 0 : pageIndex,
      )
    : null;
  const currentRecordKey = currentRecord ? recordKey(currentRecord) : '';
  const syncLabel =
    syncStatus === 'saved' ? '已同步' : syncStatus === 'saving' ? '同步中…' : '未保存';

  const sheetHalfWidth =
    settings.layout === 'scroll'
      ? Math.round((settings.contentWidth + 144) / 2)
      : effectiveLayout === 'paged-double'
        ? 640
        : 456;

  const readerStyle = {
    '--reader-font-size': `${settings.fontSize}px`,
    '--reader-line-height': String(settings.lineHeight),
    '--reader-content-width': `${settings.contentWidth}px`,
    '--reader-sheet-half': `${sheetHalfWidth}px`,
  } as CSSProperties;

  const toggleNightMode = () => {
    const nextTheme: ReaderTheme = settings.theme === 'night' ? 'paper' : 'night';
    handleSettingsChange({ ...settings, theme: nextTheme });
  };

  const toggleLayoutMode = () => {
    const nextLayout: ReaderLayout =
      settings.layout === 'scroll' ? 'paged-auto' : 'scroll';
    handleSettingsChange({ ...settings, layout: nextLayout });
  };

  /* ---- Settings ---- */
  const handleSettingsChange = (next: ReaderSettings) => {
    if (
      next.layout !== settings.layout ||
      next.fontSize !== settings.fontSize ||
      next.lineHeight !== settings.lineHeight ||
      next.font !== settings.font
    ) {
      if (next.layout !== 'scroll') setPagedReady(false);
    }
    setSettings(next);
  };

  /* ---- Navigation ---- */
  const goToChapter = useCallback((index: number, fraction = 0) => {
    const pb = parsedRef.current;
    if (!pb || !pb.chapters.length) return;
    const target = Math.max(0, Math.min(pb.chapters.length - 1, Math.round(index)));
    const frac = clamp01(fraction);
    userInteractedRef.current = true;
    currentFractionRef.current = frac;
    setChapterIndex(target);
    setPageIndex(0);
    setPagedReady(false);
    if (layoutRef.current === 'scroll') setScrollFraction(frac);
    setPositionVersion((value) => value + 1);
  }, []);

  const goToPage = (next: number) => {
    if (!parsed) return;
    userInteractedRef.current = true;
    const clamped = Math.max(0, Math.min(Math.max(0, totalPages - 1), next));
    if (totalPages > 1) {
      currentFractionRef.current = clamped / (totalPages - 1);
    }
    setPageIndex(clamped);
  };

  const handleNext = () => {
    const pb = parsedRef.current;
    if (!pb || !pb.chapters.length) return;
    wakeChrome();
    if (layoutRef.current === 'scroll') {
      const el = scrollRef.current;
      if (el) {
        const max = el.scrollHeight - el.clientHeight;
        if (max > 0 && el.scrollTop < max - 4) {
          userInteractedRef.current = true;
          const step = Math.max(120, el.clientHeight * 0.82);
          if (typeof el.scrollBy === 'function') el.scrollBy({ top: step, behavior: 'smooth' });
          else el.scrollTop += step;
          return;
        }
      }
      if (chapterIndex < pb.chapters.length - 1) goToChapter(chapterIndex + 1, 0);
      return;
    }
    if (pageIndex < totalPages - 1) {
      goToPage(pageIndex + 1);
      return;
    }
    if (chapterIndex < pb.chapters.length - 1) {
      goToChapter(chapterIndex + 1, 0);
    } else {
      showToast('已是最后一页');
    }
  };

  const handlePrev = () => {
    const pb = parsedRef.current;
    if (!pb || !pb.chapters.length) return;
    wakeChrome();
    if (layoutRef.current === 'scroll') {
      const el = scrollRef.current;
      if (el) {
        const max = el.scrollHeight - el.clientHeight;
        if (max > 0 && el.scrollTop > 4) {
          userInteractedRef.current = true;
          const step = Math.max(120, el.clientHeight * 0.82);
          if (typeof el.scrollBy === 'function') el.scrollBy({ top: -step, behavior: 'smooth' });
          else el.scrollTop -= step;
          return;
        }
      }
      if (chapterIndex > 0) goToChapter(chapterIndex - 1, 1);
      return;
    }
    if (pageIndex > 0) {
      goToPage(pageIndex - 1);
      return;
    }
    if (chapterIndex > 0) {
      goToChapter(chapterIndex - 1, 1);
    } else {
      showToast('已是第一页');
    }
  };

  const handleProgressChange = (value: number) => {
    const pb = parsedRef.current;
    if (!pb || !pb.chapters.length || pb.totalChars <= 0) return;
    const targetFraction = clamp01(value / 100);
    const targetPos = targetFraction * pb.totalChars;
    const idx = chapterIndexAtFraction(pb.chapters, pb.totalChars, targetFraction);
    const targetChapter = pb.chapters[idx];
    const within =
      targetChapter && targetChapter.charCount > 0
        ? clamp01((targetPos - targetChapter.charOffset) / targetChapter.charCount)
        : 0;
    goToChapter(idx, within);
  };

  /* ---- Scroll handling ---- */
  const handleScroll = () => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const max = el.scrollHeight - el.clientHeight;
      const fraction = max > 0 ? clamp01(el.scrollTop / max) : 0;
      currentFractionRef.current = fraction;
      setScrollFraction(fraction);
      if (!suppressScrollRef.current) userInteractedRef.current = true;
    });
  };

  /* ---- Bookmarks ---- */
  const handleAddBookmark = async () => {
    if (!parsed || !chapter) return;
    const within = clamp01(withinFraction);
    const payload: BookmarkPayload = {
      chapterId: String(chapterIndex),
      chapterName: chapter.title,
      desc: progressLabel,
      fileIndex: String(chapterIndex),
      fileProgress: within.toFixed(4),
      pageIndex: String(settings.layout === 'scroll' ? 0 : pageIndex),
      textPosition: String(Math.round(within * chapter.charCount)),
      time: String(Date.now()),
    };
    try {
      await addBookmark(book.book_id, book.category_id, payload);
      showToast('已添加书签');
      try {
        const seq = bookmarkReqSeqRef.current + 1;
        bookmarkReqSeqRef.current = seq;
        const list = await getBookmarks(book.book_id, book.category_id);
        if (bookmarkReqSeqRef.current === seq) setBookmarks(list);
      } catch {
        /* 刷新列表失败时保留现有列表 */
      }
    } catch (err) {
      showToast(errorMessage(err, '添加书签失败'));
    }
  };

  const handleDeleteBookmark = async (id: number) => {
    try {
      await deleteBookmark(book.book_id, book.category_id, [id]);
      setBookmarks((prev) => prev.filter((item) => item.bookmark_id !== id));
      showToast('已删除书签');
    } catch (err) {
      showToast(errorMessage(err, '删除书签失败'));
    }
  };

  const handleJumpBookmark = (payload: BookmarkPayload) => {
    const pb = parsedRef.current;
    if (!pb || !pb.chapters.length) return;
    let index = Number.parseInt(payload.chapterId || payload.fileIndex, 10);
    if (!Number.isFinite(index) || index < 0 || index >= pb.chapters.length) {
      index = Number.parseInt(payload.fileIndex, 10);
    }
    if (!Number.isFinite(index) || index < 0 || index >= pb.chapters.length) index = 0;
    const targetChapter = pb.chapters[index];

    let fraction = Number.parseFloat(payload.fileProgress);
    if (!Number.isFinite(fraction)) {
      const tp = Number.parseFloat(payload.textPosition);
      if (Number.isFinite(tp) && targetChapter && targetChapter.charCount > 0) {
        fraction = tp / targetChapter.charCount;
      } else if (targetChapter && /%/.test(payload.desc) && pb.totalChars > 0) {
        const globalPos = (parseProgressPercent(payload.desc) / 100) * pb.totalChars;
        fraction =
          targetChapter.charCount > 0
            ? (globalPos - targetChapter.charOffset) / targetChapter.charCount
            : 0;
      } else {
        fraction = 0;
      }
    }
    goToChapter(index, clamp01(fraction));
    setSidebarOpen(false);
  };

  /* ---- Sidebar ---- */
  const toggleSidebarTab = (tab: ReaderSidebarTab) => {
    wakeChrome();
    if (sidebarOpen && sidebarTab === tab) {
      setSidebarOpen(false);
      return;
    }
    setSidebarTab(tab);
    setSidebarOpen(true);
    setSettingsOpen(false);
  };

  const handleSelectChapter = (index: number) => {
    goToChapter(index, 0);
    setSidebarOpen(false);
  };

  const handleJumpSearchResult = (index: number, query: string) => {
    const pb = parsedRef.current;
    if (!pb) return;
    const targetChapter = pb.chapters[index];
    let fraction = 0;
    if (targetChapter && query) {
      const pos = (targetChapter.plainText || '').toLowerCase().indexOf(query.toLowerCase());
      if (pos >= 0 && targetChapter.charCount > 0) fraction = pos / targetChapter.charCount;
    }
    goToChapter(index, clamp01(fraction));
    setSidebarOpen(false);
  };

  const toggleSettings = () => {
    wakeChrome();
    const next = !settingsOpen;
    setSettingsOpen(next);
    if (next) setSidebarOpen(false);
  };

  /* ---- Fullscreen ---- */
  const toggleFullscreen = () => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      } else if (typeof document.documentElement.requestFullscreen === 'function') {
        void document.documentElement.requestFullscreen().catch(() => {
          showToast('当前环境不支持全屏');
        });
      } else {
        showToast('当前环境不支持全屏');
      }
    } catch {
      showToast('当前环境不支持全屏');
    }
  };

  /* ---- Back / retry ---- */
  const handleBack = () => {
    const input = currentRecord ?? latestInputRef.current;
    if (input) {
      saveReadRecordBeacon(input);
      exitSavedRef.current = true;
    }
    onBack();
  };

  const handleRetry = () => {
    setRetryTick((value) => value + 1);
  };

  /* ---- Wheel page turning (paged modes) ---- */
  wheelHandlerRef.current = (event: WheelEvent) => {
    if (layoutRef.current === 'scroll') return;
    if (sidebarOpenRef.current || settingsOpenRef.current) return;
    if (event.ctrlKey || event.metaKey) return;
    const delta =
      Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 8) return;
    event.preventDefault();
    const now = Date.now();
    if (now - lastWheelTurnRef.current < WHEEL_COOLDOWN_MS) return;
    lastWheelTurnRef.current = now;
    if (delta > 0) handleNext();
    else handlePrev();
  };

  /* ---- Edge-click page turning (~outer 1/3 zones) ---- */
  const handleSheetPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      pointerDownPosRef.current = null;
      return;
    }
    pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
  };

  const handleSheetClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (sidebarOpen || settingsOpen) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, textarea, select, label, nav')) return;
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (down) {
      const dx = event.clientX - down.x;
      const dy = event.clientY - down.y;
      if (Math.hypot(dx, dy) > 6) return;
    }
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) return;

    const rect = event.currentTarget.getBoundingClientRect();
    const zone = resolveTapZone(event.clientX, rect.left, rect.width);
    if (zone === 'prev') handlePrev();
    else if (zone === 'next') handleNext();
  };

  /* ---- Keyboard shortcuts ---- */
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    const key = event.key;
    if (key === 'ArrowLeft' || key === 'PageUp') {
      event.preventDefault();
      handlePrev();
      return;
    }
    if (key === 'ArrowRight' || key === 'PageDown' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      handleNext();
      return;
    }
    const lower = key.toLowerCase();
    if (lower === 't') {
      event.preventDefault();
      toggleSidebarTab('toc');
      return;
    }
    if (lower === 'b') {
      event.preventDefault();
      void handleAddBookmark();
      return;
    }
    if (lower === 'f') {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if (key === 'Escape') {
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (sidebarOpen) {
        setSidebarOpen(false);
      }
    }
  };

  /* ---- Effects ---- */

  /* Persist settings */
  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }, [settings]);

  /* Load book (abort + cleanup Blob URLs) */
  useEffect(() => {
    let disposed = false;
    let localParsed: ParsedBook | null = null;
    const controller = new AbortController();

    parsedRef.current = null;
    setParsed(null);
    setPagedReady(false);
    setLoadState({
      phase: 'downloading',
      percent: null,
      loadedBytes: 0,
      totalBytes: 0,
      message: '正在准备书籍…',
      error: null,
    });

    loadBook(book, {
      signal: controller.signal,
      onProgress: (info) => {
        if (disposed) return;
        setLoadState((prev) => ({
          ...prev,
          phase: info.phase,
          percent: info.percent,
          loadedBytes: info.loadedBytes,
          totalBytes: info.totalBytes,
          message: info.message,
          error: null,
        }));
      },
    })
      .then((pb) => {
        if (disposed) {
          pb.cleanup();
          return;
        }
        localParsed = pb;
        parsedRef.current = pb;
        setParsed(pb);
        applyRestore(pb, recordRef.current);
      })
      .catch((err: unknown) => {
        if (disposed) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setLoadState((prev) => ({
          ...prev,
          error: errorMessage(err, '加载书籍失败，请稍后重试'),
        }));
      });

    return () => {
      disposed = true;
      controller.abort();
      if (localParsed) {
        localParsed.cleanup();
        if (parsedRef.current === localParsed) parsedRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.file_path, book.book_id, book.category_id, retryTick]);

  /* Fetch latest record + bookmarks in parallel (silent fallback) */
  useEffect(() => {
    let cancelled = false;
    recordRef.current = book;
    userInteractedRef.current = false;

    getBookRecord(book.file_path)
      .then((record) => {
        if (cancelled) return;
        const merged = mergeRecord(book, record);
        recordRef.current = merged;
        const pb = parsedRef.current;
        if (pb && !userInteractedRef.current) {
          applyRestore(pb, merged);
        }
      })
      .catch(() => {
        if (cancelled) return;
        recordRef.current = book;
      });

    const bookmarkSeq = bookmarkReqSeqRef.current + 1;
    bookmarkReqSeqRef.current = bookmarkSeq;
    getBookmarks(book.book_id, book.category_id)
      .then((list) => {
        if (!cancelled && bookmarkReqSeqRef.current === bookmarkSeq) setBookmarks(list);
      })
      .catch(() => {
        if (!cancelled && bookmarkReqSeqRef.current === bookmarkSeq) setBookmarks([]);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.file_path, book.book_id, book.category_id, applyRestore]);

  /* Observe stage size (resize -> remeasure pages / recompute scroll fraction) */
  useEffect(() => {
    if (!parsed) return;
    const stage = stageRef.current;
    if (!stage) return;

    const size = { w: stage.clientWidth, h: stage.clientHeight };
    setStageWidth(size.w);
    if (layoutRef.current !== 'scroll') scheduleMeasure();
    if (typeof ResizeObserver === 'undefined') return;

    const handleResize = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      const changed = w !== size.w || h !== size.h;
      size.w = w;
      size.h = h;
      setStageWidth(w);
      if (!changed) return;
      if (layoutRef.current === 'scroll') {
        const el = scrollRef.current;
        if (el) {
          const max = el.scrollHeight - el.clientHeight;
          const fraction = max > 0 ? clamp01(el.scrollTop / max) : 0;
          currentFractionRef.current = fraction;
          setScrollFraction(fraction);
        }
      } else {
        scheduleMeasure();
      }
    };

    const observer = new ResizeObserver(handleResize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [parsed, layoutMode, scheduleMeasure]);

  /* Measure pages after chapter / layout / typography changes */
  useLayoutEffect(() => {
    if (!parsed || settings.layout === 'scroll') return;
    measurePaged();
    scheduleMeasure();
  }, [
    parsed,
    chapterIndex,
    positionVersion,
    settings.layout,
    settings.fontSize,
    settings.lineHeight,
    settings.font,
    effectiveLayout,
    columns,
    measurePaged,
    scheduleMeasure,
  ]);

  /* Restore / keep scroll position */
  useLayoutEffect(() => {
    if (!parsed || settings.layout !== 'scroll') return;
    const el = scrollRef.current;
    if (!el) return;
    const target = clamp01(currentFractionRef.current);
    suppressScrollRef.current = true;
    const max = el.scrollHeight - el.clientHeight;
    el.scrollTop = max > 0 ? target * max : 0;
    const actual = max > 0 ? clamp01(el.scrollTop / max) : 0;
    currentFractionRef.current = actual;
    setScrollFraction(actual);
    if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressScrollRef.current = false;
    }, 140);
  }, [
    parsed,
    chapterIndex,
    positionVersion,
    settings.layout,
    settings.fontSize,
    settings.lineHeight,
    settings.font,
    settings.contentWidth,
  ]);

  /* Clamp pageIndex safety net */
  useEffect(() => {
    if (settings.layout === 'scroll') return;
    if (pageIndex > totalPages - 1) {
      const clamped = Math.max(0, totalPages - 1);
      if (totalPages > 1) currentFractionRef.current = clamped / (totalPages - 1);
      setPageIndex(clamped);
    }
  }, [pageIndex, totalPages, settings.layout]);

  /* Keep latest record input for debounce / pagehide / unmount */
  useEffect(() => {
    latestInputRef.current = currentRecord;
  });

  /* Restore 后用当前 recordKey 初始化 lastSentKeyRef，避免未交互就覆盖远端进度 */
  useEffect(() => {
    if (!parsed || !currentRecordKey) return;
    if (userInteractedRef.current) return;
    lastSentKeyRef.current = currentRecordKey;
  }, [parsed, currentRecordKey]);

  /* Debounced progress save (3s) */
  useEffect(() => {
    if (!currentRecordKey) return;
    if (currentRecordKey === lastSentKeyRef.current) {
      setSyncStatus((prev) => (prev === 'saved' ? prev : 'saved'));
      return;
    }
    setSyncStatus((prev) => (prev === 'dirty' ? prev : 'dirty'));
    const timer = window.setTimeout(() => {
      const input = latestInputRef.current;
      if (!input) return;
      const key = recordKey(input);
      if (key === lastSentKeyRef.current) {
        setSyncStatus('saved');
        return;
      }
      setSyncStatus('saving');
      saveReadRecord(input)
        .then(() => {
          const latest = latestInputRef.current;
          if (latest && recordKey(latest) === key) {
            lastSentKeyRef.current = key;
            setSyncStatus('saved');
          }
        })
        .catch(() => {
          const latest = latestInputRef.current;
          if (!latest || recordKey(latest) === key) setSyncStatus('dirty');
        });
    }, SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [currentRecordKey]);

  /* Beacon on pagehide */
  useEffect(() => {
    const handlePageHide = () => {
      const input = latestInputRef.current;
      if (input) saveReadRecordBeacon(input);
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, []);

  /* Beacon on unmount (if not already saved on back) */
  useEffect(
    () => () => {
      if (exitSavedRef.current) return;
      const input = latestInputRef.current;
      if (input) saveReadRecordBeacon(input);
    },
    [],
  );

  /* Global keyboard shortcuts */
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  /* Mouse wheel listener (non-passive so paged mode can preventDefault) */
  useEffect(() => {
    if (!parsed || settings.layout === 'scroll') return;
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => wheelHandlerRef.current(event);
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [parsed, settings.layout]);

  /* Keep refs in sync */
  useEffect(() => {
    sidebarOpenRef.current = sidebarOpen;
    settingsOpenRef.current = settingsOpen;
  }, [sidebarOpen, settingsOpen]);

  /* Fullscreen state */
  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    onChange();
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  /* Cleanup timers / rAF */
  useEffect(
    () => () => {
      if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current);
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    },
    [],
  );

  /* ---- Loading / Error view ---- */
  if (!parsed) {
    const percent = loadState.percent;
    const bytesText =
      loadState.totalBytes > 0
        ? `${formatFileSize(loadState.loadedBytes)} / ${formatFileSize(loadState.totalBytes)}`
        : loadState.loadedBytes > 0
          ? formatFileSize(loadState.loadedBytes)
          : '';
    return (
      <div
        className="reader"
        data-reader-theme={settings.theme}
        data-reader-layout={settings.layout}
        data-reader-font={settings.font}
        style={readerStyle}
      >
        <div className="reader-loading">
          <div className="reader-loading-card">
            <span className="reader-loading-mark" aria-hidden="true">
              <BookOpen size={26} />
            </span>
            <h2 className="reader-loading-title">{displayTitle}</h2>
            {author && <p className="reader-loading-author">{author}</p>}

            {loadState.error ? (
              <>
                <div className="reader-loading-error" role="alert">
                  <AlertCircle size={16} />
                  <span>{loadState.error}</span>
                </div>
                <div className="reader-loading-actions">
                  <button type="button" className="reader-btn-primary" onClick={handleRetry}>
                    <RotateCw size={15} />
                    重试
                  </button>
                  <button type="button" className="reader-btn-ghost" onClick={handleBack}>
                    返回书库
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="reader-loading-message" role="status" aria-live="polite">
                  <Loader2 size={16} className="spin" />
                  <span>{loadState.message}</span>
                </div>
                <div className="reader-loading-bar" aria-hidden="true">
                  {percent !== null ? (
                    <span style={{ width: `${clamp(percent, 0, 100)}%` }} />
                  ) : (
                    <span className="indeterminate" />
                  )}
                </div>
                <p className="reader-loading-hint">
                  {percent !== null ? `已完成 ${Math.round(percent)}%` : '请稍候…'}
                  {bytesText ? ` · ${bytesText}` : ''}
                </p>
                <div className="reader-loading-actions">
                  <button type="button" className="reader-btn-ghost" onClick={handleBack}>
                    返回书库
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  /* ---- Reader view ---- */
  const canGoPrev =
    settings.layout === 'scroll' ? chapterIndex > 0 : pageIndex > 0 || chapterIndex > 0;
  const canGoNext =
    settings.layout === 'scroll'
      ? chapterIndex < chapters.length - 1
      : pageIndex < totalPages - 1 || chapterIndex < chapters.length - 1;

  return (
    <div
      className="reader"
      data-reader-theme={settings.theme}
      data-reader-layout={effectiveLayout}
      data-reader-font={settings.font}
      data-reader-indent={settings.textIndent === false ? 'false' : 'true'}
      style={readerStyle}
    >
      <header className="reader-topbar">
        <div className="reader-topbar-inner">
          <button
            type="button"
            className="reader-back-btn"
            onClick={handleBack}
            title="返回书库"
            aria-label="返回书库"
          >
            <ArrowLeft size={16} />
            <span>返回书库</span>
          </button>

          <div className="reader-title-block">
            <span className="reader-book-title" title={displayTitle}>
              {displayTitle}
            </span>
            {chapter?.title && (
              <span className="reader-chapter-now" title={chapter.title}>
                {chapter.title}
              </span>
            )}
          </div>

          <div className="reader-topbar-spacer" />

          <span
            className={`reader-sync-badge is-${syncStatus}`}
            title="阅读进度同步状态"
            role="status"
            aria-live="polite"
          >
            <span className="reader-sync-dot" aria-hidden="true" />
            {syncLabel}
          </span>
        </div>
      </header>

      {settings.layout === 'scroll' ? (
        <div className="reader-stage" ref={stageRef}>
          <div className="reader-scroll" ref={scrollRef} onScroll={handleScroll}>
            <div
              className="reader-paper-sheet"
              style={{ maxWidth: `${settings.contentWidth + 144}px` }}
              onPointerDown={handleSheetPointerDown}
              onClick={handleSheetClick}
            >
              <div className="reader-sheet-meta">
                <span className="reader-sheet-meta-title" title={displayTitle}>
                  {displayTitle}
                </span>
                <span className="reader-sheet-meta-count">
                  第 {chapterIndex + 1} / {chapters.length} 章
                </span>
              </div>

              {chapter && <ChapterBody chapter={chapter} />}

              <nav className="reader-chapter-nav" aria-label="章节切换">
                <button
                  type="button"
                  disabled={chapterIndex <= 0}
                  onClick={() => goToChapter(chapterIndex - 1, 0)}
                >
                  <ChevronLeft size={15} />
                  上一章
                </button>
                <span className="reader-chapter-nav-info">
                  {progressLabel} · 第 {chapterIndex + 1} / {chapters.length} 章
                </span>
                <button
                  type="button"
                  disabled={chapterIndex >= chapters.length - 1}
                  onClick={() => goToChapter(chapterIndex + 1, 0)}
                >
                  下一章
                  <ChevronRight size={15} />
                </button>
              </nav>
            </div>
          </div>
        </div>
      ) : (
        <div className="reader-stage" ref={stageRef}>
          <div className="reader-page-frame">
            <button
              type="button"
              className="reader-page-arrow prev"
              disabled={!canGoPrev}
              onClick={handlePrev}
              title="上一页 (←)"
              aria-label="上一页"
            >
              <ChevronLeft size={22} />
            </button>

            <div
              className="reader-page-sheet"
              data-layout={effectiveLayout}
              onPointerDown={handleSheetPointerDown}
              onClick={handleSheetClick}
            >
              <div
                className="reader-page-viewport"
                ref={pageViewportRef}
                data-layout={effectiveLayout}
                onLoadCapture={() => {
                  if (layoutRef.current !== 'scroll') scheduleMeasure();
                }}
              >
                <div
                  className="reader-page-columns"
                  ref={pageColumnsRef}
                  data-columns={columns}
                  style={{ transform: `translateX(-${pageIndex * pageStride}px)` }}
                >
                  {chapter && <ChapterBody chapter={chapter} />}
                </div>
              </div>
            </div>

            <button
              type="button"
              className="reader-page-arrow next"
              disabled={!canGoNext}
              onClick={handleNext}
              title="下一页 (→)"
              aria-label="下一页"
            >
              <ChevronRight size={22} />
            </button>
          </div>
        </div>
      )}

      {/* Right-side floating vertical action dock */}
      <nav className="reader-dock" aria-label="阅读工具栏">
        <button
          type="button"
          className={`reader-dock-btn${sidebarOpen && sidebarTab === 'toc' ? ' active' : ''}`}
          onClick={() => toggleSidebarTab('toc')}
          title="目录 (T)"
          aria-label="目录"
        >
          <List size={18} />
        </button>
        <button
          type="button"
          className="reader-dock-btn"
          onClick={() => void handleAddBookmark()}
          title="添加书签 (B)"
          aria-label="添加书签"
        >
          <BookmarkPlus size={18} />
          {bookmarks.length > 0 && (
            <span className="reader-dock-badge" aria-hidden="true">
              {bookmarks.length > 99 ? '99' : bookmarks.length}
            </span>
          )}
        </button>
        <button
          type="button"
          className={`reader-dock-btn${sidebarOpen && sidebarTab === 'search' ? ' active' : ''}`}
          onClick={() => toggleSidebarTab('search')}
          title="书内搜索"
          aria-label="书内搜索"
        >
          <Search size={18} />
        </button>
        <button
          type="button"
          className={`reader-dock-btn${settingsOpen ? ' active' : ''}`}
          onClick={toggleSettings}
          title="排版与主题设置"
          aria-label="阅读设置"
        >
          <Type size={18} />
        </button>
        <span className="reader-dock-divider" aria-hidden="true" />
        <button
          type="button"
          className={`reader-dock-btn${settings.theme === 'night' ? ' active' : ''}`}
          onClick={toggleNightMode}
          title={settings.theme === 'night' ? '切换为羊皮纸日间' : '切换为夜间模式'}
          aria-label="切换日夜间模式"
        >
          {settings.theme === 'night' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button
          type="button"
          className={`reader-dock-btn${settings.layout !== 'scroll' ? ' active' : ''}`}
          onClick={toggleLayoutMode}
          title={
            settings.layout === 'scroll'
              ? '切换为智能翻页（自动单双栏）'
              : '切换为滚动阅读'
          }
          aria-label="切换布局"
        >
          {settings.layout === 'scroll' ? <Columns2 size={18} /> : <ScrollText size={18} />}
        </button>
        <button
          type="button"
          className="reader-dock-btn"
          onClick={toggleFullscreen}
          title={isFullscreen ? '退出全屏 (F)' : '全屏阅读 (F)'}
          aria-label={isFullscreen ? '退出全屏' : '全屏'}
        >
          {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
      </nav>

      <footer className="reader-bottombar">
        <div className="reader-bottombar-inner">
          <button
            type="button"
            className="reader-bottom-nav-btn"
            disabled={chapterIndex <= 0}
            onClick={() => goToChapter(chapterIndex - 1, 0)}
            title="上一章"
          >
            <ChevronLeft size={14} />
            <span>上一章</span>
          </button>

          <div className="reader-progress-wrap">
            <input
              className="reader-progress-range"
              type="range"
              min={0}
              max={100}
              step={0.01}
              value={Number(progressPercent.toFixed(2))}
              onChange={(event) => handleProgressChange(Number(event.target.value))}
              style={{ '--reader-progress-fill': `${progressPercent}%` } as CSSProperties}
              aria-label="阅读进度"
            />
          </div>

          <span className="reader-progress-text">{progressLabel}</span>

          {settings.layout !== 'scroll' && (
            <span className="reader-page-indicator">
              {Math.min(pageIndex + 1, Math.max(1, totalPages))} / {Math.max(1, totalPages)}
            </span>
          )}

          <button
            type="button"
            className="reader-bottom-nav-btn"
            disabled={chapterIndex >= chapters.length - 1}
            onClick={() => goToChapter(chapterIndex + 1, 0)}
            title="下一章"
          >
            <span>下一章</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </footer>

      <ReaderSidebar
        open={sidebarOpen}
        activeTab={sidebarTab}
        onTabChange={setSidebarTab}
        onClose={() => setSidebarOpen(false)}
        chapters={chapters}
        currentChapterIndex={chapterIndex}
        onSelectChapter={handleSelectChapter}
        bookmarks={bookmarks}
        onJumpBookmark={handleJumpBookmark}
        onAddBookmark={() => void handleAddBookmark()}
        onDeleteBookmark={(id) => void handleDeleteBookmark(id)}
        onJumpSearchResult={handleJumpSearchResult}
      />

      {settingsOpen && (
        <>
          <div
            className="reader-panel-backdrop"
            onClick={() => setSettingsOpen(false)}
            aria-hidden="true"
          />
          <ReaderSettingsPanel
            settings={settings}
            effectiveLayout={effectiveLayout}
            onChange={handleSettingsChange}
            onClose={() => setSettingsOpen(false)}
          />
        </>
      )}

      {toast && (
        <div className="reader-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export default ReaderView;
