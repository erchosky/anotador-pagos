import Link from 'next/link';
import { CircleCheck } from 'lucide-react';
import { formatLongDate } from '@/shared/dates';
import { Button, Card, CardContent, Money } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';

/**
 * What the CLIENT sees once the payment is signed: the outcome in three lines
 * and two ways out. No form, no totals to read twice, nothing to decide (§27).
 */
export function ConfirmationSuccess({
  totalMinor,
  confirmedAt,
  paymentHref,
}: {
  /** Payment plus the voluntary extra: what was actually signed. */
  totalMinor: number;
  /** An instant; only the day is shown. */
  confirmedAt: string;
  /** The CLIENT's own payment, when it can be opened from here. */
  paymentHref?: string;
}) {
  return (
    <Card className="mb-4 border-positive/40" data-testid="confirmation-success">
      <CardContent className="space-y-4 text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-positive-soft text-positive">
          <CircleCheck aria-hidden className="size-7" />
        </span>
        <div className="space-y-1">
          <p className="text-lg font-semibold tracking-tight">Pago confirmado</p>
          <Money value={totalMinor} className="block text-3xl font-semibold tracking-tight" />
          <p className="text-sm text-muted">{formatLongDate(confirmedAt.slice(0, 10))}</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          {paymentHref ? (
            <Button asChild variant="secondary">
              <Link href={paymentHref as AppRoute}>Ver el pago</Link>
            </Button>
          ) : null}
          <Button asChild variant="ghost">
            <Link href="/cliente">Volver al inicio</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
