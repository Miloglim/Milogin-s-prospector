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
