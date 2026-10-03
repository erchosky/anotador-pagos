import { describe, expect, it } from 'vitest';
import { retiredInBackup } from './backup-tables';

describe('retiredInBackup', () => {
  const present = new Set(['payments', 'accounts']);

  it('skips a retired table the backup carries with no rows (every backup of this installation)', () => {
    expect(retiredInBackup(['payments', 'invitations', 'payment_proposals'], { invitations: [], payment_proposals: [] }, present)).toEqual({
      skipped: ['invitations', 'payment_proposals'],
      blocked: [],
    });
  });

  it('refuses when a retired table carries rows: nothing is lost silently', () => {
    expect(retiredInBackup(['invitations'], { invitations: [{ id: 'x' }] }, present)).toEqual({ skipped: [], blocked: [{ table: 'invitations', rows: 1 }] });
  });

  it('a table that exists in the target is never "retired"; an unknown non-retired table is left for the missing-tables check', () => {
    expect(retiredInBackup(['payments', 'something_else'], {}, present)).toEqual({ skipped: [], blocked: [] });
  });
});
