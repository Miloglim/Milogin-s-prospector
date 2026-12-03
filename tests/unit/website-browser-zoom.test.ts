import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  session: {},
  WebContentsView: class {},
}));

import {
  WEBSITE_BROWSER_ZOOM_DEFAULT,
  WEBSITE_BROWSER_ZOOM_MAX,
  WEBSITE_BROWSER_ZOOM_MIN,
  nextZoomLevel,
  preferredFitFactor,
  preferredWidthCssPx,
  zoomDirectionForKey,
} from '../../src/main/adapters/website-browser.adapter';

describe('website browser zoom level', () => {
  it('steps by 0.5 per direction', () => {
    expect(nextZoomLevel(0, 'in')).toBe(0.5);
    expect(nextZoomLevel(0, 'out')).toBe(-0.5);
    expect(nextZoomLevel(1, 'in')).toBe(1.5);
    expect(nextZoomLevel(-1, 'out')).toBe(-1.5);
  });

  it('clamps to the -3 lower bound and 5 upper bound', () => {
    expect(nextZoomLevel(WEBSITE_BROWSER_ZOOM_MIN, 'out')).toBe(-3);
    expect(nextZoomLevel(-2.75, 'out')).toBe(-3);
    expect(nextZoomLevel(WEBSITE_BROWSER_ZOOM_MAX, 'in')).toBe(5);
    expect(nextZoomLevel(4.75, 'in')).toBe(5);
  });

  it('resets to the default level', () => {
    expect(WEBSITE_BROWSER_ZOOM_DEFAULT).toBe(-0.5);
    expect(nextZoomLevel(3, 'reset')).toBe(-0.5);
    expect(nextZoomLevel(-3, 'reset')).toBe(-0.5);
  });

  it('keeps a 10% horizontal margin before applying narrow-window fit', () => {
    expect(preferredFitFactor(1200, 1200)).toBeCloseTo(0.9);
    expect(preferredFitFactor(900, 1200)).toBeCloseTo(0.675);
    expect(preferredFitFactor(200, 1200)).toBe(0.5);
    expect(preferredFitFactor(0, 1200)).toBe(1);
  });

  it('normalizes preferred width back to 100% CSS pixels', () => {
    expect(preferredWidthCssPx(1090, 0.91)).toBe(1198);
    expect(preferredWidthCssPx(1200, 1)).toBe(1200);
    expect(preferredWidthCssPx(0, 0.9)).toBe(0);
    expect(preferredWidthCssPx(1200, 0)).toBe(1200);
  });

  it('converges instead of oscillating when the reported size scales with zoom', () => {
    const viewWidth = 900;
    const cssWidth = 1200;
    let factor = 1;
    let stored = 0;
    const factors: number[] = [];
    for (let pass = 0; pass < 4; pass++) {
      stored = preferredWidthCssPx(cssWidth * factor, factor);
      factor = preferredFitFactor(viewWidth, stored);
      factors.push(factor);
    }
    expect(stored).toBe(cssWidth);
    expect(new Set(factors.map(value => value.toFixed(4))).size).toBe(1);
    expect(factor).toBeCloseTo((viewWidth / cssWidth) * 0.9);
  });

  it('returns the current level for an unknown direction', () => {
    expect(nextZoomLevel(1.5, 'sideways' as never)).toBe(1.5);
  });

  it('maps Ctrl keyboard shortcuts to zoom directions', () => {
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, key: '=' })).toBe('in');
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, key: '+' })).toBe('in');
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, shift: true, key: '=' } as never)).toBe('in');
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, key: '-' })).toBe('out');
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, key: '0' })).toBe('reset');
    expect(zoomDirectionForKey({ type: 'keyUp', control: true, key: '=' })).toBeNull();
    expect(zoomDirectionForKey({ type: 'keyDown', control: false, key: '=' })).toBeNull();
    expect(zoomDirectionForKey({ type: 'keyDown', control: true, alt: true, key: '=' })).toBeNull();
  });
});
