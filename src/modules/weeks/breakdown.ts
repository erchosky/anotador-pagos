import { formatDayMonth, type DateOnly } from '@/shared/dates';
import { formatMoney } from '@/shared/money';

/**
 * What an installment is made of, as proportional segments: the money paid
 * during it, the money that had already arrived before it started (an earlier
 * payment's surplus), what was paid beyond it, the days not charged, and what
 * is still missing. Pure; the bar only draws it.
 *
 * The voluntary extra is not here on purpose: it never applies to an
 * installment (BR-111).
 */
export type SegmentKind = 'paid' | 'advance' | 'over' | 'cancelled' | 'missing';

export interface BreakdownPayment {
  amount_minor: number;
  /** The day the payment was received, in the workspace. */
  paid_on: DateOnly;
}

export interface BreakdownInput {
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_due_minor: number;
  allocated_minor: number;
  cancelled_minor: number;
  payments: readonly BreakdownPayment[];
}

export interface Segment {
  kind: SegmentKind;
  amount_minor: number;
  /** Share of the bar, 0–100; the segments add up to 100. */
  percent: number;
  /** One line for the tooltip: what it is, the exact amount and the days of the payments behind it. */
  detail: string;
}

export const SEGMENT_LABEL: Record<SegmentKind, string> = {
  paid: 'Pagado',
  advance: 'Cubierto con un pago anterior',
  over: 'Pagado de más',
  cancelled: 'Días cancelados',
  missing: 'Pendiente',
};

function days(payments: readonly BreakdownPayment[]): string {
  const unique = [...new Set(payments.map((payment) => payment.paid_on))].sort();
  if (unique.length === 0) return '';
  return unique.length === 1 ? ` · pago del ${formatDayMonth(unique[0]!)}` : ` · pagos del ${unique.map(formatDayMonth).join(', ')}`;
}

export function installmentBreakdown(input: BreakdownInput): Segment[] {
  const due = Math.max(input.amount_due_minor, 0);
  const allocated = Math.max(input.allocated_minor, 0);
  const cancelled = Math.max(input.cancelled_minor, 0);

  // Money that arrived before the installment began covered it in advance.
  const early = input.payments.filter((payment) => payment.paid_on < input.starts_on);
  const onTime = input.payments.filter((payment) => payment.paid_on >= input.starts_on);
  const earlyMinor = early.reduce((sum, payment) => sum + Math.max(payment.amount_minor, 0), 0);

  const covered = Math.min(allocated, due);
  const advance = Math.min(earlyMinor, covered);
  const paid = covered - advance;
  const over = allocated - covered;
  const missing = Math.max(due - allocated, 0);

  const raw: Array<[SegmentKind, number, string]> = [
    ['paid', paid, days(onTime)],
    ['advance', advance, days(early)],
    ['over', over, ''],
    ['cancelled', cancelled, ''],
    ['missing', missing, ''],
  ];
  const total = raw.reduce((sum, [, amount]) => sum + amount, 0);
  if (total <= 0) return [];

  const segments = raw
    .filter(([, amount]) => amount > 0)
    .map(([kind, amount, when]) => ({
      kind,
      amount_minor: amount,
      percent: (amount / total) * 100,
      detail: `${SEGMENT_LABEL[kind]}: ${formatMoney(amount)}${when}`,
    }));
  return segments;
}
