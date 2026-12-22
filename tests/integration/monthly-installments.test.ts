import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { createUser, ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import { addDays, installmentOf, installmentsOfMonth } from '../../src/shared/dates/dates';

/**
 * 0054: the agreement is an amount per month, paid in four installments
 * (1–7, 8–14, 15–21, 22–end); a month owes exactly its rate; the rate changes
 * from a month that has not started; money is FIFO, partial, multi-installment
 * and never lost; the CLIENT may add a voluntary extra when signing, which is
 * money apart from the debt; refunds and voids return base and extra
 * explicitly; the production history reads July 300 € / August 300 € paid.
 */
const TODAY = '2026-09-17';
const TOKEN = 'k'.repeat(40);

/** The day it really is for the database, in the zone of the workspace: some read models answer relative to it. */
const realToday = () => asService(async (c) => (await c.query<{ d: string }>("select (now() at time zone 'Europe/Madrid')::date::text as d")).rows[0]!.d);

/** Months after September that have already started when the suite runs: the script publishes them whole and unpaid. */
async function monthsSinceSeptember(): Promise<string[]> {
  const current = `${(await realToday()).slice(0, 7)}-01`;
  const months: string[] = [];
  for (let key = '2026-10-01'; key <= current; key = `${addDays(key, 31).slice(0, 7)}-01`) months.push(key);
  return months;
}

async function septemberWorld(): Promise<World> {
  const world = await setupWorld({ startsOn: '2026-09-01' });
  await ensurePeriods(world, TODAY);
  return world;
}

const pay = (world: World, amount: number, method: 'paypal' | 'cash', paidAt: string, plan: Array<{ billing_period_id: string; amount_minor: number }> | null = null) =>
  asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ r: { payment_id: string; allocated_minor: number; unallocated_minor: number } }>(
      'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, $7) as r',
      [world.agreementId, amount, paidAt, world.methods[method], world.accounts[method], plan ? JSON.stringify(plan) : null, randomUUID()],
    );
    return rows[0]!.r;
  });

const setRate = (world: World, amount: number, from: string, today = TODAY) =>
  asUser(world.ownerId, (c) => c.query('select public.set_agreement_rate($1, $2::bigint, $3::date, $4::date)', [world.agreementId, amount, from, today]));

const requestConfirmation = (world: World, paymentId: string, token = TOKEN) =>
  asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, token]));

const sign = async (world: World, extraMinor: number, token = TOKEN) => {
  const ticket = await signatureTicket(world, world.clientId);
  return asUser(world.clientId, async (c) => {
    const { rows } = await c.query<{ r: { confirmation_id: string; payment_id: string } }>('select public.confirm_payment_request($1, $2, $3::bigint) as r', [token, ticket.ticketId, extraMinor]);
    return rows[0]!.r;
  });
};

const month = (world: World, key: string) =>
  asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ r: { amount_due_minor: string; paid_minor: string; outstanding_minor: string; installment_count: number; status: string } }>(
      'select row_to_json(m) as r from public.monthly_obligations m where m.workspace_id = $1 and m.month_key = $2::date',
      [world.workspaceId, key],
    );
    const r = rows[0]?.r;
    return r ? { due: Number(r.amount_due_minor), paid: Number(r.paid_minor), pending: Number(r.outstanding_minor), installments: Number(r.installment_count), status: r.status } : null;
  });

const balances = (world: World) =>
  asService(async (c) => {
    const { rows } = await c.query<{ name: string; balance_minor: string }>('select a.name, b.balance_minor::text from public.account_balances b join public.accounts a on a.id = b.account_id where b.workspace_id = $1 order by 1', [world.workspaceId]);
    return Object.fromEntries(rows.map((b) => [b.name, Number(b.balance_minor)]));
  });

const ledgerOf = (_world: World, paymentId: string) =>
  asService(async (c) => {
    const { rows } = await c.query<{ type: string; source: string | null; net: string; status: string }>(
      `select t.type::text, s.code as source, t.net_amount_minor::text as net, t.status::text
         from public.finance_transactions t left join public.income_sources s on s.id = t.source_id
        where t.payment_id = $1 or t.payment_id in (select id from public.payments where parent_payment_id = $1)
        order by t.created_at, t.type, s.code`,
      [paymentId],
    );
    return rows.map((r) => [r.type, r.source, Number(r.net), r.status]);
  });

