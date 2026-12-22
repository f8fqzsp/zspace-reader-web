import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { BookItem, SessionResponse } from '../shared/contracts';
import { getSession } from './lib/api';
import { LoginView } from './components/LoginView';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';

interface HistoryState {
  view?: 'reader' | 'library';
  book?: BookItem;
}

function readerHash(book: BookItem): string {
  const key = book.book_id || book.file_path || 'book';
  return `#/reader/${encodeURIComponent(key)}`;
}

export function App() {
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [selectedBook, setSelectedBook] = useState<BookItem | null>(null);

  /* ---- Session bootstrap ---- */
  useEffect(() => {
    let cancelled = false;
    getSession()
      .then((result) => {
        if (!cancelled) setSession(result);
      })
      .catch(() => {
        if (!cancelled) setSession({ authenticated: false, nasUrl: '' });
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---- Auth expired handler ---- */
  useEffect(() => {
    const handleAuthExpired = () => {
      setSelectedBook(null);
      setSession((prev) =>
        prev
          ? {
              authenticated: false,
              nasUrl: prev.nasUrl,
              nasName: prev.nasName,
              nasUrlLocked: prev.nasUrlLocked,
            }
          : { authenticated: false, nasUrl: '' },
      );
    };
    window.addEventListener('zreader:auth-expired', handleAuthExpired);
    return () => window.removeEventListener('zreader:auth-expired', handleAuthExpired);
  }, []);

  /* ---- Browser back / forward ---- */
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as HistoryState | null;
      if (state && state.view === 'reader' && state.book) {
        setSelectedBook(state.book);
      } else {
        setSelectedBook(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleOpenBook = useCallback((book: BookItem) => {
    try {
      const state: HistoryState = { view: 'reader', book };
      window.history.pushState(
        state,
        '',
        `${window.location.pathname}${window.location.search}${readerHash(book)}`,
      );
    } catch {
      /* 历史记录不可用时仍正常打开 */
    }
    setSelectedBook(book);
  }, []);

  const handleBackFromReader = useCallback(() => {
    setSelectedBook(null);
    const state = window.history.state as HistoryState | null;
    if (state && state.view === 'reader') {
      try {
        window.history.back();
      } catch {
        /* 忽略 */
      }
    } else {
      try {
        window.history.replaceState(
          { view: 'library' },
          '',
          `${window.location.pathname}${window.location.search}`,
        );
      } catch {
        /* 忽略 */
      }
    }
  }, []);

  const handleLoginSuccess = useCallback((next: SessionResponse) => {
    setSession(next);
  }, []);

  const handleLogout = useCallback(() => {
    setSelectedBook(null);
    setSession((prev) =>
      prev
        ? {
            authenticated: false,
            nasUrl: prev.nasUrl,
            nasName: prev.nasName,
            nasUrlLocked: prev.nasUrlLocked,
          }
        : { authenticated: false, nasUrl: '' },
    );
  }, []);

  if (checkingSession) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          height: '100vh',
          background: 'var(--surface-page)',
          color: 'var(--ink-secondary)',
          fontSize: 13,
          letterSpacing: '0.04em',
        }}
      >
        <Loader2 size={20} className="spin" />
        <span>正在连接极空间…</span>
      </div>
    );
  }

  if (!session || !session.authenticated) {
    return (
      <LoginView
        defaultNasUrl={session?.nasUrl || undefined}
        nasUrlLocked={Boolean(session?.nasUrlLocked)}
        onSuccess={handleLoginSuccess}
      />
    );
  }

  if (selectedBook) {
    return (
      <ReaderView
        key={`${selectedBook.category_id}:${selectedBook.book_id}:${selectedBook.file_path}`}
        book={selectedBook}
        onBack={handleBackFromReader}
      />
    );
  }

  return <LibraryView session={session} onOpenBook={handleOpenBook} onLogout={handleLogout} />;
}

export default App;
