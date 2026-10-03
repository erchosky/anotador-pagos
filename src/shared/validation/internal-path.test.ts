import { describe, expect, it } from 'vitest';
import { isInternalPath } from './internal-path';

describe('isInternalPath', () => {
  it('accepts paths inside the app, with their query', () => {
    for (const path of ['/panel', '/salud', '/pagos/nuevo?aviso=1', '/informes/cierre?mes=2026-09', '/cliente/semanas/abc#x']) {
      expect(isInternalPath(path)).toBe(true);
    }
  });

  it('refuses anything a browser would take to another host', () => {
    for (const path of [
      '//evil.example',
      '/\\evil.example',
      '/%5Cevil.example',
      '/%5cevil.example',
      '/%2F/evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      'https://evil.example',
      'evil.example',
      '',
      '/%E0%A4%A',
    ]) {
      expect(isInternalPath(path), path).toBe(false);
    }
  });

  it('refuses what is too long, and what is not a string', () => {
    expect(isInternalPath(`/${'a'.repeat(300)}`)).toBe(false);
    expect(isInternalPath(`/${'a'.repeat(150)}`, 100)).toBe(false);
    expect(isInternalPath(null)).toBe(false);
    expect(isInternalPath(42)).toBe(false);
  });
});
