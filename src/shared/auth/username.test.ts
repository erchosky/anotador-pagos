import { describe, expect, it } from 'vitest';
import { normalizeUsername } from './username';

describe('normalizeUsername', () => {
  it('lower-cases and trims what people type', () => {
    expect(normalizeUsername('  Chosky ')).toBe('chosky');
    expect(normalizeUsername('Nina.Rz_01')).toBe('nina.rz_01');
  });

  it('refuses anything that is not a handle', () => {
    expect(normalizeUsername('ab')).toBeNull();
    expect(normalizeUsername('a'.repeat(33))).toBeNull();
    expect(normalizeUsername('nina rz')).toBeNull();
    expect(normalizeUsername('nina@gmail.com')).toBeNull();
    expect(normalizeUsername('ñina')).toBeNull();
    expect(normalizeUsername(null)).toBeNull();
    expect(normalizeUsername(42)).toBeNull();
  });
});
