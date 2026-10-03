import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionBadge, titleWithCount } from './attention-badge';

describe('titleWithCount', () => {
  it('puts the count in front, replaces an old one, and removes it at zero', () => {
    expect(titleWithCount('Cuotas · Anotador Pagos', 2)).toBe('(2) Cuotas · Anotador Pagos');
    expect(titleWithCount('(2) Cuotas · Anotador Pagos', 5)).toBe('(5) Cuotas · Anotador Pagos');
    expect(titleWithCount('(5) Cuotas · Anotador Pagos', 0)).toBe('Cuotas · Anotador Pagos');
    expect(titleWithCount('Cuotas', 150)).toBe('(99+) Cuotas');
    expect(titleWithCount('(99+) Cuotas', 1)).toBe('(1) Cuotas');
  });
});

describe('AttentionBadge', () => {
  let setAppBadge: ReturnType<typeof vi.fn>;
  let clearAppBadge: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.title = 'Cuotas · Anotador Pagos';
    setAppBadge = vi.fn(() => Promise.resolve());
    clearAppBadge = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'setAppBadge', { value: setAppBadge, configurable: true });
    Object.defineProperty(navigator, 'clearAppBadge', { value: clearAppBadge, configurable: true });
  });

  afterEach(async () => {
    await act(async () => cleanup());
    Reflect.deleteProperty(navigator, 'setAppBadge');
    Reflect.deleteProperty(navigator, 'clearAppBadge');
  });

  it('shows the count on the tab and the app icon, and keeps it when the page title changes', async () => {
    render(<AttentionBadge count={3} />);
    expect(document.title).toBe('(3) Cuotas · Anotador Pagos');
    expect(setAppBadge).toHaveBeenCalledWith(3);

    // A navigation: Next writes the new page's title.
    await act(async () => {
      document.title = 'Pagos · Anotador Pagos';
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('(3) Pagos · Anotador Pagos');
  });

  it('clears both when nothing is pending, and leaves the title clean when it goes away', async () => {
    const { rerender, unmount } = render(<AttentionBadge count={2} />);
    rerender(<AttentionBadge count={0} />);
    expect(document.title).toBe('Cuotas · Anotador Pagos');
    expect(clearAppBadge).toHaveBeenCalled();

    rerender(<AttentionBadge count={4} />);
    unmount();
    expect(document.title).toBe('Cuotas · Anotador Pagos');
  });

  it('works where there is no Badging API at all', () => {
    Reflect.deleteProperty(navigator, 'setAppBadge');
    Reflect.deleteProperty(navigator, 'clearAppBadge');
    render(<AttentionBadge count={1} />);
    expect(document.title).toBe('(1) Cuotas · Anotador Pagos');
  });
});
