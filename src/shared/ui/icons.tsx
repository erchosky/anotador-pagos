import { Coins, Gift, Receipt, RotateCcw } from 'lucide-react';

/**
 * One icon per kind of money movement, everywhere: a payment, a refund, an
 * extra and a ledger movement never share a glyph, so a list can be read
 * before it is read.
 */
export function PaymentKindIcon({
  kind,
  extra = false,
  className,
}: {
  kind: 'PAYMENT' | 'REFUND' | 'MOVEMENT';
  /** A payment that carries the CLIENT's voluntary extra. */
  extra?: boolean;
  className?: string;
}) {
  if (kind === 'REFUND') return <RotateCcw aria-hidden className={className} />;
  if (kind === 'MOVEMENT') return <Coins aria-hidden className={className} />;
  if (extra) return <Gift aria-hidden className={className} />;
  return <Receipt aria-hidden className={className} />;
}
