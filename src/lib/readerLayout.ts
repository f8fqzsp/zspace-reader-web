import type { ReaderLayout } from '../../shared/contracts';

export type EffectiveReaderLayout = 'scroll' | 'paged-single' | 'paged-double';
export type ReaderTapZone = 'prev' | 'next' | 'center';

export const AUTO_DOUBLE_MIN_WIDTH = 1120;
export const DOUBLE_MIN_STAGE_WIDTH = 980;

export function resolveEffectiveLayout(
  layout: ReaderLayout,
  stageWidth: number,
): EffectiveReaderLayout {
  if (layout === 'scroll') return 'scroll';
  if (layout === 'paged-single') return 'paged-single';
  if (layout === 'paged-double') {
    return stageWidth >= DOUBLE_MIN_STAGE_WIDTH ? 'paged-double' : 'paged-single';
  }
  // 'paged-auto': adapt between double and single columns based on viewport width
  return stageWidth >= AUTO_DOUBLE_MIN_WIDTH ? 'paged-double' : 'paged-single';
}

export function resolveTapZone(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): ReaderTapZone {
  if (!Number.isFinite(rectWidth) || rectWidth <= 0) return 'center';
  const ratio = (clientX - rectLeft) / rectWidth;
  if (ratio < 1 / 3) return 'prev';
  if (ratio > 2 / 3) return 'next';
  return 'center';
}
