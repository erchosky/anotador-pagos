import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { installmentBreakdown } from '../breakdown';
import { BreakdownBar } from './breakdown-bar';

afterEach(async () => {
  await act(async () => cleanup());
});

const segments = installmentBreakdown({
  starts_on: '2026-09-15',
  ends_on: '2026-09-21',
  amount_due_minor: 7500,
  allocated_minor: 5000,
  cancelled_minor: 0,
  payments: [{ amount_minor: 5000, paid_on: '2026-09-16' }],
});

describe('BreakdownBar', () => {
  it('draws one button per segment, sized by its amount, with the legend underneath', () => {
    render(<BreakdownBar segments={segments} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('data-kind'))).toEqual(['paid', 'missing']);
    expect(buttons[0]!.style.flex).toMatch(/^5000 1 0%/);
    expect(screen.getByText('Pagado')).toBeTruthy();
    expect(screen.getByText('Pendiente')).toBeTruthy();
  });

  it('a tap reads the exact amount and the day of the payment, even after the hover a tap emulates', () => {
    render(<BreakdownBar segments={segments} />);
    const paid = screen.getAllByRole('button')[0]!;
    // Touch browsers fire mouseenter before click: the tap must not undo the hover.
    fireEvent.mouseEnter(paid);
    fireEvent.click(paid);
    expect(paid.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/Pagado: 50,00.€ · pago del 16 sept/)).toBeTruthy();
    fireEvent.click(paid);
    expect(screen.getByText(/Pagado: 50,00.€/)).toBeTruthy();
    // Leaving the bar puts the legend back.
    fireEvent.mouseLeave(screen.getByTestId('breakdown-bar'));
    expect(screen.queryByText(/pago del 16 sept/)).toBeNull();
  });

  it('calls what is missing «vencido» once the installment is overdue, and draws nothing without segments', () => {
    const { container, rerender } = render(<BreakdownBar segments={segments} overdue />);
    expect(screen.getByText('Vencido')).toBeTruthy();
    rerender(<BreakdownBar segments={[]} />);
    expect(container.querySelector('[data-testid="breakdown-bar"]')).toBeNull();
  });
});
