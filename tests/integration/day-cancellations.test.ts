import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Days not charged (0059).
 *
 * The OWNER names the days and the amounts, the CLIENT signs, and only the
 * signature lowers what the installments owe. June 2026 at 300 €/month is
 * four installments of 75 €: 1–7, 8–14, 15–21 and 22–30. The days 21–27 touch
 * two of them: one day of 15–21 (1/7 × 75 = 10,71 €) and six of the nine days
 * of 22–30 (6/9 × 75 = 50,00 €).
 */

type Period = { billing_period_id: string; starts_on: string; amount_due_minor: string; allocated_minor: string; status: string };

async function periods(world: World): Promise<Period[]> {
  return (await listPeriods(world)) as Period[];
}

async function periodOf(world: World, startsOn: string): Promise<Period> {
  return (await periods(world)).find((p) => p.starts_on === startsOn)!;
}

async function preview(world: World, from: string, to: string) {
  return asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ r: { suggested_minor: number; lines: Array<Record<string, unknown>> } }>(
      'select public.day_cancellation_preview($1, $2::date, $3::date) as r',
      [world.agreementId, from, to],
    );
    return rows[0]!.r;
  });
}

async function request(
  world: World,
  from: string,
  to: string,
  lines: Array<{ billing_period_id: string; amount_minor: number }> | null = null,
  reason = 'Estaba malo',
  days = 14,
) {
  return asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ r: { cancellation_id: string; amount_minor: number } }>(
      'select public.request_day_cancellation($1, $2::date, $3::date, $4, $5::jsonb, $6) as r',
      [world.agreementId, from, to, reason, lines === null ? null : JSON.stringify(lines), days],
    );
    return rows[0]!.r;
  });
}

async function sign(world: World, cancellationId: string, userId = world.clientId) {
  const signature = await signatureTicket(world, userId);
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{ r: { moved_minor: number; credit_minor: number } }>(
      'select public.confirm_day_cancellation($1, $2) as r',
      [cancellationId, signature.ticketId],
    );
    return rows[0]!.r;
  });
}

async function recordPayment(world: World, amount: number, allocations: Array<{ billing_period_id: string; amount_minor: number }> | null = null) {
  return asUser(world.ownerId, async (c) => {
    const { rows } = await c.query<{ r: { payment_id: string } }>(
      'select public.record_payment($1, $2, $3::timestamptz, $4, $5, null, null, $6::jsonb, null) as r',
      [world.agreementId, amount, '2026-06-28T10:00:00Z', world.methods.paypal, world.accounts.paypal,
       allocations === null ? null : JSON.stringify(allocations)],
    );
    return rows[0]!.r.payment_id;
  });
}

async function notifications(type: string) {
  return asService(async (c) => {
    const { rows } = await c.query<{ user_id: string; entity_id: string }>(
      'select user_id, entity_id from public.notifications where type = $1::public.notification_type',
      [type],
    );
    return rows;
  });
}

