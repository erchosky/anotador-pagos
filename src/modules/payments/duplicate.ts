import { differenceInDays } from '@/shared/dates';

export interface RecentPayment {
  id: string;
  amount_minor: number;
  paid_on: string;
  payment_method_id: string | null;
}

/**
 * A payment that looks like one already recorded: same client, same method,
 * same amount, within a couple of days (§17.2). A warning, never a rule — two
 * identical cash payments in one week are perfectly possible.
 */
export function findLikelyDuplicate(
  recent: RecentPayment[],
  candidate: { amountMinor: number | null; paidOn: string; methodId: string },
): RecentPayment | null {
  if (!candidate.amountMinor) return null;
  return (
    recent.find(
      (payment) =>
        payment.amount_minor === candidate.amountMinor &&
        payment.payment_method_id === candidate.methodId &&
        Math.abs(differenceInDays(candidate.paidOn, payment.paid_on)) <= 2,
    ) ?? null
  );
}