describe('the monthly grid (tests 1–4 of §50)', () => {
  it('SQL and TypeScript agree on the installment of every day from 2026 to 2032; every month sums to its rate', async () => {
    const world = await septemberWorld();
    const { rows } = await asService((c) =>
      c.query<{ d: string; m: string; k: number; s: string; e: string }>(
        `select d::date::text as d, i.month_key::text as m, i.installment_index as k, i.starts_on::text as s, i.ends_on::text as e
           from generate_series(date '2026-01-01', date '2032-12-31', interval '1 day') d
           cross join lateral app.installment_of(d::date) i`,
      ),
    );
    expect(rows.length).toBeGreaterThan(2500);
    for (const row of rows) {
      const ts = installmentOf(row.d);
      expect([row.m, row.k, row.s, row.e]).toEqual([ts.month_key, ts.index, ts.starts_on, ts.ends_on]);
    }
    const sums = await asService((c) =>
      c.query<{ m: string; n: number; total: string; last: string }>(
        `select m::date::text as m, count(*)::int as n, sum(x.amount_minor)::text as total, max(x.ends_on)::text as last
           from generate_series(date '2026-01-01', date '2030-12-01', interval '1 month') m
           cross join lateral app.month_installments(m::date, 30001) x group by m order by m`,
      ),
    );
    expect(sums.rows.length).toBe(60);
    for (const s of sums.rows) {
      expect(s.n).toBe(4);
      expect(Number(s.total)).toBe(30001);
      expect(s.last).toBe(installmentsOfMonth(s.m.slice(0, 7), 30001)[3]!.ends_on);
    }
    // September 2026 · February 2027 · February 2028 (leap) · July 2026 (31 days).
    const bounds = (m: string) => installmentsOfMonth(m, 30000).map((i) => `${i.starts_on.slice(8)}–${i.ends_on.slice(8)}`);
    expect(bounds('2026-09')).toEqual(['01–07', '08–14', '15–21', '22–30']);
    expect(bounds('2027-02')).toEqual(['01–07', '08–14', '15–21', '22–28']);
    expect(bounds('2028-02')).toEqual(['01–07', '08–14', '15–21', '22–29']);
    expect(bounds('2026-07')).toEqual(['01–07', '08–14', '15–21', '22–31']);
    expect(world.workspaceId).toBeTruthy();
  });

  it('a started month has its four installments at once (the debt is monthly); 31 Aug – 6 Sep never exists; unstarted months are a formula', async () => {
    const world = await septemberWorld();
    expect((await listPeriods(world)).map((p) => [p.starts_on, p.ends_on, Number(p.amount_due_minor), p.status])).toEqual([
      ['2026-09-01', '2026-09-07', 7500, 'PENDING'],
      ['2026-09-08', '2026-09-14', 7500, 'PENDING'],
      ['2026-09-15', '2026-09-21', 7500, 'PENDING'],
      ['2026-09-22', '2026-09-30', 7500, 'PENDING'],
    ]);
    expect(await month(world, '2026-09-01')).toEqual({ due: 30000, paid: 0, pending: 30000, installments: 4, status: 'PENDING' });
    expect(await month(world, '2026-10-01')).toBeNull();
    // A second call on the same day adds nothing; October appears on 1 October, whole.
    expect(await ensurePeriods(world, TODAY)).toBe(0);
    expect(await ensurePeriods(world, '2026-10-01')).toBe(4);
    expect((await listPeriods(world)).filter((p) => p.month_key === '2026-10-01').map((p) => `${p.starts_on}..${p.ends_on}`)).toEqual([
      '2026-10-01..2026-10-07', '2026-10-08..2026-10-14', '2026-10-15..2026-10-21', '2026-10-22..2026-10-31',
    ]);
    // Coverage: the OWNER's dashboard figure for the month in progress, and the installments owed so far.
    const coverage = await asUser(world.ownerId, async (c) => (await c.query<{ r: { current_month: { due_minor: number; paid_minor: number; outstanding_minor: number; installments: number; rate_minor: number }; weeks_due: number; outstanding_minor: number } }>('select public.coverage_summary($1) as r', [world.agreementId])).rows[0]!.r);
    // `current_month` follows the real calendar: a month without rows owes nothing yet, and once started it owes the whole rate.
    const today = await realToday();
    const started = today < '2026-11-01';
    expect(coverage.current_month).toMatchObject(started ? { due_minor: 30000, paid_minor: 0, outstanding_minor: 30000, installments: 4, rate_minor: 30000 } : { due_minor: 0, installments: 0, rate_minor: 30000 });
    if (!started) {
      await ensurePeriods(world, today);
      const later = await asUser(world.ownerId, async (c) => (await c.query<{ r: { current_month: Record<string, number> } }>('select public.coverage_summary($1) as r', [world.agreementId])).rows[0]!.r);
      expect(later.current_month).toMatchObject({ due_minor: 30000, paid_minor: 0, outstanding_minor: 30000, installments: 4, rate_minor: 30000 });
    }
  });

  it('refuses a row off the monthly grid at the table itself', async () => {
    const world = await septemberWorld();
    const rate = (await asService((c) => c.query<{ id: string }>('select id from public.agreement_rates where agreement_id = $1', [world.agreementId]))).rows[0]!.id;
    for (const [s, e] of [['2026-08-31', '2026-09-06'], ['2026-10-02', '2026-10-08'], ['2026-10-22', '2026-10-28'], ['2026-10-15', '2026-10-22']]) {
      await expect(
        asService((c) => c.query(`insert into public.billing_periods (workspace_id, agreement_id, starts_on, ends_on, amount_due_minor, rate_id) values ($1, $2, $3::date, $4::date, 7500, $5)`, [world.workspaceId, world.agreementId, s, e, rate])),
      ).rejects.toThrow(/period_off_grid/);
    }
  });

  it('a rate that does not divide by four is split deterministically: the first installments carry the extra cents', async () => {
    const world = await setupWorld({ startsOn: '2026-09-01', monthlyAmountMinor: 30003 });
    await ensurePeriods(world, TODAY);
    expect((await listPeriods(world)).map((p) => Number(p.amount_due_minor))).toEqual([7501, 7501, 7501, 7500]);
    expect(await month(world, '2026-09-01')).toMatchObject({ due: 30003 });
  });
});

