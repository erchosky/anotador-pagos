import { describe, expect, it } from 'vitest';
import { deepLinkFor } from './deep-link';

describe('deepLinkFor', () => {
  it('sends a CLIENT to CLIENT routes, whatever the row says', () => {
    expect(deepLinkFor('/pagos', 'CLIENT')).toBe('/cliente/pagos');
    expect(deepLinkFor('/pagos/abc', 'CLIENT')).toBe('/cliente/pagos/abc');
    expect(deepLinkFor('/semanas/abc', 'CLIENT')).toBe('/cliente/semanas/abc');
    expect(deepLinkFor('/cliente/semanas/abc', 'CLIENT')).toBe('/cliente/semanas/abc');
    expect(deepLinkFor('/finanzas', 'CLIENT')).toBeNull();
    expect(deepLinkFor('/informes/cierre?mes=2026-08', 'CLIENT')).toBeNull();
  });

  it('keeps the OWNER on OWNER routes', () => {
    expect(deepLinkFor('/pagos/abc', 'OWNER')).toBe('/pagos/abc');
    expect(deepLinkFor('/informes/cierre?mes=2026-08', 'OWNER')).toBe('/informes/cierre?mes=2026-08');
    expect(deepLinkFor('/cliente/pagos/abc', 'OWNER')).toBe('/pagos/abc');
  });

  it('opens a ticket of days not charged on each side (0059)', () => {
    expect(deepLinkFor('/cliente/dias-cancelados/abc', 'CLIENT')).toBe('/cliente/dias-cancelados/abc');
    expect(deepLinkFor('/dias-cancelados/abc', 'CLIENT')).toBe('/cliente/dias-cancelados/abc');
    expect(deepLinkFor('/dias-cancelados/abc', 'OWNER')).toBe('/dias-cancelados/abc');
    expect(deepLinkFor('/cliente/dias-cancelados/abc', 'OWNER')).toBe('/dias-cancelados/abc');
  });

  it('refuses anything that is not an in-app path', () => {
    expect(deepLinkFor(null, 'OWNER')).toBeNull();
    expect(deepLinkFor('//evil.example', 'CLIENT')).toBeNull();
    expect(deepLinkFor('https://evil.example', 'OWNER')).toBeNull();
  });
});
