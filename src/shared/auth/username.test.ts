import { describe, expect, it } from 'vitest';
import { normalizeUsername } from './username';

describe('normalizeUsername', () => {
  it('lower-cases and trims what people type', () => {
    expect(normalizeUsername('  Chosky ')).toBe('chosky');
    expect(normalizeUsername('Cliente.Rz_01')).toBe('cliente.rz_01');
  });

  it('refuses anything that is not a handle', () => {
    expect(normalizeUsername('ab')).toBeNull();
    expect(normalizeUsername('a'.repeat(33))).toBeNull();
    expect(normalizeUsername('cliente rz')).toBeNull();
    expect(normalizeUsername('cliente@example.com')).toBeNull();
    expect(normalizeUsername('ñina')).toBeNull();
    expect(normalizeUsername(null)).toBeNull();
    expect(normalizeUsername(42)).toBeNull();
  });
});