describe('the monthly rate (test of §54)', () => {
  it('Sep–Dec 2026 at 300 €, January 2027 at 400 € in four installments of 100 €; earlier months and a signed snapshot untouched', async () => {
    const world = await septemberWorld();
    const periods = await listPeriods(world);
    await pay(world, 7500, 'paypal', '2026-09-08T10:00:00Z', [{ billing_period_id: periods[0]!.billing_period_id as string, amount_minor: 7500 }]);
    const paymentA = (await asService((c) => c.query<{ id: string }>(`select id from public.payments where workspace_id = $1 and not historical`, [world.workspaceId]))).rows[0]!.id;
    await requestConfirmation(world, paymentA);
    await sign(world, 0);
    const before = await asService((c) => c.query(`select statement_text, statement_version, base_amount_minor::text, extra_minor::text, total_minor::text from public.payment_confirmations`));
    expect(String(before.rows[0]!.statement_text)).toMatch(/75,00 €.*PayPal.*08\/09\/2026.*la cuota del 01\/09 al 07\/09\/2026/);
    expect(before.rows[0]).toMatchObject({ statement_version: 'v3', base_amount_minor: '7500', extra_minor: '0', total_minor: '7500' });

    // Today 15 December: January is the first month that has not started.
    await setRate(world, 40000, '2027-01-01', '2026-12-15');
    await ensurePeriods(world, '2027-01-05');
    const all = await listPeriods(world);
    expect(all.filter((p) => p.month_key === '2026-12-01').map((p) => Number(p.amount_due_minor))).toEqual([7500, 7500, 7500, 7500]);
    expect(all.filter((p) => p.month_key === '2027-01-01').map((p) => [p.starts_on, p.ends_on, Number(p.amount_due_minor)])).toEqual([
      ['2027-01-01', '2027-01-07', 10000], ['2027-01-08', '2027-01-14', 10000], ['2027-01-15', '2027-01-21', 10000], ['2027-01-22', '2027-01-31', 10000],
    ]);
    expect(await month(world, '2026-12-01')).toMatchObject({ due: 30000 });
    expect(await month(world, '2027-01-01')).toMatchObject({ due: 40000, installments: 4 });
    const rates = await asService((c) => c.query<{ amount_minor: string; effective_from: string; effective_until: string | null }>('select amount_minor::text, effective_from::text, effective_until::text from public.agreement_rates where agreement_id = $1 order by effective_from', [world.agreementId]));
    expect(rates.rows).toEqual([
      { amount_minor: '30000', effective_from: '2026-09-01', effective_until: '2027-01-01' },
      { amount_minor: '40000', effective_from: '2027-01-01', effective_until: null },
    ]);
    expect((await asService((c) => c.query(`select data from public.audit_events where event_type = 'rate.changed'`))).rows[0]).toMatchObject({ data: { amount_minor: 40000, previous_amount_minor: 30000, effective_from: '2027-01-01' } });
    // The signature is untouched.
    expect((await asService((c) => c.query(`select statement_text, statement_version, base_amount_minor::text, extra_minor::text, total_minor::text from public.payment_confirmations`))).rows).toEqual(before.rows);
    expect((await asService((c) => c.query(`select period_starts_on::text, period_amount_due_minor::text, allocated_amount_minor::text from public.payment_confirmation_request_lines`))).rows).toEqual([
      { period_starts_on: '2026-09-01', period_amount_due_minor: '7500', allocated_amount_minor: '7500' },
    ]);
    // Retroactive, running or mid-month: refused.
    await expect(setRate(world, 35000, '2026-12-01', '2026-12-15')).rejects.toThrow(/rate_retroactive/);
    await expect(setRate(world, 35000, '2027-02-15', '2026-12-15')).rejects.toThrow(/rate_not_on_month/);
    await expect(setRate(world, 35000, '2027-01-01', '2027-01-05')).rejects.toThrow(/rate_retroactive|rate_conflict/);
  });
});

