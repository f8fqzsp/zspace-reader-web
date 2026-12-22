import { describe, expect, it } from 'vitest';
import {
  AUTO_DOUBLE_MIN_WIDTH,
  DOUBLE_MIN_STAGE_WIDTH,
  resolveEffectiveLayout,
  resolveTapZone,
} from './readerLayout';

describe('resolveEffectiveLayout', () => {
  it('keeps scroll and paged-single regardless of width', () => {
    expect(resolveEffectiveLayout('scroll', 1920)).toBe('scroll');
    expect(resolveEffectiveLayout('scroll', 600)).toBe('scroll');
    expect(resolveEffectiveLayout('paged-single', 1920)).toBe('paged-single');
    expect(resolveEffectiveLayout('paged-single', 600)).toBe('paged-single');
  });

  it('auto adapts between double and single column at threshold', () => {
    expect(resolveEffectiveLayout('paged-auto', 1920)).toBe('paged-double');
    expect(resolveEffectiveLayout('paged-auto', 1440)).toBe('paged-double');
    expect(resolveEffectiveLayout('paged-auto', AUTO_DOUBLE_MIN_WIDTH)).toBe('paged-double');
    expect(resolveEffectiveLayout('paged-auto', AUTO_DOUBLE_MIN_WIDTH - 1)).toBe('paged-single');
    expect(resolveEffectiveLayout('paged-auto', 960)).toBe('paged-single');
    expect(resolveEffectiveLayout('paged-auto', 800)).toBe('paged-single');
  });

  it('falls back to single column when explicit paged-double is too narrow', () => {
    expect(resolveEffectiveLayout('paged-double', DOUBLE_MIN_STAGE_WIDTH)).toBe('paged-double');
    expect(resolveEffectiveLayout('paged-double', DOUBLE_MIN_STAGE_WIDTH - 1)).toBe('paged-single');
    expect(resolveEffectiveLayout('paged-double', 760)).toBe('paged-single');
  });
});

describe('resolveTapZone', () => {
  it('splits book sheet horizontally into left 1/3, center 1/3, right 1/3', () => {
    expect(resolveTapZone(100, 0, 900)).toBe('prev');
    expect(resolveTapZone(299, 0, 900)).toBe('prev');
    expect(resolveTapZone(300, 0, 900)).toBe('center');
    expect(resolveTapZone(450, 0, 900)).toBe('center');
    expect(resolveTapZone(600, 0, 900)).toBe('center');
    expect(resolveTapZone(601, 0, 900)).toBe('next');
    expect(resolveTapZone(890, 0, 900)).toBe('next');
  });

  it('handles non-zero rectLeft and invalid widths', () => {
    expect(resolveTapZone(200, 100, 600)).toBe('prev');
    expect(resolveTapZone(400, 100, 600)).toBe('center');
    expect(resolveTapZone(650, 100, 600)).toBe('next');
    expect(resolveTapZone(100, 0, 0)).toBe('center');
    expect(resolveTapZone(100, 0, -50)).toBe('center');
  });
});
