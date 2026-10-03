import { describe, expect, it } from 'vitest';
import { resolveRange } from './range';

describe('resolveRange', () => {
  const today = '2026-08-26';

  it('resolves each filter to real dates (§108)', () => {
    expect(resolveRange('mes', today)).toMatchObject({ from: '2026-08-01', to: '2026-08-26' });
    expect(resolveRange('anterior', today)).toMatchObject({ from: '2026-07-01', to: '2026-07-31' });
    expect(resolveRange('trimestre', today)).toMatchObject({ from: '2026-06-01', to: '2026-08-26' });
    expect(resolveRange('ano', today)).toMatchObject({ from: '2026-01-01', to: '2026-08-26' });
    expect(resolveRange('todo', today)).toMatchObject({ from: '2000-01-01', to: '2026-08-26' });
  });

  it('handles the previous month across a year boundary', () => {
    expect(resolveRange('anterior', '2027-01-15')).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('handles a previous month shorter than the current one', () => {
    expect(resolveRange('anterior', '2026-03-31')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
  });
});