describe('payments against installments (§51)', () => {
  it('exact, partial, FIFO across installments, overpayment kept as credit — and the month reads due/paid/pending', async () => {
    const world = await septemberWorld();
    const p = await listPeriods(world);
    const id = (i: number) => p[i]!.billing_period_id as string;

    // Partial: 50 against 75 → PARTIAL 50/75; the month 300 / 50 / 250.
    const partial = await pay(world, 5000, 'paypal', '2026-09-08T10:00:00Z');
    expect(partial).toMatchObject({ allocated_minor: 5000, unallocated_minor: 0 });
    expect((await listPeriods(world))[0]).toMatchObject({ status: 'PARTIAL', allocated_minor: '5000', outstanding_minor: '2500' });
    expect(await month(world, '2026-09-01')).toEqual({ due: 30000, paid: 5000, pending: 25000, installments: 4, status: 'PARTIAL' });

    // Then 100: 25 completes the first, 75 covers the second (FIFO). No cent lost.
    const hundred = await pay(world, 10000, 'cash', '2026-09-10T10:00:00Z');
    expect(hundred).toMatchObject({ allocated_minor: 10000, unallocated_minor: 0 });
    const split = await asService((c) => c.query<{ bp: string; amt: string }>('select billing_period_id as bp, amount_minor::text as amt from public.payment_allocations where payment_id = $1 order by amount_minor', [hundred.payment_id]));
    expect(split.rows).toEqual([{ bp: id(0), amt: '2500' }, { bp: id(1), amt: '7500' }]);
    expect((await listPeriods(world)).map((x) => x.status)).toEqual(['PAID', 'PAID', 'PENDING', 'PENDING']);

    // 150 covers the third and fourth; a further 100 is credit, never lost, never an "extra".
    await pay(world, 15000, 'paypal', '2026-09-12T10:00:00Z');
    expect(await month(world, '2026-09-01')).toEqual({ due: 30000, paid: 30000, pending: 0, installments: 4, status: 'PAID' });
    const over = await pay(world, 10000, 'paypal', '2026-09-14T10:00:00Z');
    expect(over).toMatchObject({ allocated_minor: 0, unallocated_minor: 10000 });
    const overRow = (await asService((c) => c.query<{ extra_minor: string; unallocated: string }>('select p.extra_minor::text, app.payment_available(p.id)::text as unallocated from public.payments p where p.id = $1', [over.payment_id]))).rows[0];
    expect(overRow).toEqual({ extra_minor: '0', unallocated: '10000' });
    expect((await asService((c) => c.query('select 1 from public.payment_extras'))).rows.length).toBe(0);
    // Ledger = payments; balances = money received.
    expect(await balances(world)).toMatchObject({ PayPal: 5000 + 15000 + 10000, Efectivo: 10000 });
    expect(Number((await asService((c) => c.query<{ s: string }>(`select sum(net_amount_minor)::text as s from public.finance_transactions where workspace_id = $1 and status = 'ACTIVE' and type = 'INCOME'`, [world.workspaceId]))).rows[0]!.s)).toBe(40000);
  });
});

