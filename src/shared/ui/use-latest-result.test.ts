import { describe, expect, it } from 'vitest';
import { createLatestOnly } from './use-latest-result';

/** Resolves when someone calls the returned `release`. */
function deferred<T>() {
  let release!: (value: T) => void;
  let fail!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

describe('the answer to the newest question', () => {
  it('wins even when it comes back first', async () => {
    const seventyFive = deferred<number>();
    const hundredFifty = deferred<number>();
    const applied: number[] = [];
    const latest = createLatestOnly();

    // The exact sequence from the bug report: 75 is asked first, 150 second,
    // and 150 answers first.
    const first = latest.run(() => seventyFive.promise, (value) => applied.push(value));
    const second = latest.run(() => hundredFifty.promise, (value) => applied.push(value));

    hundredFifty.release(150);
    await second;
    seventyFive.release(75);
    await first;

    expect(applied).toEqual([150]);
  });

  it('still applies a lone result', async () => {
    const applied: number[] = [];
    const latest = createLatestOnly();
    await latest.run(async () => 75, (value) => applied.push(value));
    expect(applied).toEqual([75]);
  });

  it('applies results in order when they arrive in order', async () => {
    const applied: number[] = [];
    const latest = createLatestOnly();
    await latest.run(async () => 75, (value) => applied.push(value));
    await latest.run(async () => 150, (value) => applied.push(value));
    expect(applied).toEqual([75, 150]);
  });

  it('drops everything in flight when the field is cleared', async () => {
    const pending = deferred<number>();
    const applied: number[] = [];
    const latest = createLatestOnly();

    const run = latest.run(() => pending.promise, (value) => applied.push(value));
    latest.cancel();
    pending.release(75);
    await run;

    expect(applied).toEqual([]);
  });

  it('reports a failure that is still current', async () => {
    const latest = createLatestOnly();
    await expect(
      latest.run(
        () => Promise.reject(new Error('la red')),
        () => undefined,
      ),
    ).rejects.toThrow('la red');
  });

  it('swallows a failure nobody is waiting for any more', async () => {
    const stale = deferred<number>();
    const latest = createLatestOnly();

    const abandoned = latest.run(() => stale.promise, () => undefined);
    await latest.run(async () => 150, () => undefined);

    stale.fail(new Error('la red'));
    await expect(abandoned).resolves.toBeUndefined();
  });

  it('keeps the last of a burst', async () => {
    const applied: number[] = [];
    const latest = createLatestOnly();
    const gates = [deferred<number>(), deferred<number>(), deferred<number>(), deferred<number>()];

    const runs = gates.map((gate) => latest.run(() => gate.promise, (value) => applied.push(value)));

    // Answered in the least helpful order imaginable.
    gates[2]!.release(3);
    gates[0]!.release(1);
    gates[3]!.release(4);
    gates[1]!.release(2);
    await Promise.all(runs);

    expect(applied).toEqual([4]);
  });
});
