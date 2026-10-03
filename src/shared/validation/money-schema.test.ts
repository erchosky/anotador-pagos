import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zMoneyMinor, zOptionalMoneyMinor } from './money-schema';

describe('zMoneyMinor', () => {
  it('never turns a blank field into 0 €', () => {
    for (const blank of ['', ' ', '\t', null, undefined]) {
      const result = z.object({ amount: zMoneyMinor }).safeParse({ amount: blank });
      expect(result.success, `input ${JSON.stringify(blank)}`).toBe(false);
    }
  });

  it('accepts integers in minor units, as strings or numbers', () => {
    expect(zMoneyMinor.parse('7500')).toBe(7500);
    expect(zMoneyMinor.parse(' 7500 ')).toBe(7500);
    expect(zMoneyMinor.parse(7500)).toBe(7500);
    expect(zMoneyMinor.parse('-2500')).toBe(-2500);
    expect(zMoneyMinor.parse('0')).toBe(0);
  });

  it('rejects decimals, text and infinities', () => {
    for (const bad of ['75.5', '75,5', 'abc', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(zMoneyMinor.safeParse(bad).success, String(bad)).toBe(false);
    }
  });

  it('the optional variant treats blank as absent and still validates the rest', () => {
    expect(zOptionalMoneyMinor.parse('')).toBeUndefined();
    expect(zOptionalMoneyMinor.parse(undefined)).toBeUndefined();
    expect(zOptionalMoneyMinor.parse('100')).toBe(100);
    expect(zOptionalMoneyMinor.safeParse('x').success).toBe(false);
  });
});