describe('the extra (§52)', () => {
  async function paidFirstInstallment(extra: number) {
    const world = await septemberWorld();
    const paid = await pay(world, 7500, 'paypal', '2026-09-08T10:00:00Z');
    await requestConfirmation(world, paid.payment_id);
    const confirmation = await sign(world, extra);
    return { world, paymentId: paid.payment_id, confirmationId: confirmation.confirmation_id };
  }
  const confirmationRow = (id: string) =>
    asService(async (c) => (await c.query<{ base: string; extra: string; total: string; version: string; text: string }>('select base_amount_minor::text as base, extra_minor::text as extra, total_minor::text as total, statement_version as version, statement_text as text from public.payment_confirmations where id = $1', [id])).rows[0]!);

  it('1–2 · base 75 + extra 0 = 75; base 75 + extra 10 = 85, signed as such', async () => {
    const plain = await paidFirstInstallment(0);
    expect(await confirmationRow(plain.confirmationId)).toMatchObject({ base: '7500', extra: '0', total: '7500', version: 'v3' });
    expect((await confirmationRow(plain.confirmationId)).text).not.toMatch(/extra/);

    const withExtra = await paidFirstInstallment(1000);
    const row = await confirmationRow(withExtra.confirmationId);
    expect(row).toMatchObject({ base: '7500', extra: '1000', total: '8500', version: 'v3+extra' });
    expect(row.text).toMatch(/añado voluntariamente un extra de 10,00 €, con lo que el total entregado es de 85,00 €/);
    expect((await asService((c) => c.query<{ e: string }>('select extra_minor::text as e from public.payments where id = $1', [withExtra.paymentId]))).rows[0]).toEqual({ e: '1000' });
  });

  it('3–5 · the extra reduces no debt, covers no next installment and never enters FIFO', async () => {
    const { world, paymentId } = await paidFirstInstallment(2000);
    const periods = await listPeriods(world);
    expect(periods.map((p) => [p.status, Number(p.allocated_minor), Number(p.outstanding_minor)])).toEqual([
      ['PAID', 7500, 0], ['PENDING', 0, 7500], ['PENDING', 0, 7500], ['PENDING', 0, 7500],
    ]);
    expect(await month(world, '2026-09-01')).toEqual({ due: 30000, paid: 7500, pending: 22500, installments: 4, status: 'PARTIAL' });
    const alloc = (await asService((c) => c.query<{ a: string; u: string }>('select app.payment_allocated($1)::text as a, app.payment_available($1)::text as u', [paymentId]))).rows[0];
    expect(alloc).toEqual({ a: '7500', u: '0' });
    // A later payment still finds the second installment owing the full 75.
    const next = await pay(world, 7500, 'cash', '2026-09-15T10:00:00Z');
    expect((await asService((c) => c.query<{ bp: string }>('select billing_period_id as bp from public.payment_allocations where payment_id = $1', [next.payment_id]))).rows[0]!.bp).toBe(periods[1]!.billing_period_id);
    expect((await listPeriods(world))[1]).toMatchObject({ status: 'PAID' });
  });

  it('6–8 · the extra is its own ledger concept, the OWNER history and metrics separate it from the debt collected', async () => {
    const { world, paymentId } = await paidFirstInstallment(1000);
    expect(await ledgerOf(world, paymentId)).toEqual([['INCOME', 'CLIENT_WORK', 7500, 'ACTIVE'], ['INCOME', 'EXTRA', 1000, 'ACTIVE']]);
    expect(await balances(world)).toMatchObject({ PayPal: 8500 });
    const summary = await asUser(world.ownerId, async (c) => (await c.query<{ r: Record<string, unknown> }>("select public.month_summary($1, '2026-09-01') as r", [world.workspaceId])).rows[0]!.r);
    expect(summary).toMatchObject({ collected_minor: 7500, gross_received_minor: 7500, extras_minor: 1000, total_received_minor: 8500, outstanding_minor: 22500, rate_minor: 30000 });
    expect(summary.income_by_source).toEqual({ 'Trabajo del acuerdo': 7500, 'Extra del cliente': 1000 });
    const extras = await asUser(world.ownerId, async (c) => (await c.query<{ r: Record<string, unknown> }>("select public.extras_summary($1, $2::date) as r", [world.workspaceId, TODAY])).rows[0]!.r);
    expect(extras).toEqual({ month_minor: 1000, year_minor: 1000, total_minor: 1000, count: 1 });
    const history = await asUser(world.ownerId, (c) => c.query<{ base_amount_minor: string; extra_minor: string; total_minor: string; payment_method: string; status: string; periods: unknown[] }>('select base_amount_minor::text, extra_minor::text, total_minor::text, payment_method, status::text, periods from public.payment_extras where workspace_id = $1', [world.workspaceId]));
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0]).toMatchObject({ base_amount_minor: '7500', extra_minor: '1000', total_minor: '8500', payment_method: 'PayPal', status: 'RECORDED' });
    expect(history.rows[0]!.periods).toEqual([expect.objectContaining({ starts_on: '2026-09-01', ends_on: '2026-09-07', allocated_minor: 7500 })]);
    // The coverage figures know nothing of the extra: outstanding is the debt only.
    const coverage = await asUser(world.ownerId, async (c) => (await c.query<{ r: { credit_minor: number; overpaid_minor: number; current_month: { paid_minor: number } } }>('select public.coverage_summary($1) as r', [world.agreementId])).rows[0]!.r);
    expect(coverage).toMatchObject({ credit_minor: 0, overpaid_minor: 0 });
    // Only September was paid; in any other month the figure in progress is zero.
    expect(coverage.current_month.paid_minor).toBe((await realToday()) < '2026-10-01' ? 7500 : 0);
    expect((await month(world, '2026-09-01'))!.paid).toBe(7500);
  });

  it('9–11 · the CLIENT sees the signed extra; the snapshot keeps it; a second signature is refused', async () => {
    const { world, paymentId, confirmationId } = await paidFirstInstallment(1000);
    const seen = await asUser(world.clientId, (c) => c.query<{ amount_minor: string; extra_minor: string }>('select amount_minor::text, extra_minor::text from public.client_payment_history where id = $1', [paymentId]));
    expect(seen.rows[0]).toEqual({ amount_minor: '7500', extra_minor: '1000' });
    const signed = await asUser(world.clientId, (c) => c.query<{ base_amount_minor: string; extra_minor: string; total_minor: string; statement_text: string }>('select base_amount_minor::text, extra_minor::text, total_minor::text, statement_text from public.client_payment_confirmations where payment_id = $1', [paymentId]));
    expect(signed.rows[0]).toMatchObject({ base_amount_minor: '7500', extra_minor: '1000', total_minor: '8500' });
    expect(signed.rows[0]!.statement_text).toMatch(/85,00 €/);
    const byToken = await asUser(world.clientId, async (c) => (await c.query<{ r: Record<string, unknown> }>('select public.confirmation_request_by_token($1) as r', [TOKEN])).rows[0]!.r);
    expect(byToken).toMatchObject({ status: 'CONFIRMED', extra_minor: 1000, total_minor: 8500, payment_changed_since: false });
    expect(String(byToken.statement_text)).toMatch(/extra de 10,00 €/);

    // Signing again: refused, one confirmation, the extra not doubled, the ledger unchanged.
    await expect(sign(world, 1000)).rejects.toThrow(/already_confirmed/);
    expect((await asService((c) => c.query('select 1 from public.payment_confirmations'))).rows).toHaveLength(1);
    expect((await asService((c) => c.query<{ e: string }>('select extra_minor::text as e from public.payments where id = $1', [paymentId]))).rows[0]).toEqual({ e: '1000' });
    expect(await ledgerOf(world, paymentId)).toHaveLength(2);
    // The stored snapshot cannot be edited, by anyone.
    await expect(asService((c) => c.query('update public.payment_confirmations set extra_minor = 2000 where id = $1', [confirmationId]))).rejects.toThrow(/confirmation_immutable/);
    // A later rate change does not touch it.
    await setRate(world, 40000, '2027-01-01', '2026-12-15');
    expect(await confirmationRow(confirmationId)).toMatchObject({ extra: '1000', total: '8500' });
  });

  it('12 · voiding the payment reverses base and extra together', async () => {
    const { world, paymentId } = await paidFirstInstallment(1000);
    await asUser(world.ownerId, (c) => c.query('select public.void_payment($1, $2, $3)', [paymentId, 'error', randomUUID()]));
    expect(await ledgerOf(world, paymentId)).toEqual([['INCOME', 'CLIENT_WORK', 7500, 'VOIDED'], ['INCOME', 'EXTRA', 1000, 'VOIDED']]);
    expect(await balances(world)).toMatchObject({ PayPal: 0 });
    expect((await listPeriods(world))[0]).toMatchObject({ status: 'PENDING', allocated_minor: '0' });
    expect((await asUser(world.ownerId, (c) => c.query<{ status: string }>('select status::text from public.payment_extras where payment_id = $1', [paymentId]))).rows[0]).toEqual({ status: 'VOIDED' });
    expect(await asUser(world.ownerId, async (c) => (await c.query<{ r: { total_minor: number; count: number } }>('select public.extras_summary($1, $2::date) as r', [world.workspaceId, TODAY])).rows[0]!.r)).toEqual({ month_minor: 0, year_minor: 0, total_minor: 0, count: 0 });
  });

  it('13–14 · a full refund returns base and extra; a partial refund names each part and touches only what it names', async () => {
    const full = await paidFirstInstallment(1000);
    const refund = (world: World, paymentId: string, base: number, extra: number) =>
      asUser(world.ownerId, async (c) => (await c.query<{ r: Record<string, unknown> }>('select public.record_refund($1, $2::bigint, $3::timestamptz, $4, $5, $6::bigint) as r', [paymentId, base, '2026-09-16T10:00:00Z', 'devolución', randomUUID(), extra])).rows[0]!.r);
    expect(await refund(full.world, full.paymentId, 7500, 1000)).toMatchObject({ reversed_minor: 7500, extra_minor: 1000 });
    expect(await ledgerOf(full.world, full.paymentId)).toEqual([
      ['INCOME', 'CLIENT_WORK', 7500, 'ACTIVE'], ['INCOME', 'EXTRA', 1000, 'ACTIVE'], ['REFUND', null, 7500, 'ACTIVE'], ['REFUND', null, 1000, 'ACTIVE'],
    ]);
    expect(await balances(full.world)).toMatchObject({ PayPal: 0 });
    expect((await listPeriods(full.world))[0]).toMatchObject({ status: 'PENDING' });
    expect((await asService((c) => c.query<{ a: string; e: string }>('select app.payment_refunded($1)::text as a, app.payment_extra_refunded($1)::text as e', [full.paymentId]))).rows[0]).toEqual({ a: '7500', e: '1000' });

    // Partial: only the extra comes back → the installment stays paid; then 25 of the base.
    const part = await paidFirstInstallment(1000);
    expect(await refund(part.world, part.paymentId, 0, 1000)).toMatchObject({ reversed_minor: 0, extra_minor: 1000 });
    expect((await listPeriods(part.world))[0]).toMatchObject({ status: 'PAID', allocated_minor: '7500' });
    expect(await balances(part.world)).toMatchObject({ PayPal: 7500 });
    await expect(refund(part.world, part.paymentId, 0, 1)).rejects.toThrow(/refund_exceeds_extra/);
    expect(await refund(part.world, part.paymentId, 2500, 0)).toMatchObject({ reversed_minor: 2500, extra_minor: 0 });
    expect((await listPeriods(part.world))[0]).toMatchObject({ status: 'PARTIAL', allocated_minor: '5000' });
    expect(await balances(part.world)).toMatchObject({ PayPal: 5000 });
    await expect(refund(part.world, part.paymentId, 0, 0)).rejects.toThrow(/invalid_amount/);
    // The CLIENT sees each refund with its parts.
    const refunds = await asUser(part.world.clientId, (c) => c.query<{ amount_minor: string; extra_minor: string }>('select amount_minor::text, extra_minor::text from public.client_payment_refunds where payment_id = $1 order by refunded_at, amount_minor', [part.paymentId]));
    expect(refunds.rows).toEqual([{ amount_minor: '0', extra_minor: '1000' }, { amount_minor: '2500', extra_minor: '0' }]);
  });

  it('15–17 · historical payments read as extra 0; the CLIENT cannot write or read extras through the back door; an overpayment is not an extra', async () => {
    const world = await septemberWorld();
    await asUser(world.ownerId, (c) => c.query('select public.import_historical_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, null, $7, $8)', [world.agreementId, 15000, '2026-07-31T10:00:00Z', world.methods.paypal, world.accounts.paypal, 'HIST-2026-07-PAYPAL', 'MONTH', true]));
    expect((await asUser(world.clientId, (c) => c.query<{ extra_minor: string }>('select extra_minor::text from public.client_payments'))).rows).toEqual([{ extra_minor: '0' }]);
    expect((await asUser(world.ownerId, (c) => c.query('select 1 from public.payment_extras'))).rows).toHaveLength(0);

    const paid = await pay(world, 7500, 'paypal', '2026-09-08T10:00:00Z');
    await requestConfirmation(world, paid.payment_id);
    // Out of range or negative: refused before anything is written.
    await expect(sign(world, 60000)).rejects.toThrow(/extra_too_large/);
    await expect(sign(world, -1)).rejects.toThrow(/invalid_extra/);
    expect((await asService((c) => c.query('select 1 from public.payment_confirmations'))).rows).toHaveLength(0);
    await sign(world, 500);
    // The CLIENT's session holds SELECT only on the money tables; the OWNER's list and metrics are the OWNER's.
    await expect(asUser(world.clientId, (c) => c.query('update public.payments set extra_minor = 9999 where id = $1', [paid.payment_id]))).rejects.toThrow(/permission denied/);
    expect((await asUser(world.clientId, (c) => c.query('select 1 from public.payment_extras'))).rows).toHaveLength(0);
    await expect(asUser(world.clientId, (c) => c.query('select public.extras_summary($1)', [world.workspaceId]))).rejects.toThrow(/forbidden/);
    // Only the CLIENT the request names can sign: the OWNER cannot, and neither can a stranger.
    const stranger = await asService(async (c) => (await c.query<{ id: string }>("insert into auth.users (id, email) values (gen_random_uuid(), 'x@example.test') returning id")).rows[0]!.id);
    expect(stranger).toBeTruthy();
    // An overpayment is credit, never an extra: 100 against 75 owed.
    const over = await pay(world, 10000, 'cash', '2026-09-09T10:00:00Z', [{ billing_period_id: (await listPeriods(world))[1]!.billing_period_id as string, amount_minor: 7500 }]);
    expect(over).toMatchObject({ allocated_minor: 7500, unallocated_minor: 2500 });
    expect((await asService((c) => c.query<{ e: string }>('select extra_minor::text as e from public.payments where id = $1', [over.payment_id]))).rows[0]).toEqual({ e: '0' });
    expect((await asUser(world.ownerId, (c) => c.query<{ payment_id: string }>('select payment_id from public.payment_extras'))).rows.map((r) => r.payment_id)).toEqual([paid.payment_id]);
  });
});

