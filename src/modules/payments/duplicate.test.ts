import { describe, expect, it } from 'vitest';
import { findLikelyDuplicate } from './duplicate';

const recent = [
  { id: 'a', amount_minor: 7500, paid_on: '2026-09-10', payment_method_id: 'paypal' },
  { id: 'b', amount_minor: 5000, paid_on: '2026-09-01', payment_method_id: 'cash' },
];

describe('findLikelyDuplicate', () => {
  it('flags the same amount, method and a date within two days', () => {
    expect(findLikelyDuplicate(recent, { amountMinor: 7500, paidOn: '2026-09-11', methodId: 'paypal' })?.id).toBe('a');
    expect(findLikelyDuplicate(recent, { amountMinor: 7500, paidOn: '2026-09-08', methodId: 'paypal' })?.id).toBe('a');
  });

  it('does not flag a different method, amount or a distant date', () => {
    expect(findLikelyDuplicate(recent, { amountMinor: 7500, paidOn: '2026-09-11', methodId: 'cash' })).toBeNull();
    expect(findLikelyDuplicate(recent, { amountMinor: 7000, paidOn: '2026-09-10', methodId: 'paypal' })).toBeNull();
    expect(findLikelyDuplicate(recent, { amountMinor: 7500, paidOn: '2026-09-20', methodId: 'paypal' })).toBeNull();
    expect(findLikelyDuplicate(recent, { amountMinor: null, paidOn: '2026-09-10', methodId: 'paypal' })).toBeNull();
  });
});
