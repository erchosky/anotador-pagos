import { describe, expect, it } from 'vitest';
import { runFailed } from './run-failed';

describe('storage cleanup: when is a run a failure', () => {
  const uploads = { expired: 0, removed: 0 };

  it('nothing to do is a success', () => {
    expect(runFailed({ fatal: false, cleanup: { due: 0, removed: 0 }, uploads })).toBe(false);
  });

  it('everything removed is a success; a partial failure is reported but not a failed run', () => {
    expect(runFailed({ fatal: false, cleanup: { due: 100, removed: 100 }, uploads })).toBe(false);
    expect(runFailed({ fatal: false, cleanup: { due: 100, removed: 60 }, uploads })).toBe(false);
  });

  it('due 100 · removed 0 · failed 100 is a failed run, never a quiet 200', () => {
    expect(runFailed({ fatal: false, cleanup: { due: 100, removed: 0 }, uploads })).toBe(true);
    expect(runFailed({ fatal: false, cleanup: { due: 0, removed: 0 }, uploads: { expired: 3, removed: 0 } })).toBe(true);
  });

  it('an exception anywhere is a failed run', () => {
    expect(runFailed({ fatal: true, cleanup: { due: 0, removed: 0 }, uploads })).toBe(true);
  });
});