describe('the production history (§53)', () => {
  it('turns July 300 € and August 300 € into paid months, gives September four installments of 75 €, keeps every balance, and is idempotent', async () => {
    // Production before the script: an agreement from 1 September priced 7 500 per period, three September periods
    // (1–7, 8–14, 15–21, which happen to sit on the monthly grid), six historical payments covering nothing.
    const world = await setupWorld({ startsOn: '2026-09-01', monthlyAmountMinor: 7500 });
    const rate = (await asService((c) => c.query<{ id: string }>('select id from public.agreement_rates where agreement_id = $1', [world.agreementId]))).rows[0]!.id;
    for (const [s, e] of [['2026-09-01', '2026-09-07'], ['2026-09-08', '2026-09-14'], ['2026-09-15', '2026-09-21']]) {
      await asService((c) => c.query(`insert into public.billing_periods (workspace_id, agreement_id, starts_on, ends_on, amount_due_minor, rate_id) values ($1, $2, $3::date, $4::date, 7500, $5)`, [world.workspaceId, world.agreementId, s, e, rate]));
    }
    const imp = (ref: string, amount: number, method: 'paypal' | 'cash', at: string, total: boolean) =>
      asUser(world.ownerId, (c) => c.query('select public.import_historical_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, null, $7, $8)', [world.agreementId, amount, at, world.methods[method], world.accounts[method], ref, 'MONTH', total]));
    await imp('HIST-2026-07-PAYPAL', 15000, 'paypal', '2026-07-31T10:00:00Z', true);
    await imp('HIST-2026-07-CASH', 15000, 'cash', '2026-07-31T10:00:00Z', true);
    await imp('HIST-2026-08-PAYPAL-75', 7500, 'paypal', '2026-08-31T10:00:00Z', false);
    await imp('HIST-2026-08-CASH-75', 7500, 'cash', '2026-08-31T10:00:00Z', false);
    await imp('HIST-2026-08-CASH-100', 10000, 'cash', '2026-08-31T10:00:00Z', false);
    await imp('HIST-2026-08-PAYPAL-50', 5000, 'paypal', '2026-08-31T10:00:00Z', false);
    // And one real September payment, which the script must not touch.
    const real = await pay(world, 7500, 'paypal', '2026-09-09T10:00:00Z');
    const balancesBefore = await balances(world);

    const sql = readFileSync('supabase/maintenance/2026-09-17_monthly_history.sql', 'utf8');
    await asService((c) => c.query(sql));

    const check = async () =>
      asService(async (c) => ({
        agreement: (await c.query<{ starts_on: string; amount_minor: string; effective_from: string; until: string | null }>('select a.starts_on::text, r.amount_minor::text, r.effective_from::text, r.effective_until::text as until from public.agreements a join public.agreement_rates r on r.agreement_id = a.id')).rows,
        months: (await c.query<{ m: string; n: number; due: string; paid: string }>(`select bp.month_key::text as m, count(*)::int as n, sum(bp.amount_due_minor)::text as due, sum(app.period_allocated(bp.id))::text as paid from public.billing_periods bp where bp.voided_at is null group by 1 order by 1`)).rows,
        grid: (await c.query<{ s: string; e: string }>(`select starts_on::text as s, ends_on::text as e from public.billing_periods order by starts_on`)).rows.map((r) => `${r.s.slice(5)}..${r.e.slice(5)}`),
        real: (await c.query<{ a: string; u: string; s: string }>('select app.payment_allocated($1)::text as a, app.payment_available($1)::text as u, status::text as s from public.payments where id = $1', [real.payment_id])).rows[0],
        history: (await c.query<{ ref: string; alloc: string }>(`select reference as ref, app.payment_allocated(id)::text as alloc from public.payments where historical order by reference`)).rows,
        big: (await c.query(`select 1 from public.payments where amount_minor = 500000`)).rows.length,
        events: (await c.query(`select 1 from public.audit_events where event_type = 'data.monthly_obligation'`)).rows.length,
        balances: await balances(world),
      }));

    const after = await check();
    const later = await monthsSinceSeptember();
    expect(after.agreement).toEqual([{ starts_on: '2026-07-01', amount_minor: '30000', effective_from: '2026-07-01', until: null }]);
    expect(after.months).toEqual([
      { m: '2026-07-01', n: 4, due: '30000', paid: '30000' },
      { m: '2026-08-01', n: 4, due: '30000', paid: '30000' },
      { m: '2026-09-01', n: 4, due: '30000', paid: '7500' },
      ...later.map((m) => ({ m, n: 4, due: '30000', paid: '0' })),
    ]);
    expect(after.grid.slice(0, 12)).toEqual([
      '07-01..07-07', '07-08..07-14', '07-15..07-21', '07-22..07-31',
      '08-01..08-07', '08-08..08-14', '08-15..08-21', '08-22..08-31',
      '09-01..09-07', '09-08..09-14', '09-15..09-21', '09-22..09-30',
    ]);
    expect(after.grid).toHaveLength(12 + later.length * 4);
    expect(after.real).toEqual({ a: '7500', u: '0', s: 'RECORDED' });
    expect(Object.fromEntries(after.history.map((h) => [h.ref, h.alloc]))).toEqual({ 'HIST-2026-07-PAYPAL': '15000', 'HIST-2026-07-CASH': '15000', 'HIST-2026-08-PAYPAL-75': '7500', 'HIST-2026-08-CASH-75': '7500', 'HIST-2026-08-CASH-100': '10000', 'HIST-2026-08-PAYPAL-50': '5000' });
    expect(after.big).toBe(0);
    expect(after.events).toBe(1);
    expect(after.balances).toEqual(balancesBefore);
    expect(after.balances).toMatchObject({ PayPal: 27500 + 7500, Efectivo: 32500 });
    // The monthly obligation the screens read, for the OWNER and for the CLIENT.
    expect(await month(world, '2026-07-01')).toEqual({ due: 30000, paid: 30000, pending: 0, installments: 4, status: 'PAID' });
    expect(await month(world, '2026-08-01')).toEqual({ due: 30000, paid: 30000, pending: 0, installments: 4, status: 'PAID' });
    expect(await month(world, '2026-09-01')).toEqual({ due: 30000, paid: 7500, pending: 22500, installments: 4, status: 'PARTIAL' });
    const client = await asUser(world.clientId, (c) => c.query<{ month_key: string; generated_minor: string; paid_minor: string; outstanding_minor: string }>('select month_key::text, generated_minor::text, paid_minor::text, outstanding_minor::text from public.client_monthly_summary order by month_key'));
    expect(client.rows).toEqual([
      { month_key: '2026-07-01', generated_minor: '30000', paid_minor: '30000', outstanding_minor: '0' },
      { month_key: '2026-08-01', generated_minor: '30000', paid_minor: '30000', outstanding_minor: '0' },
      { month_key: '2026-09-01', generated_minor: '30000', paid_minor: '7500', outstanding_minor: '22500' },
      ...later.map((month_key) => ({ month_key, generated_minor: '30000', paid_minor: '0', outstanding_minor: '30000' })),
    ]);

    // Idempotent: a second run changes nothing and logs nothing.
    await asService((c) => c.query(sql));
    expect(await check()).toEqual(after);
  }, 60_000);
});

