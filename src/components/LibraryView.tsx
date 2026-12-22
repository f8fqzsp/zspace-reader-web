import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Folder,
  FolderOpen,
  LayoutGrid,
  Library,
  Loader2,
  LogOut,
  Menu,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import {
  addToBookshelf,
  getBooks,
  getBooksFolder,
  getBookshelf,
  getCategories,
  getRecentlyRead,
  logout,
  refreshCategory,
  removeFromBookshelf,
  removePin,
  searchBooks,
  setPin,
} from '../lib/api';
import type { BookItem, CategoryItem, PaginatedList, SessionResponse } from '../../shared/contracts';
import { BookCard } from './BookCard';
import '../styles/app.css';

const PAGE_SIZE = 30;

type ViewKind = 'shelf' | 'recent' | 'category';
type SortKey = 'default' | 'read' | 'modified' | 'title';
type FormatKey = 'all' | 'epub' | 'txt' | 'mobi';
type BrowseMode = 'grid' | 'folder';

const SORT_OPTIONS: { key: SortKey; label: string; sortField?: string; order?: string }[] = [
  { key: 'default', label: '默认' },
  { key: 'read', label: '最近阅读', sortField: 'read_time', order: 'desc' },
  { key: 'modified', label: '修改时间', sortField: 'file_modify_time', order: 'desc' },
  { key: 'title', label: '书名', sortField: 'title', order: 'asc' },
];

const FORMAT_OPTIONS: { key: FormatKey; label: string; ext?: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'epub', label: 'EPUB', ext: 'epub' },
  { key: 'txt', label: 'TXT', ext: 'txt' },
  { key: 'mobi', label: 'MOBI', ext: 'mobi' },
];

export interface LibraryViewProps {
  session: SessionResponse;
  onOpenBook: (book: BookItem) => void;
  onLogout: () => void;
}

function basename(path: string): string {
  const parts = (path || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || '未命名文件夹';
}

function errorMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : '';
  return message || fallback;
}

function SkeletonGrid({ count = 15 }: { count?: number }) {
  return (
    <div className="skeleton-grid" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div className="skeleton-card" key={index}>
          <div className="skeleton-cover skeleton-block" />
          <div className="skeleton-line skeleton-block w-80" />
          <div className="skeleton-line skeleton-block w-55" />
          <div className="skeleton-line skeleton-block w-40" />
        </div>
      ))}
    </div>
  );
}

