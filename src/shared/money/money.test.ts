import { describe, expect, it } from 'vitest';
import {
  formatMoney,
  formatNumber,
  majorToMinor,
  minorToMajor,
  MoneyParseError,
  parseMoneyInput,
  ratio,
} from './money';

describe('majorToMinor / minorToMajor', () => {
  it('converts without floating point drift', () => {
    expect(majorToMinor(75)).toBe(7500);
    expect(majorToMinor(184.36)).toBe(18436);
    expect(majorToMinor(0.99)).toBe(99);
    expect(majorToMinor(0.1 + 0.2)).toBe(30);
    expect(majorToMinor(-12.5)).toBe(-1250);
    expect(minorToMajor(18436)).toBe(184.36);
  });

  it('rounds half away from zero', () => {
    expect(majorToMinor(1.005)).toBe(101);
    expect(majorToMinor(-1.005)).toBe(-101);
  });
});

describe('parseMoneyInput', () => {
  it.each([
    ['75', 7500],
    ['75,5', 7550],
    ['75,50', 7550],
    ['1.234,56', 123456],
    ['1234,56', 123456],
    ['75.50', 7550],
    [' 184,36 € ', 18436],
    ['-25,10', -2510],
    ['0,99', 99],
  ])('parses %s', (input, expected) => {
    expect(parseMoneyInput(input)).toBe(expected);
  });

  it.each(['', 'abc', '75,555', '7,5,5', '1..2', '€'])('rejects %s', (input) => {
    expect(() => parseMoneyInput(input)).toThrow(MoneyParseError);
  });
});

describe('formatMoney', () => {
  it('formats in es-ES', () => {
    expect(formatMoney(7500).replace(/ /g, ' ')).toBe('75,00 €');
    expect(formatMoney(123456789).replace(/ /g, ' ')).toBe('1.234.567,89 €');
    expect(formatMoney(-2510).replace(/ /g, ' ')).toBe('-25,10 €');
  });

  it('supports compact decimals and no symbol', () => {
    expect(formatMoney(7500, { compactDecimals: true }).replace(/ /g, ' ')).toBe('75 €');
    expect(formatMoney(7550, { compactDecimals: true }).replace(/ /g, ' ')).toBe('75,50 €');
    expect(formatMoney(7500, { withSymbol: false })).toBe('75,00');
  });
});

describe('ratio', () => {
  it('computes on integers', () => {
    expect(ratio(5000, 7500)).toBeCloseTo(0.6667, 4);
    expect(ratio(9000, 7500)).toBe(1);
    expect(ratio(100, 0)).toBe(0);
  });
});

describe('formatNumber', () => {
  it('writes decimals the Spanish way', () => {
    expect(formatNumber(23.8)).toBe('23,8');
    expect(formatNumber(52)).toBe('52');
    expect(formatNumber(1.25, 2)).toBe('1,25');
  });

  it('the account bootstrap parses the weekly fee through the same parser, never through a float multiply', () => {
    // `pnpm account:create --weekly 75,50` used to be Math.round(Number('75,50') * 100) → NaN.
    expect(parseMoneyInput('75,50')).toBe(7550);
    expect(parseMoneyInput('75')).toBe(7500);
    expect(parseMoneyInput('0,10')).toBe(10);
    expect(parseMoneyInput('1.234,56')).toBe(123456);
    expect(() => parseMoneyInput('setenta')).toThrow();
  });
});
