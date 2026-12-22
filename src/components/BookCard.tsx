import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Bookmark, BookmarkCheck, Pin, PinOff } from 'lucide-react';
import {
  formatFileSize,
  getCoverUrl,
  parseBookMeta,
  parseProgressPercent,
} from '../lib/api';
import type { BookItem } from '../../shared/contracts';

export interface BookCardProps {
  book: BookItem;
  onOpen: (book: BookItem) => void;
  onToggleShelf?: (book: BookItem) => void;
  onTogglePin?: (book: BookItem) => void;
}

/** 六种低饱和度典雅书布色：黛青、赭石、松烟绿、绛紫、群青、灰茶 */
const CLOTH_PALETTES = [
  { name: '黛青', base: '#3d5266', deep: '#2a3b4c' },
  { name: '赭石', base: '#9a5a3c', deep: '#7a4429' },
  { name: '松烟绿', base: '#4f6b58', deep: '#39503f' },
  { name: '绛紫', base: '#6e4a60', deep: '#543447' },
  { name: '群青', base: '#46608c', deep: '#324771' },
  { name: '灰茶', base: '#7b6a57', deep: '#5e5040' },
] as const;

const KNOWN_FORMATS = ['EPUB', 'TXT', 'MOBI'] as const;

function hashTitle(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function resolveFormatBadge(book: BookItem, format: string): string | null {
  const upper = format.toUpperCase();
  if ((KNOWN_FORMATS as readonly string[]).includes(upper)) return upper;
  const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(book.file_path || '');
  const ext = match?.[1]?.toUpperCase();
  return ext && (KNOWN_FORMATS as readonly string[]).includes(ext) ? ext : null;
}

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text}%`;
}

function resolveProgress(book: BookItem): { percent: number; label: string; finished: boolean } {
  const raw = parseProgressPercent(book.read_progress);
  const percent = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;

  if (book.read_finished === 1 || percent >= 100) {
    return { percent: 100, label: '已读完', finished: true };
  }
  if (book.have_read === 1 && percent > 0) {
    return { percent, label: formatPercent(percent), finished: false };
  }
  return { percent: 0, label: '未读', finished: false };
}

export function BookCard({ book, onOpen, onToggleShelf, onTogglePin }: BookCardProps) {
  const meta = parseBookMeta(book.title);
  const coverUrl = getCoverUrl(book.cover);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);

  const showCover = Boolean(coverUrl) && failedCoverUrl !== coverUrl;
  const palette = CLOTH_PALETTES[hashTitle(meta.displayTitle || book.title || book.book_id) % CLOTH_PALETTES.length];
  const formatBadge = resolveFormatBadge(book, meta.format);
  const progress = resolveProgress(book);
  const pinned = book.pin === 1;
  const onShelf = book.add_shelf === 1;

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(book);
    }
  };

  const handleShelfClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onToggleShelf?.(book);
  };

  const handlePinClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onTogglePin?.(book);
  };

  return (
    <article
      className="book-card"
      role="button"
      tabIndex={0}
      aria-label={`打开《${meta.displayTitle}》`}
      onClick={() => onOpen(book)}
      onKeyDown={handleKeyDown}
    >
      <div className="book-card-cover">
        {showCover && coverUrl ? (
          <img
            className="book-cover-img"
            src={coverUrl}
            alt={meta.displayTitle}
            loading="lazy"
            draggable={false}
            onError={() => setFailedCoverUrl(coverUrl)}
          />
        ) : (
          <div
            className="book-cloth-cover"
            style={{
              backgroundColor: palette.base,
              backgroundImage: `radial-gradient(rgba(255, 255, 255, 0.06) 1px, transparent 1px), linear-gradient(155deg, ${palette.base} 0%, ${palette.deep} 100%)`,
            }}
            data-cloth={palette.name}
          >
            <div className="cloth-frame">
              <span className="cloth-title">{meta.displayTitle}</span>
              <span className="cloth-rule" aria-hidden="true" />
              <span className="cloth-author">{meta.author || '佚名'}</span>
            </div>
            {formatBadge && <span className="cloth-badge">{formatBadge}</span>}
          </div>
        )}

        {pinned && (
          <span className="pin-flag" title="已置顶" aria-label="已置顶">
            <Pin size={12} strokeWidth={2.4} />
          </span>
        )}

        {(onToggleShelf || onTogglePin) && (
          <div className="card-actions">
            {onToggleShelf && (
              <button
                type="button"
                className={`card-action-btn${onShelf ? ' active' : ''}`}
                title={onShelf ? '移出书架' : '加入书架'}
                aria-label={onShelf ? '移出书架' : '加入书架'}
                onClick={handleShelfClick}
              >
                {onShelf ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}
              </button>
            )}
            {onTogglePin && (
              <button
                type="button"
                className={`card-action-btn${pinned ? ' active' : ''}`}
                title={pinned ? '取消置顶' : '置顶'}
                aria-label={pinned ? '取消置顶' : '置顶'}
                onClick={handlePinClick}
              >
                {pinned ? <PinOff size={15} /> : <Pin size={15} />}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="card-info">
        <h3 className="card-title" title={meta.displayTitle}>
          {meta.displayTitle}
        </h3>
        <p className="card-meta">
          <span>{meta.author || '佚名'}</span>
          <span className="card-meta-dot" aria-hidden="true">
            ·
          </span>
          <span>{formatFileSize(book.file_size)}</span>
        </p>
        <div className="card-progress">
          <span className="card-progress-bar" aria-hidden="true">
            <span
              className={`card-progress-fill${progress.finished ? ' done' : ''}`}
              style={{ width: `${progress.percent}%` }}
            />
          </span>
          <span className={`card-progress-text${progress.finished ? ' done' : ''}`}>
            {progress.label}
          </span>
        </div>
      </div>
    </article>
  );
}

export default BookCard;
