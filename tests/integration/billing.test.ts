import { beforeAll, describe, expect, it } from 'vitest';
import { asUser } from '../helpers/db';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

describe('billing period generation', () => {
  let world: World;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
  });

  it('creates the four installments of a started month at once: 1–7, 8–14, 15–21, 22–end (0054)', async () => {
    const created = await ensurePeriods(world, '2026-06-24'); // a Wednesday, mid-month
    const periods = await listPeriods(world);

    expect(created).toBe(4);
    expect(periods.map((p) => [p.starts_on, p.ends_on])).toEqual([
      ['2026-06-01', '2026-06-07'],
      ['2026-06-08', '2026-06-14'],
      ['2026-06-15', '2026-06-21'],
      ['2026-06-22', '2026-06-30'],
    ]);
    expect(periods.every((p) => Number(p.amount_due_minor) === 7500)).toBe(true);
    expect(periods.every((p) => p.status === 'PENDING')).toBe(true);
  });

  it('is idempotent — running it again creates nothing', async () => {
    const again = await ensurePeriods(world, '2026-06-24');
    expect(again).toBe(0);
    expect(await listPeriods(world)).toHaveLength(4);
  });

  it('an installment never crosses a month; the next month arrives whole on its first day', async () => {
    expect(await ensurePeriods(world, '2026-06-30')).toBe(0);
    expect(await ensurePeriods(world, '2026-07-01')).toBe(4);
    const periods = await listPeriods(world);
    expect(periods.filter((p) => p.month_key === '2026-07-01').map((p) => [p.starts_on, p.ends_on])).toEqual([
      ['2026-07-01', '2026-07-07'],
      ['2026-07-08', '2026-07-14'],
      ['2026-07-15', '2026-07-21'],
      ['2026-07-22', '2026-07-31'],
    ]);
    expect(periods.some((p) => p.starts_on === '2026-06-29')).toBe(false);
  });

  it('an agreement that starts on 1 September never produces 31 Aug – 6 Sep, and September ends on the 30th', async () => {
    const fresh = await setupWorld({ startsOn: '2026-09-01' }); // a Tuesday
    await ensurePeriods(fresh, '2026-10-07');
    const periods = await listPeriods(fresh);
    expect(periods.map((p) => [p.starts_on, p.ends_on])).toEqual([
      ['2026-09-01', '2026-09-07'],
      ['2026-09-08', '2026-09-14'],
      ['2026-09-15', '2026-09-21'],
      ['2026-09-22', '2026-09-30'],
      ['2026-10-01', '2026-10-07'],
      ['2026-10-08', '2026-10-14'],
      ['2026-10-15', '2026-10-21'],
      ['2026-10-22', '2026-10-31'],
    ]);
    expect(periods.find((p) => p.starts_on === '2026-09-22')!.month_key).toBe('2026-09-01');
    expect(periods.some((p) => p.starts_on === '2026-08-31')).toBe(false);
  });

  it('an agreement that starts mid-month owes only the installments from its start', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-10' });
    await ensurePeriods(fresh, '2026-06-24');
    // 8–14 began before the agreement: not billed. 15–21 and 22–30 are.
    expect((await listPeriods(fresh)).map((p) => p.starts_on)).toEqual(['2026-06-15', '2026-06-22']);
  });

  it('skips any installment that overlaps a pause, even partially (BR-21)', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-01' });

    await asUser(fresh.ownerId, (client) =>
      client.query('select public.pause_agreement($1, $2::date, $3::date, $4)', [
        fresh.agreementId,
        '2026-06-17',
        '2026-07-03',
        'Vacaciones',
      ]),
    );

    await ensurePeriods(fresh, '2026-07-08');
    const periods = await listPeriods(fresh);

    expect(periods.map((p) => p.starts_on)).toEqual([
      '2026-06-01',
      '2026-06-08',
      // 15–21 and 22–30 June overlap the pause; 1–7 July touches 1–3 July.
      '2026-07-08',
      '2026-07-15',
      '2026-07-22',
    ]);
  });

  it('freezes the amount: changing the rate only affects months that have not started (BR-12)', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(fresh, '2026-06-17');

    // Simulated today: 17 June; the change lands on July, the first month not started.
    await asUser(fresh.ownerId, (client) =>
      client.query('select public.set_agreement_rate($1, $2::bigint, $3::date, $4::date)', [
        fresh.agreementId,
        36000,
        '2026-07-01',
        '2026-06-17',
      ]),
    );

    await ensurePeriods(fresh, '2026-07-01');
    const periods = await listPeriods(fresh);

    expect(periods.map((p) => [p.starts_on, Number(p.amount_due_minor)])).toEqual([
      ['2026-06-01', 7500],
      ['2026-06-08', 7500],
      ['2026-06-15', 7500],
      ['2026-06-22', 7500],
      ['2026-07-01', 9000],
      ['2026-07-08', 9000],
      ['2026-07-15', 9000],
      ['2026-07-22', 9000],
    ]);
  });

  it('refuses to overlap two rate ranges', async () => {
    const fresh = await setupWorld({ startsOn: '2026-06-01' });
    await expect(
      asUser(fresh.ownerId, (client) =>
        client.query('select public.set_agreement_rate($1, $2::bigint, $3::date, $4::date)', [
          fresh.agreementId,
          9000,
          '2026-05-01',
          '2026-04-01',
        ]),
      ),
    ).rejects.toThrow(/rate_conflict|no_overlap/);
  });

  it('a rate must start on the first of a month that has not started (0054)', async () => {
    const fresh = await setupWorld({ startsOn: '2026-09-01' });
    await ensurePeriods(fresh, '2026-09-17');
    const set = (from: string, today: string) =>
      asUser(fresh.ownerId, (c) => c.query('select public.set_agreement_rate($1, 40000::bigint, $2::date, $3::date)', [fresh.agreementId, from, today]));
    await expect(set('2026-10-08', '2026-09-17')).rejects.toThrow(/rate_not_on_month/); // an installment start, not a month start
    await expect(set('2026-09-22', '2026-09-17')).rejects.toThrow(/rate_not_on_month/);
    await expect(set('2026-09-01', '2026-09-17')).rejects.toThrow(/rate_retroactive/); // the month in progress
    await expect(set('2026-08-01', '2026-09-17')).rejects.toThrow(/rate_conflict|rate_retroactive/); // before the agreement
    await set('2026-10-01', '2026-09-17'); // next month: fine
    await ensurePeriods(fresh, '2026-10-07');
    expect((await listPeriods(fresh)).map((p) => [p.starts_on, Number(p.amount_due_minor)])).toEqual([
      ['2026-09-01', 7500], ['2026-09-08', 7500], ['2026-09-15', 7500], ['2026-09-22', 7500],
      ['2026-10-01', 10000], ['2026-10-08', 10000], ['2026-10-15', 10000], ['2026-10-22', 10000],
    ]);
  });
});
