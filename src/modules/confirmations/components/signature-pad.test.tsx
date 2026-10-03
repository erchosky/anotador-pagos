import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignaturePad } from './signature-pad';

/**
 * jsdom has no canvas. A fake 2D context records the strokes it is asked to
 * draw, and the box size is whatever the test says it is — enough to prove
 * that a resize (rotation, a browser bar hiding) re-renders the signature
 * instead of losing it.
 */
interface FakeContext {
  calls: string[];
  clearRect: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  quadraticCurveTo: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  scale: ReturnType<typeof vi.fn>;
}

let box = { width: 300, height: 176 };
let ctx: FakeContext;
let pointerCapture: ReturnType<typeof vi.fn>;

beforeEach(() => {
  box = { width: 300, height: 176 };
  // jsdom has no PointerEvent either; a MouseEvent with a pointerId carries the coordinates.
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? 'mouse';
      }
    }
    Object.defineProperty(window, 'PointerEvent', { value: PointerEvent, configurable: true });
  }
  const calls: string[] = [];
  const record = (name: string) => vi.fn((...args: unknown[]) => calls.push(`${name}(${args.map((a) => (typeof a === 'number' ? Math.round(a) : a)).join(',')})`));
  ctx = {
    calls,
    clearRect: record('clearRect'),
    beginPath: record('beginPath'),
    moveTo: record('moveTo'),
    quadraticCurveTo: record('quadraticCurveTo'),
    stroke: record('stroke'),
    scale: record('scale'),
  };
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as never;
  HTMLCanvasElement.prototype.toBlob = vi.fn(function (this: HTMLCanvasElement, cb: (b: Blob | null) => void) {
    const blob = new Blob(['png'], { type: 'image/png' });
    // jsdom blobs cannot be read back; the size the pad had is carried on the side.
    Object.assign(blob, { pad: `${this.width}x${this.height}` });
    cb(blob);
  }) as never;
  HTMLCanvasElement.prototype.getBoundingClientRect = vi.fn(() => ({ ...box, left: 0, top: 0, right: box.width, bottom: box.height, x: 0, y: 0, toJSON: () => ({}) })) as never;
  pointerCapture = vi.fn();
  HTMLCanvasElement.prototype.setPointerCapture = pointerCapture as never;
  Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
});

afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
});

function draw(canvas: HTMLElement) {
  fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 30, clientY: 88 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 150, clientY: 88 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 270, clientY: 44 });
  fireEvent.pointerUp(canvas, { pointerId: 1 });
}

describe('SignaturePad', () => {
  describe('haptic tick', () => {
    let vibrate: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      vibrate = vi.fn(() => true);
      Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'vibrate');
    });

    function stroke(canvas: HTMLElement, pointerType: string, moves = 2) {
      fireEvent.pointerDown(canvas, { pointerId: 1, pointerType, clientX: 30, clientY: 88 });
      for (let i = 0; i < moves; i += 1) fireEvent.pointerMove(canvas, { pointerId: 1, pointerType, clientX: 60 + i * 60, clientY: 80 });
      fireEvent.pointerUp(canvas, { pointerId: 1, pointerType });
    }

    it('vibrates softly once when a finger finishes a stroke', () => {
      render(<SignaturePad onChange={vi.fn()} />);
      stroke(screen.getByRole('img', { name: 'Área de firma' }), 'touch');
      expect(vibrate).toHaveBeenCalledTimes(1);
      expect(vibrate).toHaveBeenCalledWith(12);
    });

    it('stays still for a mouse, and for a tap that leaves no ink', () => {
      render(<SignaturePad onChange={vi.fn()} />);
      const canvas = screen.getByRole('img', { name: 'Área de firma' });
      stroke(canvas, 'mouse');
      stroke(canvas, 'touch', 0);
      expect(vibrate).not.toHaveBeenCalled();
    });

    it('works where the browser has no vibration at all (Safari on iOS)', () => {
      Reflect.deleteProperty(navigator, 'vibrate');
      const onChange = vi.fn();
      render(<SignaturePad onChange={onChange} />);
      stroke(screen.getByRole('img', { name: 'Área de firma' }), 'touch');
      expect(onChange).toHaveBeenCalledWith(expect.any(Blob));
    });
  });

  it('draws at device resolution and reports the signature', async () => {
    const onChange = vi.fn();
    render(<SignaturePad onChange={onChange} />);
    const canvas = screen.getByRole('img', { name: 'Área de firma' }) as HTMLCanvasElement;
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(352);

    await act(async () => draw(canvas));
    expect(screen.getByText('Firma lista.')).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toBeInstanceOf(Blob);
    expect(ctx.calls.filter((c) => c.startsWith('stroke'))).toHaveLength(2);
  });

  it('the signature survives a rotation: the box changes, the strokes are re-rendered at the new size', async () => {
    const onChange = vi.fn();
    render(<SignaturePad onChange={onChange} />);
    const canvas = screen.getByRole('img', { name: 'Área de firma' }) as HTMLCanvasElement;
    await act(async () => draw(canvas));
    ctx.calls.length = 0;

    // Landscape: wider, shorter.
    box = { width: 600, height: 208 };
    await act(async () => {
      window.dispatchEvent(new Event('orientationchange'));
    });

    expect(canvas.width).toBe(1200);
    expect(canvas.height).toBe(416);
    // Re-rendered, scaled: the first point (30/300, 88/176) is now (60, 104).
    expect(ctx.calls).toContain('moveTo(60,104)');
    expect(ctx.calls.filter((c) => c.startsWith('stroke'))).toHaveLength(1);
    expect(screen.getByText('Firma lista.')).toBeTruthy();
    // And the form holds a blob of the pad as it is now.
    expect(onChange).toHaveBeenCalledTimes(2);
    expect((onChange.mock.calls[1]![0] as { pad: string }).pad).toBe('1200x416');
  });

  it('a resize event with the same box does nothing; an empty pad on resize reports nothing', async () => {
    const onChange = vi.fn();
    render(<SignaturePad onChange={onChange} />);
    const canvas = screen.getByRole('img', { name: 'Área de firma' }) as HTMLCanvasElement;
    ctx.calls.length = 0;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(ctx.calls).toEqual([]);
    box = { width: 320, height: 176 };
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(canvas.width).toBe(640);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Todavía no has firmado.')).toBeTruthy();
  });

  it('listeners are installed once and removed on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<SignaturePad onChange={() => undefined} />);
    const resizes = add.mock.calls.filter(([type]) => type === 'resize' || type === 'orientationchange');
    expect(resizes).toHaveLength(2);
    unmount();
    expect(remove.mock.calls.filter(([type]) => type === 'resize' || type === 'orientationchange')).toHaveLength(2);
  });

  it('«Borrar y repetir» empties the pad and the form', async () => {
    const onChange = vi.fn();
    render(<SignaturePad onChange={onChange} />);
    const canvas = screen.getByRole('img', { name: 'Área de firma' }) as HTMLCanvasElement;
    await act(async () => draw(canvas));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Borrar y repetir' }));
    });
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByText('Todavía no has firmado.')).toBeTruthy();
    box = { width: 600, height: 208 };
    ctx.calls.length = 0;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(ctx.calls.filter((c) => c.startsWith('stroke'))).toHaveLength(0);
  });
});
