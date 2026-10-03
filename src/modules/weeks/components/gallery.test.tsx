import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Gallery } from './gallery';

/** Final QA §14: the gallery keeps its order, opens a lightbox, steps through it and closes. */
const images = [
  { id: 'a', url: 'blob:a', caption: 'Primera', filename: 'a.jpg' },
  { id: 'b', url: 'blob:b', caption: '', filename: 'b.jpg' },
  { id: 'c', url: 'blob:c', caption: 'Tercera', filename: 'c.jpg' },
];

afterEach(() => cleanup());

describe('Gallery', () => {
  it('renders every image in order, each as a button that opens it', () => {
    render(<Gallery images={images} />);
    const buttons = screen.getAllByRole('button', { name: /^Ampliar/ });
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Ampliar Primera', 'Ampliar b.jpg', 'Ampliar Tercera']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the lightbox on the clicked image, steps with the arrows and the keyboard, and closes', async () => {
    render(<Gallery images={images} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ampliar b.jpg' }));
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('blob:b');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    });
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('blob:c');
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowLeft' });
    });
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('blob:b');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    });
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe('blob:a');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
