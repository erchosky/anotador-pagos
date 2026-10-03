import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoneyInput } from './money-input';

function Harness({ initial, onChange }: { initial: number | null; onChange?: (v: number | null) => void }) {
  const [value, setValue] = useState<number | null>(initial);
  return (
    <>
      <MoneyInput
        aria-label="Importe"
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
      <button type="button" onClick={() => setValue(15000)}>
        max
      </button>
      <button type="button" onClick={() => setValue(null)}>
        clear
      </button>
      <output>{value ?? 'null'}</output>
    </>
  );
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('MoneyInput', () => {
  it('parses what a Spanish keyboard produces', () => {
    const onChange = vi.fn();
    render(<Harness initial={null} onChange={onChange} />);
    const input = screen.getByLabelText('Importe') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '75,5' } });
    expect(onChange).toHaveBeenLastCalledWith(7550);
    expect(input.value).toBe('75,5');
    fireEvent.change(input, { target: { value: '1.234,56' } });
    expect(onChange).toHaveBeenLastCalledWith(123456);
  });

  it('follows an external value change without a render loop', () => {
    render(<Harness initial={null} />);
    const input = screen.getByLabelText('Importe') as HTMLInputElement;
    act(() => {
      screen.getByText('max').click();
    });
    expect(input.value).toBe('150,00');
    expect(screen.getByRole('status').textContent).toBe('15000');
    act(() => {
      screen.getByText('clear').click();
    });
    expect(input.value).toBe('');
  });

  it('does not rewrite text the person is typing when the parent echoes the same value', () => {
    render(<Harness initial={null} />);
    const input = screen.getByLabelText('Importe') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '75,5' } });
    // The parent re-rendered with 7550; the text must stay "75,5", not "75,50".
    expect(input.value).toBe('75,5');
    fireEvent.blur(input);
    expect(input.value).toBe('75,50');
  });

  it('an empty field is null, never zero', () => {
    const onChange = vi.fn();
    render(<Harness initial={7500} onChange={onChange} />);
    const input = screen.getByLabelText('Importe') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: '   ' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