export function LibraryView({ session, onOpenBook, onLogout }: LibraryViewProps) {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);

  const [activeView, setActiveView] = useState<ViewKind>('shelf');
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [browseMode, setBrowseMode] = useState<BrowseMode>('grid');
  const [folderPath, setFolderPath] = useState('');

  const [formatFilter, setFormatFilter] = useState<FormatKey>('all');
  const [sortKey, setSortKey] = useState<SortKey>('default');

  const [searchInput, setSearchInput] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');

  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedList<BookItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [toast, setToast] = useState<string | null>(null);
  const [refreshingCategory, setRefreshingCategory] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [jumpInput, setJumpInput] = useState('');

  const toastTimer = useRef<number | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  /* ---- Load categories once ---- */
  useEffect(() => {
    let cancelled = false;
    getCategories()
      .then((list) => {
        if (cancelled) return;
        setCategories(list);
        setActiveCategoryId((prev) => prev ?? list[0]?.category_id ?? null);
      })
      .catch(() => {
        if (!cancelled) setCategories([]);
      })
      .finally(() => {
        if (!cancelled) setCategoriesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---- Search debounce (350ms) ---- */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchKeyword(searchInput.trim());
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  /* ---- Reset to page 1 whenever the query shape changes ---- */
  useEffect(() => {
    setPage(1);
  }, [activeView, activeCategoryId, browseMode, formatFilter, sortKey, searchKeyword]);

  const categoryId = activeView === 'category' && !searchKeyword ? activeCategoryId : null;

  /* ---- Fetch current list ---- */
  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const sortOption = SORT_OPTIONS.find((option) => option.key === sortKey) ?? SORT_OPTIONS[0];
        const sortParams: { sort_field?: string; order?: string } = sortOption.sortField
          ? { sort_field: sortOption.sortField, order: sortOption.order }
          : {};
        const ext = FORMAT_OPTIONS.find((option) => option.key === formatFilter)?.ext;
        const base = { page, page_size: PAGE_SIZE, ...sortParams };

        let result: PaginatedList<BookItem>;
        if (searchKeyword) {
          result = await searchBooks({ keyword: searchKeyword, ...base });
        } else if (activeView === 'shelf') {
          result = await getBookshelf(base);
        } else if (activeView === 'recent') {
          result = await getRecentlyRead(base);
        } else if (!categoryId) {
          result = { count: 0, list: [] };
        } else if (browseMode === 'folder') {
          result = await getBooksFolder({
            category_id: categoryId,
            file_path: folderPath || undefined,
            file_ext: ext,
            ...base,
          });
        } else {
          result = await getBooks({ category_id: categoryId, file_ext: ext, ...base });
        }

        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(errorMessage(err, '加载失败，请检查网络连接后重试'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [activeView, categoryId, browseMode, folderPath, formatFilter, sortKey, searchKeyword, page, reloadTick]);

  const total = data?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  /* ---- Clamp page & scroll to top on navigation ---- */
  useEffect(() => {
    if (!loading && data && page > totalPages) setPage(totalPages);
  }, [loading, data, page, totalPages]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [page, activeView, searchKeyword, activeCategoryId, browseMode]);

  /* ---- Derived lists ---- */
  const isFolderMode = activeView === 'category' && browseMode === 'folder' && !searchKeyword;

  const dirItems = useMemo(() => {
    if (!isFolderMode) return [] as BookItem[];
    return (data?.list ?? []).filter((item) => item.is_dir === 1);
  }, [data, isFolderMode]);

  const bookItems = useMemo(() => {
    const list = data?.list ?? [];
    if (!isFolderMode) return list;
    return list.filter((item) => item.is_dir !== 1);
  }, [data, isFolderMode]);

  const folderSegments = useMemo(() => folderPath.split('/').filter(Boolean), [folderPath]);

  const activeCategory = categories.find((item) => item.category_id === activeCategoryId) ?? null;
  const categoryName = activeCategory?.category_name || '书库';

  const nasLabel = session.nasName || session.nasUrl;
  const userName = session.user?.nickname || session.user?.username || '极空间用户';
  const avatarLetter = (userName.trim().charAt(0) || '极').toUpperCase();

  const showCategoryTools = activeView === 'category' && !searchKeyword;

  const viewTitle = searchKeyword
    ? `搜索 “${searchKeyword}”`
    : activeView === 'shelf'
      ? '我的书架'
      : activeView === 'recent'
        ? '最近阅读'
        : categoryName;

  /* ---- Navigation handlers ---- */
  const closeSidebarOnNarrow = () => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1080) setSidebarOpen(false);
  };

  const handleSelectView = (kind: ViewKind) => {
    setActiveView(kind);
    setSearchInput('');
    setSearchKeyword('');
    setFolderPath('');
    closeSidebarOnNarrow();
  };

  const handleSelectCategory = (id: string) => {
    setActiveView('category');
    setActiveCategoryId(id);
    setFolderPath('');
    setSearchInput('');
    setSearchKeyword('');
    closeSidebarOnNarrow();
  };

  const handleChangeBrowseMode = (mode: BrowseMode) => {
    setBrowseMode(mode);
    setFolderPath('');
  };

  const commitSearch = () => {
    setSearchKeyword(searchInput.trim());
  };

  const clearSearch = () => {
    setSearchInput('');
    setSearchKeyword('');
  };

  /* ---- Folder navigation ---- */
  const enterFolder = (dir: BookItem) => {
    if (!dir.file_path) return;
    setFolderPath(dir.file_path);
    setPage(1);
  };

  const goToSegment = (index: number) => {
    const next = index < 0 ? '' : `/${folderSegments.slice(0, index + 1).join('/')}`;
    setFolderPath(next);
    setPage(1);
  };

  /* ---- Refresh category ---- */
  const handleRefreshCategory = async () => {
    if (!activeCategoryId || refreshingCategory) return;
    setRefreshingCategory(true);
    try {
      await refreshCategory(activeCategoryId);
      showToast('分类目录已刷新');
      setReloadTick((tick) => tick + 1);
    } catch (err) {
      showToast(errorMessage(err, '刷新失败，请稍后重试'));
    } finally {
      setRefreshingCategory(false);
    }
  };

  /* ---- Optimistic shelf / pin operations ---- */
  const updateBookLocal = (bookId: string, patch: Partial<BookItem>) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            list: prev.list.map((item) => (item.book_id === bookId ? { ...item, ...patch } : item)),
          }
        : prev,
    );
  };

  const handleToggleShelf = async (book: BookItem) => {
    const onShelf = book.add_shelf === 1;
    try {
      if (onShelf) {
        await removeFromBookshelf(book.category_id, book.book_id);
        updateBookLocal(book.book_id, { add_shelf: 0 });
        if (activeView === 'shelf' && !searchKeyword) setReloadTick((tick) => tick + 1);
        showToast('已移出书架');
      } else {
        await addToBookshelf(book.category_id, book.book_id);
        updateBookLocal(book.book_id, { add_shelf: 1 });
        showToast('已加入书架');
      }
    } catch (err) {
      showToast(errorMessage(err, '操作失败，请稍后重试'));
    }
  };

  const handleTogglePin = async (book: BookItem) => {
    const pinned = book.pin === 1;
    try {
      if (pinned) {
        await removePin(book.category_id, book.book_id);
        updateBookLocal(book.book_id, { pin: 0 });
        showToast('已取消置顶');
      } else {
        await setPin(book.category_id, book.book_id);
        updateBookLocal(book.book_id, { pin: 1 });
        showToast('已置顶');
      }
    } catch (err) {
      showToast(errorMessage(err, '操作失败，请稍后重试'));
    }
  };

  /* ---- Logout ---- */
  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      /* 即使服务端登出失败也返回登录页 */
    }
    onLogout();
  };

  /* ---- Pagination ---- */
  const goToPage = (target: number) => {
    const next = Math.min(Math.max(1, target), totalPages);
    if (next !== page) setPage(next);
  };

  const handleJumpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = Number.parseInt(jumpInput, 10);
    if (Number.isFinite(parsed)) goToPage(parsed);
    setJumpInput('');
  };

  const handleNavKeyDown = (event: KeyboardEvent<HTMLDivElement>, action: () => void) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      action();
    }
  };

  const emptyCopy = searchKeyword
    ? {
        title: '未找到相关书籍',
        desc: `没有与 “${searchKeyword}” 匹配的书籍，试试更换关键词或清空搜索。`,
      }
    : activeView === 'shelf'
      ? { title: '书架还是空的', desc: '在书库中挑选喜欢的书，点击封面右上角的书签即可加入书架。' }
      : activeView === 'recent'
        ? { title: '暂无阅读记录', desc: '打开任意一本书开始阅读后，最近阅读会记录在这里。' }
        : isFolderMode && folderPath
          ? { title: '此文件夹为空', desc: '当前目录下没有可显示的书籍，可返回上级目录继续浏览。' }
          : { title: '这里还没有书', desc: '当前分类下暂无书籍，可点击左侧分类旁的刷新按钮同步 NAS 书库。' };

  return (
    <div className={`library${sidebarOpen ? '' : ' sidebar-hidden'}`}>
      <aside className="sidebar" aria-label="导航栏">
        <div className="sidebar-brand">
          <span className="brand-logo" aria-hidden="true">
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4H8a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2V5.5Z" />
              <path d="M22 5.5A1.5 1.5 0 0 0 20.5 4H16a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7V5.5Z" />
            </svg>
          </span>
          <span className="brand-text">
            <span className="brand-name">极阅读</span>
            <span className="nas-name" title={nasLabel}>
              {nasLabel}
            </span>
          </span>
        </div>

        <div className="sidebar-scroll">
          <div className="nav-section-label">常用视图</div>

          <div
            className={`nav-item${activeView === 'shelf' && !searchKeyword ? ' active' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => handleSelectView('shelf')}
            onKeyDown={(e) => handleNavKeyDown(e, () => handleSelectView('shelf'))}
          >
            <Library size={17} className="nav-icon" />
            <span className="nav-text">我的书架</span>
          </div>

          <div
            className={`nav-item${activeView === 'recent' && !searchKeyword ? ' active' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => handleSelectView('recent')}
            onKeyDown={(e) => handleNavKeyDown(e, () => handleSelectView('recent'))}
          >
            <Clock size={17} className="nav-icon" />
            <span className="nav-text">最近阅读</span>
          </div>

          <div className="sidebar-divider" />
          <div className="nav-section-label">书库分类</div>

          {categories.map((cat) => {
            const active = activeView === 'category' && activeCategoryId === cat.category_id;
            return (
              <div
                key={cat.category_id}
                className={`nav-item${active ? ' active' : ''}`}
                role="button"
                tabIndex={0}
                title={cat.category_name}
                onClick={() => handleSelectCategory(cat.category_id)}
                onKeyDown={(e) => handleNavKeyDown(e, () => handleSelectCategory(cat.category_id))}
              >
                <Folder size={17} className="nav-icon" />
                <span className="nav-text">{cat.category_name}</span>
                {active && (
                  <button
                    type="button"
                    className={`nav-refresh${refreshingCategory ? ' spinning' : ''}`}
                    title="刷新该分类"
                    aria-label="刷新该分类"
                    disabled={refreshingCategory}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRefreshCategory();
                    }}
                  >
                    {refreshingCategory ? (
                      <Loader2 size={14} className="spin" />
                    ) : (
                      <RotateCw size={14} />
                    )}
                  </button>
                )}
              </div>
            );
          })}

          {categoriesLoaded && categories.length === 0 && (
            <p className="sidebar-empty">暂无分类</p>
          )}
        </div>

        <div className="sidebar-footer">
          <span className="avatar" aria-hidden="true">
            {avatarLetter}
          </span>
          <span className="user-meta">
            <span className="user-name" title={userName}>
              {userName}
            </span>
            <span className="user-sub">{session.user?.username ? `@${session.user.username}` : nasLabel}</span>
          </span>
          <button
            type="button"
            className="logout-btn"
            title="退出登录"
            aria-label="退出登录"
            onClick={() => void handleLogout()}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>

      <div className="library-main">
        <header className="toolbar">
          <button
            type="button"
            className="icon-btn"
            title={sidebarOpen ? '收起侧栏' : '展开侧栏'}
            aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
            onClick={() => setSidebarOpen((prev) => !prev)}
          >
            <Menu size={19} />
          </button>

          <div className="search-box">
            <Search size={16} className="search-icon" aria-hidden="true" />
            <input
              className="search-input"
              type="text"
              placeholder="搜索书名、作者…"
              aria-label="搜索书籍"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitSearch();
                }
              }}
            />
            {searchInput && (
              <button
                type="button"
                className="search-clear"
                title="清除搜索"
                aria-label="清除搜索"
                onClick={clearSearch}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="toolbar-spacer" />

          {showCategoryTools && (
            <div className="filter-pills" role="group" aria-label="格式筛选">
              {FORMAT_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={`pill${formatFilter === option.key ? ' active' : ''}`}
                  onClick={() => setFormatFilter(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}

          <select
            className="sort-select"
            aria-label="排序方式"
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>

          {showCategoryTools && (
            <div className="view-switch" role="group" aria-label="视图切换">
              <button
                type="button"
                className={`view-switch-btn${browseMode === 'grid' ? ' active' : ''}`}
                title="书籍网格"
                onClick={() => handleChangeBrowseMode('grid')}
              >
                <LayoutGrid size={15} />
                <span>书籍网格</span>
              </button>
              <button
                type="button"
                className={`view-switch-btn${browseMode === 'folder' ? ' active' : ''}`}
                title="文件夹目录"
                onClick={() => handleChangeBrowseMode('folder')}
              >
                <Folder size={15} />
                <span>文件夹目录</span>
              </button>
            </div>
          )}
        </header>

        <main className="library-content" ref={contentRef}>
          <div className={`content-inner${loading && data ? ' is-refreshing' : ''}`}>
            <div className="content-header">
              <h2 className="content-title">{viewTitle}</h2>
              {!loading && !error && (
                <span className="content-count">共 {total.toLocaleString('zh-CN')} 本</span>
              )}
            </div>

            {isFolderMode && (
              <nav className="breadcrumb" aria-label="文件夹路径">
                <button
                  type="button"
                  className={`crumb-item${folderSegments.length === 0 ? ' current' : ''}`}
                  onClick={() => goToSegment(-1)}
                >
                  <FolderOpen size={14} />
                  <span>{categoryName}</span>
                </button>
                {folderSegments.map((segment, index) => (
                  <Fragment key={`${segment}-${index}`}>
                    <span className="crumb-sep" aria-hidden="true">
                      <ChevronRight size={13} />
                    </span>
                    <button
                      type="button"
                      className={`crumb-item${index === folderSegments.length - 1 ? ' current' : ''}`}
                      onClick={() => goToSegment(index)}
                    >
                      {segment}
                    </button>
                  </Fragment>
                ))}
              </nav>
            )}

            {loading && !data ? (
              <SkeletonGrid />
            ) : error ? (
              <div className="state-block is-error" role="alert">
                <span className="state-icon">
                  <AlertCircle size={28} />
                </span>
                <h3 className="state-title">加载失败</h3>
                <p className="state-desc">{error}</p>
                <button
                  type="button"
                  className="state-btn"
                  onClick={() => setReloadTick((tick) => tick + 1)}
                >
                  <RotateCw size={14} />
                  重试
                </button>
              </div>
            ) : (
              <>
                {isFolderMode && dirItems.length > 0 && (
                  <div className="dir-grid">
                    {dirItems.map((dir) => (
                      <button
                        key={dir.book_id || dir.file_path}
                        type="button"
                        className="dir-card"
                        title={dir.title || dir.file_path}
                        onClick={() => enterFolder(dir)}
                      >
                        <span className="dir-card-icon" aria-hidden="true">
                          <Folder size={18} />
                        </span>
                        <span className="dir-card-name">
                          {dir.title || basename(dir.file_path)}
                        </span>
                        <ChevronRight size={16} className="dir-card-arrow" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}

                {bookItems.length > 0 ? (
                  <div className="books-grid">
                    {bookItems.map((book) => (
                      <BookCard
                        key={book.book_id || book.file_path}
                        book={book}
                        onOpen={onOpenBook}
                        onToggleShelf={handleToggleShelf}
                        onTogglePin={handleTogglePin}
                      />
                    ))}
                  </div>
                ) : dirItems.length === 0 ? (
                  <div className="state-block">
                    <span className="state-icon" aria-hidden="true">
                      <BookOpen size={28} />
                    </span>
                    <h3 className="state-title">{emptyCopy.title}</h3>
                    <p className="state-desc">{emptyCopy.desc}</p>
                    {isFolderMode && folderPath && (
                      <button
                        type="button"
                        className="state-btn"
                        onClick={() => goToSegment(-1)}
                      >
                        返回分类根目录
                      </button>
                    )}
                  </div>
                ) : null}

                {total > 0 && (
                  <nav className="pagination" aria-label="分页">
                    <button
                      type="button"
                      className="page-btn"
                      disabled={page <= 1 || loading}
                      onClick={() => goToPage(page - 1)}
                    >
                      <ChevronLeft size={15} />
                      上一页
                    </button>
                    <span className="page-info">
                      第 <strong>{page}</strong> / {totalPages} 页
                    </span>
                    <span className="page-total">共 {total.toLocaleString('zh-CN')} 本</span>
                    <button
                      type="button"
                      className="page-btn"
                      disabled={page >= totalPages || loading}
                      onClick={() => goToPage(page + 1)}
                    >
                      下一页
                      <ChevronRight size={15} />
                    </button>
                    <form className="page-jump" onSubmit={handleJumpSubmit}>
                      <span>跳至</span>
                      <input
                        className="page-jump-input"
                        type="number"
                        min={1}
                        max={totalPages}
                        inputMode="numeric"
                        aria-label="跳转页码"
                        value={jumpInput}
                        onChange={(e) => setJumpInput(e.target.value)}
                      />
                      <span>页</span>
                      <button type="submit" className="page-btn">
                        前往
                      </button>
                    </form>
                  </nav>
                )}
              </>
            )}
          </div>
        </main>
      </div>

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export default LibraryView;
