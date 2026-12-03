// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContactParserPanel } from '../../src/renderer/pages/leads/ContactParserPanel';

const WIDTH_KEY = 'prospector.leads.parserWidth';
const sleep = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function pointerEvent(type: string, clientX: number, pointerId = 1): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 20 });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
}

describe('contact parser panel resize', () => {
  let root: Root;
  let host: HTMLDivElement;

  const mount = async (parentWidth = 1200) => {
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: parentWidth });
    await act(async () => {
      root.render(<ContactParserPanel open onClose={() => {}} />);
      await sleep();
    });
    const panel = host.querySelector<HTMLElement>('.contact-parser-panel');
    const resizer = host.querySelector<HTMLElement>('.contact-parser-resizer');
    expect(panel).not.toBeNull();
    expect(resizer).not.toBeNull();
    return { panel: panel!, resizer: resizer! };
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    if (!HTMLElement.prototype.setPointerCapture) {
      Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value() {} });
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    document.body.classList.remove('contact-parser-resizing');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resizes by pointer movement and clamps to the allowed widths', async () => {
    const { panel, resizer } = await mount(1200);
    expect(panel.style.width).toBe('420px');

    await act(async () => {
      resizer.dispatchEvent(pointerEvent('pointerdown', 500));
      document.dispatchEvent(pointerEvent('pointermove', 380));
      document.dispatchEvent(pointerEvent('pointerup', 380));
      await sleep();
    });
    expect(panel.style.width).toBe('540px');

    await act(async () => {
      resizer.dispatchEvent(pointerEvent('pointerdown', 500));
      document.dispatchEvent(pointerEvent('pointermove', -500));
      document.dispatchEvent(pointerEvent('pointerup', -500));
      await sleep();
    });
    expect(panel.style.width).toBe('720px');

    await act(async () => {
      resizer.dispatchEvent(pointerEvent('pointerdown', 500));
      document.dispatchEvent(pointerEvent('pointermove', 2500));
      document.dispatchEvent(pointerEvent('pointerup', 2500));
      await sleep();
    });
    expect(panel.style.width).toBe('320px');
  });

  it('supports arrow keys, Home, and double-click reset', async () => {
    const { panel, resizer } = await mount();

    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('436px');

    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('420px');

    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('436px');

    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('420px');

    await act(async () => {
      resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('436px');

    await act(async () => {
      resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(panel.style.width).toBe('420px');
  });

  it('falls back to the default when the stored width is invalid', async () => {
    localStorage.setItem(WIDTH_KEY, '900');
    const { panel } = await mount();
    expect(panel.style.width).toBe('420px');
  });

  it('restores the stored width after a new mount', async () => {
    localStorage.setItem(WIDTH_KEY, '610');
    const first = await mount();
    expect(first.panel.style.width).toBe('610px');

    await act(async () => {
      first.resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await sleep();
    });
    expect(localStorage.getItem(WIDTH_KEY)).toBe('626');

    await act(async () => root.unmount());
    root = createRoot(host);
    const remounted = await mount();
    expect(remounted.panel.style.width).toBe('626px');
  });

  it('caps the rendered width for a narrow parent and disables resizing', async () => {
    const { panel, resizer } = await mount(700);

    expect(panel.classList.contains('is-narrow')).toBe(true);
    expect(panel.style.width).toBe('220px');
    expect(resizer.hidden).toBe(true);

    await act(async () => {
      resizer.dispatchEvent(pointerEvent('pointerdown', 500));
      document.dispatchEvent(pointerEvent('pointermove', 300));
      document.dispatchEvent(pointerEvent('pointerup', 300));
      await sleep();
    });
    expect(panel.style.width).toBe('220px');
  });
});
