import { describe, expect, it } from 'vitest';
import { fitWindowBounds, sameWindowBounds } from '../../src/main/core/window-bounds';

describe('desktop window bounds', () => {
  it('pulls an oversized window fully back into the active display', () => {
    const fitted = fitWindowBounds(
      { x: 180, y: 40, width: 1440, height: 900 },
      { x: 0, y: 0, width: 1280, height: 720 },
      { width: 1040, height: 660 },
    );

    expect(fitted).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });

  it('keeps a valid window unchanged', () => {
    const bounds = { x: 320, y: 116, width: 1280, height: 800 };
    expect(fitWindowBounds(bounds, { x: 0, y: 0, width: 1920, height: 1032 }, { width: 1040, height: 660 }))
      .toEqual(bounds);
  });

  it('supports displays left of the primary display', () => {
    const fitted = fitWindowBounds(
      { x: -2100, y: 200, width: 1400, height: 900 },
      { x: -1920, y: 0, width: 1920, height: 1080 },
      { width: 1040, height: 660 },
    );

    expect(fitted).toEqual({ x: -1920, y: 180, width: 1400, height: 900 });
    expect(sameWindowBounds(fitted, { ...fitted })).toBe(true);
  });
});