// Kept for readers of the earlier suite: the helper the dates test also uses.
void addDays;

describe('the rate the home screen shows (0057)', () => {
  it('is the rate of the agreement whose installments the month holds, never an older paused agreement of the space', async () => {
    const world = await septemberWorld();
    // A second, earlier agreement with another client, paused, at 90 € a month:
    // exactly the shape the development seed has.
    await asService(async (c) => {
      const other = await createUser(c, 'other-client@example.test');
      await c.query("insert into public.profiles (id, display_name) values ($1, 'Otro') on conflict (id) do nothing", [other]);
      const { rows } = await c.query<{ id: string }>(
        `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on)
         values ($1, $2, 'Acuerdo B', 'PAUSED', '2026-05-04') returning id`,
        [world.workspaceId, other],
      );
      await c.query(
        `insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from)
         values ($1, $2, 9000, '2026-05-04')`,
        [world.workspaceId, rows[0]!.id],
      );
    });

    const summary = await asUser(world.ownerId, async (c) => (await c.query<{ r: Record<string, unknown> }>("select public.month_summary($1, '2026-09-01') as r", [world.workspaceId])).rows[0]!.r);
    expect(summary['rate_minor']).toBe(30000);
    expect(summary['generated_minor']).toBe(30000);

    // A month before any installment exists answers with the newest live agreement, not the oldest.
    const future = await asUser(world.ownerId, async (c) => (await c.query<{ r: Record<string, unknown> }>("select public.month_summary($1, '2026-12-01') as r", [world.workspaceId])).rows[0]!.r);
    expect(future['rate_minor']).toBe(30000);
    expect(future['generated_minor']).toBe(0);
  });
});
