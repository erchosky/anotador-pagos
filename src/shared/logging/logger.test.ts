import { describe, expect, it } from 'vitest';
import { resolveMinLevel } from './logger';

describe('log level', () => {
  it('honours every level the environment schema accepts', () => {
    expect(resolveMinLevel('debug')).toBe('debug');
    expect(resolveMinLevel('info')).toBe('info');
    expect(resolveMinLevel('warn')).toBe('warn');
    expect(resolveMinLevel('error')).toBe('error');
  });

  it('falls back to info when unset or unknown', () => {
    expect(resolveMinLevel(undefined)).toBe('info');
    expect(resolveMinLevel('')).toBe('info');
    expect(resolveMinLevel('verbose')).toBe('info');
  });
});