describe('days not charged', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
  });

  it('splits the days between the installments they touch and suggests the proportional part', async () => {
    const plan = await preview(world, '2026-06-21', '2026-06-27');

    expect(plan.lines.map((l) => [l.starts_on, l.days, l.suggested_minor])).toEqual([
      ['2026-06-15', 1, 1071],
      ['2026-06-22', 6, 5000],
    ]);
    expect(plan.suggested_minor).toBe(6071);
  });

  it('changes nothing until the CLIENT signs, and then lowers exactly what was written', async () => {
    const before = await periods(world);
    const fifteenth = await periodOf(world, '2026-06-15');
    const twentySecond = await periodOf(world, '2026-06-22');

    const { cancellation_id } = await request(world, '2026-06-21', '2026-06-27', [
      { billing_period_id: fifteenth.billing_period_id, amount_minor: 1000 },
      { billing_period_id: twentySecond.billing_period_id, amount_minor: 6000 },
    ]);

    expect(await periods(world)).toEqual(before);
    expect((await notifications('DAY_CANCELLATION_REQUESTED')).map((n) => n.user_id)).toEqual([world.clientId]);

    const result = await sign(world, cancellation_id);
    expect(result.moved_minor).toBe(0);

    expect(Number((await periodOf(world, '2026-06-15')).amount_due_minor)).toBe(6500);
    expect(Number((await periodOf(world, '2026-06-22')).amount_due_minor)).toBe(1500);

    const cancelled = await asService(async (c) => {
      const { rows } = await c.query<{ starts_on: string; cancelled_minor: string }>(
        `select starts_on::text, cancelled_minor::text from public.billing_periods where cancelled_minor > 0 order by starts_on`,
      );
      return rows;
    });
    expect(cancelled).toEqual([
      { starts_on: '2026-06-15', cancelled_minor: '1000' },
      { starts_on: '2026-06-22', cancelled_minor: '6000' },
    ]);

    const month = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { generated_minor: number } }>('select public.month_summary($1, $2::date) as r', [
        world.workspaceId,
        '2026-06-01',
      ]);
      return rows[0]!.r;
    });
    expect(month.generated_minor).toBe(30000 - 7000);
    expect((await notifications('DAY_CANCELLATION_CONFIRMED')).map((n) => n.user_id)).toEqual([world.ownerId]);
  });

  it('an installment cancelled in full owes nothing, reads CANCELLED and does not break the run of paid ones', async () => {
    const first = await periodOf(world, '2026-06-01');
    await recordPayment(world, 7500, [{ billing_period_id: first.billing_period_id, amount_minor: 7500 }]);

    const second = await periodOf(world, '2026-06-08');
    const { cancellation_id } = await request(world, '2026-06-08', '2026-06-14', [
      { billing_period_id: second.billing_period_id, amount_minor: 7500 },
    ]);
    await sign(world, cancellation_id);

    const row = await periodOf(world, '2026-06-08');
    expect(Number(row.amount_due_minor)).toBe(0);
    expect(row.status).toBe('CANCELLED');

    const coverage = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { weeks: number; next_pending: { starts_on: string }; paid_through: string } }>(
        'select public.coverage_summary($1) as r',
        [world.agreementId],
      );
      return rows[0]!.r;
    });
    expect(coverage.weeks).toBe(3);
    expect(coverage.paid_through).toBe('2026-06-07');
    expect(coverage.next_pending.starts_on).toBe('2026-06-15');
  });

  it('money already on a cancelled installment moves to the oldest one still owing, and stale confirmations close', async () => {
    const twentySecond = await periodOf(world, '2026-06-22');
    const paymentId = await recordPayment(world, 7500, [{ billing_period_id: twentySecond.billing_period_id, amount_minor: 7500 }]);

    const token = randomBytes(32).toString('base64url');
    await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, token]));

    const { cancellation_id } = await request(world, '2026-06-24', '2026-06-29', [
      { billing_period_id: twentySecond.billing_period_id, amount_minor: 5000 },
    ]);
    const result = await sign(world, cancellation_id);

    expect(result.moved_minor).toBe(5000);
    expect(result.credit_minor).toBe(0);

    const after = await periods(world);
    const byStart = Object.fromEntries(after.map((p) => [p.starts_on, [Number(p.amount_due_minor), Number(p.allocated_minor), p.status]]));
    expect(byStart['2026-06-22']).toEqual([2500, 2500, 'PAID']);
    expect(byStart['2026-06-01']).toEqual([7500, 5000, 'PARTIAL']);

    const open = await asService(async (c) => {
      const { rows } = await c.query('select id from public.payment_confirmation_requests where payment_id = $1 and revoked_at is null', [paymentId]);
      return rows;
    });
    expect(open).toHaveLength(0);
  });

  it('with nothing left owing, the freed money stays as credit on the payment', async () => {
    const all = await periods(world);
    const paymentId = await recordPayment(world, 30000);
    const last = all.at(-1)!;

    const { cancellation_id } = await request(world, '2026-06-22', '2026-06-30', [
      { billing_period_id: last.billing_period_id, amount_minor: 7500 },
    ]);
    const result = await sign(world, cancellation_id);
    expect(result.credit_minor).toBe(7500);

    const available = await asService(async (c) => {
      const { rows } = await c.query<{ v: string }>('select app.payment_available($1)::text as v', [paymentId]);
      return Number(rows[0]!.v);
    });
    expect(available).toBe(7500);
  });

  it('while the signature is pending no overdue notice goes out for those installments, to either side', async () => {
    const twentySecond = await periodOf(world, '2026-06-22');
    await request(world, '2026-06-22', '2026-06-30', [{ billing_period_id: twentySecond.billing_period_id, amount_minor: 7500 }]);

    await asService((c) => c.query('select public.run_notification_jobs()'));

    const owner = (await notifications('PAYMENT_OVERDUE')).map((n) => n.entity_id);
    expect(owner).not.toContain(twentySecond.billing_period_id);
    expect(owner.length).toBeGreaterThan(0);
  });

  it('a pause silences the overdue notices of its days (BR-23)', async () => {
    await asUser(world.ownerId, (c) => c.query("select public.pause_agreement($1, '2026-06-01', '2026-06-30', 'Vacaciones')", [world.agreementId]));
    await asService((c) => c.query('select public.run_notification_jobs()'));

    expect(await notifications('PAYMENT_OVERDUE')).toHaveLength(0);
    expect(await notifications('WEEK_UNPUBLISHED_REMINDER')).toHaveLength(0);
  });

  it('refuses what does not add up', async () => {
    const twentySecond = await periodOf(world, '2026-06-22');

    // More than the installment owes.
    await expect(
      request(world, '2026-06-22', '2026-06-30', [{ billing_period_id: twentySecond.billing_period_id, amount_minor: 7501 }]),
    ).rejects.toThrow(/solo se pueden cancelar/);

    // Days of a month that has not started have no installment yet.
    await expect(request(world, '2026-06-29', '2026-07-02')).rejects.toThrow(/no tiene cuota/);

    // No reason, no ticket: it is what the CLIENT reads.
    await expect(request(world, '2026-06-22', '2026-06-23', null, '   ')).rejects.toThrow(/motivo/);

    // Overlapping a ticket still waiting for its signature.
    await request(world, '2026-06-22', '2026-06-23');
    await expect(request(world, '2026-06-23', '2026-06-25')).rejects.toThrow(/Ya hay días cancelados/);

    // Only the OWNER asks, only the CLIENT signs.
    await expect(
      asUser(world.clientId, (c) =>
        c.query("select public.request_day_cancellation($1, '2026-06-01'::date, '2026-06-02'::date, 'x', null, 14)", [world.agreementId]),
      ),
    ).rejects.toThrow();
    const { cancellation_id } = await request(world, '2026-06-01', '2026-06-02');
    await expect(sign(world, cancellation_id, world.ownerId)).rejects.toThrow(/Solo la persona/);
  });

  it('a withdrawn or expired ticket cannot be signed, and frees its days', async () => {
    const withdrawn = await request(world, '2026-06-22', '2026-06-23');
    await asUser(world.ownerId, (c) => c.query('select public.withdraw_day_cancellation($1, $2)', [withdrawn.cancellation_id, 'Me equivoqué']));
    await expect(sign(world, withdrawn.cancellation_id)).rejects.toThrow(/retirado/);

    const expired = await request(world, '2026-06-22', '2026-06-23');
    await asService(async (c) => {
      await c.query('alter table public.day_cancellations disable trigger day_cancellations_guard');
      await c.query("update public.day_cancellations set expires_at = now() - interval '1 minute' where id = $1", [expired.cancellation_id]);
      await c.query('alter table public.day_cancellations enable trigger day_cancellations_guard');
    });
    await expect(sign(world, expired.cancellation_id)).rejects.toThrow(/caducado/);

    // Neither blocks a new ticket for the same days.
    await expect(request(world, '2026-06-22', '2026-06-23')).resolves.toBeTruthy();
  });

  it('annulling a signed ticket puts the debt back and tells the CLIENT; nothing is rewritten', async () => {
    const twentySecond = await periodOf(world, '2026-06-22');
    const { cancellation_id } = await request(world, '2026-06-22', '2026-06-30', [
      { billing_period_id: twentySecond.billing_period_id, amount_minor: 7500 },
    ]);
    await sign(world, cancellation_id);
    expect((await periodOf(world, '2026-06-22')).status).toBe('CANCELLED');

    await expect(
      asUser(world.ownerId, (c) => c.query('select public.withdraw_day_cancellation($1, null)', [cancellation_id])),
    ).rejects.toThrow(/anúlalo/);
    await expect(
      asUser(world.ownerId, (c) => c.query('select public.annul_day_cancellation($1, $2)', [cancellation_id, ' '])),
    ).rejects.toThrow(/por qué/);

    await asUser(world.ownerId, (c) => c.query('select public.annul_day_cancellation($1, $2)', [cancellation_id, 'Al final sí trabajó']));

    const row = await periodOf(world, '2026-06-22');
    expect(Number(row.amount_due_minor)).toBe(7500);
    expect(row.status).toBe('PENDING');
    expect((await notifications('DAY_CANCELLATION_ANNULLED')).map((n) => n.user_id)).toEqual([world.clientId]);

    await expect(
      asService((c) => c.query("update public.day_cancellations set reason = 'otro' where id = $1", [cancellation_id])),
    ).rejects.toThrow(/no se pueden cambiar/);
    await expect(
      asService((c) => c.query('delete from public.day_cancellations where id = $1', [cancellation_id])),
    ).rejects.toThrow(/no se borra/);
  });

  it('the CLIENT reads their own tickets; the payment receipt names the cancelled days', async () => {
    const twentySecond = await periodOf(world, '2026-06-22');
    const paymentId = await recordPayment(world, 2500, [{ billing_period_id: twentySecond.billing_period_id, amount_minor: 2500 }]);
    const { cancellation_id } = await request(world, '2026-06-22', '2026-06-27', [
      { billing_period_id: twentySecond.billing_period_id, amount_minor: 5000 },
    ]);
    await sign(world, cancellation_id);

    const seen = await asUser(world.clientId, async (c) => {
      const { rows } = await c.query<{ reason: string; lines: string }>(
        `select c.reason, (select count(*) from public.day_cancellation_lines l where l.cancellation_id = c.id)::text as lines
         from public.day_cancellations c`,
      );
      return rows;
    });
    expect(seen).toEqual([{ reason: 'Estaba malo', lines: '1' }]);

    const receipt = await asUser(world.clientId, async (c) => {
      const { rows } = await c.query<{ r: { installments: Array<{ cancelled_minor: number; cancelled_days: unknown[] }> } }>(
        'select public.payment_receipt($1) as r',
        [paymentId],
      );
      return rows[0]!.r;
    });
    expect(receipt.installments[0]!.cancelled_minor).toBe(5000);
    expect(receipt.installments[0]!.cancelled_days).toEqual([{ from: '2026-06-22', to: '2026-06-27', amount_minor: 5000 }]);
  });
});
