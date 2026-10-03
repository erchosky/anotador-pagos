import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * Debt is owed week by week (mission §5) and a signature covers exactly one
 * distribution (§6).
 */

async function rpc<T>(userId: string, sql: string, values: unknown[]): Promise<T> {
  return asUser(userId, async (client) => {
    const { rows } = await client.query<{ result: T }>(sql, values);
    return rows[0]!.result;
  });
}

async function pay(world: World, amount: number, allocations: Array<{ billing_period_id: string; amount_minor: number }> | null, paidAt = '2026-06-25T10:00:00Z') {
  return rpc<{ payment_id: string; allocated_minor: number }>(
    world.ownerId,
    'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, null) as result',
    [world.agreementId, amount, paidAt, world.methods.paypal, world.accounts.paypal, allocations ? JSON.stringify(allocations) : null],
  );
}

describe('overpaid week + unpaid week', () => {
  let world: World;
  let weekA: string;
  let weekB: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-10');
    const periods = await listPeriods(world);
    weekA = periods[0]!.billing_period_id as string;
    weekB = periods[1]!.billing_period_id as string;
    // A manual overpayment of week A: 150 € on a 75 € week. Week B untouched.
    await pay(world, 15000, [{ billing_period_id: weekA, amount_minor: 15000 }]);
  });

  it('due 150 · covered 75 · pending 75 · overpaid 75 — the excess of A never covers B (fix pack §1)', async () => {
    const periods = await listPeriods(world);
    expect(periods.map((p) => p.status)).toEqual(['OVERPAID', 'PENDING', 'PENDING', 'PENDING']); // June's four installments (0054)

    // `month_summary` is what the OWNER dashboard, the close screen and the
    // exports read; there is no second computation in TypeScript.
    const june = await rpc<Record<string, number>>(world.ownerId, 'select public.month_summary($1, $2::date) as result', [
      world.workspaceId,
      '2026-06-01',
    ]);
    expect(june.generated_minor).toBe(30000);
    expect(june.collected_minor).toBe(7500);
    expect(june.outstanding_minor).toBe(22500);
    expect(june.overpaid_minor).toBe(7500);
    expect(june.collected_minor! + june.outstanding_minor!).toBe(june.generated_minor);

    const series = await asUser(world.ownerId, (c) =>
      c.query<{ generated_minor: string; collected_minor: string; outstanding_minor: string; overpaid_minor: string }>(
        `select generated_minor, collected_minor, outstanding_minor, overpaid_minor
           from public.monthly_series($1, '2026-06-01', '2026-06-30') where month = '2026-06-01'`,
        [world.workspaceId],
      ),
    );
    expect(series.rows.map((r) => [Number(r.generated_minor), Number(r.collected_minor), Number(r.outstanding_minor), Number(r.overpaid_minor)])).toEqual([
      [30000, 7500, 22500, 7500],
    ]);

    const coverage = await rpc<Record<string, unknown>>(world.ownerId, 'select public.coverage_summary($1) as result', [world.agreementId]);
    expect(coverage.outstanding_minor).toBe(22500); // B, C and D have all ended by now
    expect(coverage.overpaid_minor).toBe(7500);
    expect(coverage.paid_through).toBe('2026-06-07');
    expect((coverage.next_pending as { id: string }).id).toBe(weekB);

    const checklist = await rpc<{ items: Array<{ code: string; amount_minor?: number }> }>(
      world.ownerId,
      'select public.month_close_checklist($1, $2::date) as result',
      [world.workspaceId, '2026-06-01'],
    );
    expect(checklist.items.find((i) => i.code === 'weeks_outstanding')?.amount_minor).toBe(22500);
  });

  it('A paid, B pending, C paid → paid through A, next pending B; the same answer for the CLIENT (final QA §11)', async () => {
    await ensurePeriods(world, '2026-06-17');
    const periods = await listPeriods(world);
    const weekC = periods[2]!.billing_period_id as string;
    await pay(world, 7500, [{ billing_period_id: weekC, amount_minor: 7500 }]);
    expect((await listPeriods(world)).map((p) => p.status)).toEqual(['OVERPAID', 'PENDING', 'PAID', 'PENDING']);

    type Coverage = { paid_through: string | null; next_pending: { id: string } | null; weeks: number; outstanding_minor: number };
    const owner = await rpc<Coverage>(world.ownerId, 'select public.coverage_summary($1) as result', [world.agreementId]);
    expect(owner.paid_through).toBe('2026-06-07');
    expect(owner.next_pending?.id).toBe(weekB);
    expect(owner.outstanding_minor).toBe(15000); // B and D

    // The CLIENT runs the same function over the weeks it may see. B has
    // started (0047), so it exists for the CLIENT with or without a report:
    // the gap is the same on both sides.
    const client = await rpc<Coverage>(world.clientId, 'select public.coverage_summary($1) as result', [world.agreementId]);
    expect(client).toMatchObject({ weeks: 4, paid_through: '2026-06-07', outstanding_minor: 15000 });
    expect(client.next_pending?.id).toBe(weekB);
  });

  it('the CLIENT summary says the same, with the excess reported apart', async () => {
    // Publish week B so it exists for the CLIENT; week A is visible because money landed on it.
    await asUser(world.ownerId, async (c) => {
      const report = await c.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [weekB]);
      await c.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        report.rows[0]!.id,
        'B',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'b' } }]),
      ]);
      await c.query('select public.publish_weekly_report($1, null, null)', [report.rows[0]!.id]);
    });
    const months = await asUser(world.clientId, (c) =>
      c.query<Record<string, string>>('select * from public.client_monthly_summary'),
    );
    expect(months.rows).toHaveLength(1);
    expect(Number(months.rows[0]!.outstanding_minor)).toBe(22500);
    expect(Number(months.rows[0]!.overpaid_minor)).toBe(7500);
    expect(Number(months.rows[0]!.paid_minor)).toBe(7500);
  });

  it('a closed month freezes the per-week figure', async () => {
    const closure = await rpc<{ summary: { outstanding_minor: number } }>(
      world.ownerId,
      'select public.close_month($1, $2::date, null) as result',
      [world.workspaceId, '2026-06-01'],
    );
    expect(closure.summary.outstanding_minor).toBe(22500);
    const stored = await asService((c) =>
      c.query<{ outstanding_minor: string }>('select outstanding_minor from public.monthly_closures where month = $1', ['2026-06-01']),
    );
    expect(Number(stored.rows[0]!.outstanding_minor)).toBe(22500);
  });
});

describe('reallocation and confirmations', () => {
  let world: World;
  let weekA: string;
  let weekB: string;
  let paymentId: string;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-10');
    const periods = await listPeriods(world);
    weekA = periods[0]!.billing_period_id as string;
    weekB = periods[1]!.billing_period_id as string;
    ({ payment_id: paymentId } = await pay(world, 7500, [{ billing_period_id: weekA, amount_minor: 7500 }]));
  });

  async function request(token: string) {
    return asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, token]));
  }

  async function reallocate(allocations: Array<{ billing_period_id: string; amount_minor: number }>, reason = 'Semana equivocada') {
    return rpc<Record<string, number>>(world.ownerId, 'select public.reallocate_payment($1, $2::jsonb, $3) as result', [
      paymentId,
      JSON.stringify(allocations),
      reason,
    ]);
  }

  it('moves the money atomically and records before, after, who, when and why', async () => {
    const result = await reallocate([{ billing_period_id: weekB, amount_minor: 7500 }]);
    expect(result.allocated_minor).toBe(7500);
    const periods = await listPeriods(world);
    expect(periods.map((p) => p.status)).toEqual(['PENDING', 'PAID', 'PENDING', 'PENDING']);

    const audit = await asService((c) =>
      c.query<{ actor_user_id: string; data: { before: unknown[]; after: unknown[]; reason: string } }>(
        `select actor_user_id, data from public.audit_events where event_type = 'payment.reallocated' and entity_id = $1`,
        [paymentId],
      ),
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.actor_user_id).toBe(world.ownerId);
    expect(audit.rows[0]!.data.before).toEqual([{ billing_period_id: weekA, amount_minor: 7500 }]);
    expect(audit.rows[0]!.data.after).toEqual([{ billing_period_id: weekB, amount_minor: 7500 }]);
    expect(audit.rows[0]!.data.reason).toBe('Semana equivocada');
  });

  it('revokes a pending request that described the old distribution', async () => {
    await request('p'.repeat(40));
    const result = await reallocate([{ billing_period_id: weekB, amount_minor: 7500 }]);
    expect(result.confirmation_requests_revoked).toBe(1);

    const state = await rpc<{ status: string; matches_allocations: boolean; revoke_reason: string }>(
      world.ownerId,
      'select public.payment_confirmation_state($1) as result',
      [paymentId],
    );
    expect(state.status).toBe('REVOKED');
    expect(state.revoke_reason).toMatch(/Reparto/);

    // The CLIENT can no longer sign it, and a new request can be issued.
    const signature = (await signatureTicket(world, world.clientId)).ticketId;
    await expect(
      asUser(world.clientId, (c) =>
        c.query('select public.confirm_payment_request($1, $2)', ['p'.repeat(40), signature]),
      ),
    ).rejects.toThrow(/request_revoked/);
    await request('q'.repeat(40));
  });

  it('keeps a signed confirmation as history and marks it as an earlier distribution', async () => {
    await request('r'.repeat(40));
    const signature = (await signatureTicket(world, world.clientId)).ticketId;
    await asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2)', ['r'.repeat(40), signature]));

    const before = await rpc<{ matches_allocations: boolean }>(world.ownerId, 'select public.payment_confirmation_state($1) as result', [paymentId]);
    expect(before.matches_allocations).toBe(true);

    const result = await reallocate([{ billing_period_id: weekB, amount_minor: 7500 }]);
    expect(result.confirmation_requests_revoked).toBe(0);
    expect(result.signed_confirmations_superseded).toBe(1);

    const after = await rpc<{ status: string; matches_allocations: boolean }>(world.ownerId, 'select public.payment_confirmation_state($1) as result', [paymentId]);
    expect(after.status).toBe('CONFIRMED');
    expect(after.matches_allocations).toBe(false);

    // The signature is intact, still readable by the CLIENT, and flagged.
    const signatures = await asUser(world.clientId, (c) =>
      c.query<{ matches_allocations: boolean; statement_text: string }>(
        'select matches_allocations, statement_text from public.client_payment_confirmations where payment_id = $1',
        [paymentId],
      ),
    );
    expect(signatures.rows).toHaveLength(1);
    expect(signatures.rows[0]!.matches_allocations).toBe(false);

    // A new request is refused while the signed one still holds the slot…
    await expect(request('t'.repeat(40))).rejects.toThrow(/request_already_open/);
    // …until the OWNER withdraws it explicitly (0030), which keeps the signature.
    const state = await rpc<{ request_id: string }>(world.ownerId, 'select public.payment_confirmation_state($1) as result', [paymentId]);
    await asUser(world.ownerId, (c) => c.query('select public.revoke_payment_confirmation($1, $2)', [state.request_id, 'Reparto cambiado']));
    await request('t'.repeat(40));
    const kept = await asService((c) => c.query('select id from public.payment_confirmations where payment_id = $1', [paymentId]));
    expect(kept.rows).toHaveLength(1);
  });

  it('respects the refunded amount and refuses voided payments and periods', async () => {
    await rpc(world.ownerId, 'select public.record_refund($1, 2500, $2::timestamptz, null, null) as result', [paymentId, '2026-06-26T10:00:00Z']);
    await expect(reallocate([{ billing_period_id: weekB, amount_minor: 7500 }])).rejects.toThrow(/allocation_exceeds_payment/);
    const ok = await reallocate([{ billing_period_id: weekB, amount_minor: 5000 }]);
    expect(ok.unallocated_minor).toBe(0);

    await asUser(world.ownerId, (c) => c.query('select public.void_billing_period($1, null)', [weekA]));
    await expect(reallocate([{ billing_period_id: weekA, amount_minor: 5000 }])).rejects.toThrow(/period_voided/);
  });

  it('150 € signed as A+B, then moved to B+C: the signature and its snapshot survive, and say A+B (final QA §12)', async () => {
    // Fresh world: three weeks, one 150 € payment split A+B.
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-17');
    const periods = await listPeriods(world);
    const [a, b, c] = periods.map((p) => p.billing_period_id as string) as [string, string, string];
    ({ payment_id: paymentId } = await pay(world, 15000, [
      { billing_period_id: a, amount_minor: 7500 },
      { billing_period_id: b, amount_minor: 7500 },
    ]));
    await request('t'.repeat(40));
    const signature = (await signatureTicket(world, world.clientId)).ticketId;
    await asUser(world.clientId, (cl) => cl.query('select public.confirm_payment_request($1, $2)', ['t'.repeat(40), signature]));

    const result = await reallocate([
      { billing_period_id: b, amount_minor: 7500 },
      { billing_period_id: c, amount_minor: 7500 },
    ]);
    expect(result.signed_confirmations_superseded).toBe(1);
    expect(result.confirmation_requests_revoked).toBe(0);
    expect((await listPeriods(world)).map((p) => p.status)).toEqual(['PENDING', 'PAID', 'PAID', 'PENDING']);

    // The snapshot the CLIENT signed still says A + B, and is not "the" distribution any more.
    const lines = await asService((cl) =>
      cl.query<{ billing_period_id: string; allocated_amount_minor: string }>(
        `select l.billing_period_id, l.allocated_amount_minor::text
           from public.payment_confirmation_request_lines l
           join public.payment_confirmation_requests r on r.id = l.request_id
          where r.payment_id = $1 order by l.position`,
        [paymentId],
      ),
    );
    expect(lines.rows).toEqual([
      { billing_period_id: a, allocated_amount_minor: '7500' },
      { billing_period_id: b, allocated_amount_minor: '7500' },
    ]);
    const state = await rpc<{ status: string; matches_allocations: boolean }>(world.ownerId, 'select public.payment_confirmation_state($1) as result', [paymentId]);
    expect(state).toMatchObject({ status: 'CONFIRMED', matches_allocations: false });
    const client = await asUser(world.clientId, (cl) =>
      cl.query<{ matches_allocations: boolean; request_revoked_at: string | null }>('select matches_allocations, request_revoked_at from public.client_payment_confirmations where payment_id = $1', [paymentId]),
    );
    expect(client.rows).toEqual([{ matches_allocations: false, request_revoked_at: null }]);
    // C is not a confirmed week; A no longer is either, B still is (from the same signature).
    const confirmed = await asUser(world.clientId, (cl) => cl.query<{ billing_period_id: string }>('select billing_period_id from public.confirmed_billing_periods order by 1'));
    expect(confirmed.rows.map((r) => r.billing_period_id).sort()).toEqual([a, b].sort());

    // A new confirmation needs the old one revoked and a new request; the old signature is never edited.
    await expect(request('u'.repeat(40))).rejects.toThrow(/request_already_open|confirmed/);
    const audit = await asService((cl) =>
      cl.query<{ data: { signed_confirmations_superseded: number } }>(`select data from public.audit_events where event_type = 'payment.reallocated' and entity_id = $1`, [paymentId]),
    );
    expect(audit.rows[0]!.data.signed_confirmations_superseded).toBe(1);
  });

  it('a payment dated in a closed month can still be moved between weeks; the closure snapshot does not move (final QA §13)', async () => {
    // Close June with the payment on week A; the two weeks are in June.
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-10');
    const periods = await listPeriods(world);
    const [a, b] = periods.map((p) => p.billing_period_id as string) as [string, string];
    ({ payment_id: paymentId } = await pay(world, 7500, [{ billing_period_id: a, amount_minor: 7500 }], '2026-06-05T10:00:00Z'));
    await asService((cl) => cl.query(`update public.workspaces set timezone = 'Europe/Madrid'`));
    await asUser(world.ownerId, (cl) => cl.query('select public.close_month($1, $2::date, null)', [world.workspaceId, '2026-06-01']));
    const snapshot = await asService((cl) =>
      cl.query<{ collected_minor: string; outstanding_minor: string }>('select collected_minor::text, outstanding_minor::text from public.monthly_closures where month = $1::date', ['2026-06-01']),
    );
    expect(snapshot.rows[0]).toEqual({ collected_minor: '7500', outstanding_minor: '22500' });

    // Dated money is frozen: no refund, no void of that payment.
    await expect(asUser(world.ownerId, (cl) => cl.query('select public.record_refund($1, 2500, $2::timestamptz, null, null)', [paymentId, '2026-06-20T10:00:00Z']))).rejects.toThrow(/month_closed/);
    await expect(asUser(world.ownerId, (cl) => cl.query('select public.void_payment($1, $2, null)', [paymentId, 'x']))).rejects.toThrow(/month_closed/);

    // Coverage is not frozen (BR-95b): moving the same money between the same two weeks is allowed…
    const result = await reallocate([{ billing_period_id: b, amount_minor: 7500 }]);
    expect(result.allocated_minor).toBe(7500);
    expect((await listPeriods(world)).map((p) => p.status)).toEqual(['PENDING', 'PAID', 'PENDING', 'PENDING']);
    // …the live figures show it, and the stored closure keeps what it was closed with.
    const live = await rpc<Record<string, number>>(world.ownerId, 'select public.month_summary($1, $2::date) as result', [world.workspaceId, '2026-06-01']);
    expect(live.collected_minor).toBe(7500);
    expect(live.outstanding_minor).toBe(22500);
    const after = await asService((cl) =>
      cl.query<{ collected_minor: string; outstanding_minor: string }>('select collected_minor::text, outstanding_minor::text from public.monthly_closures where month = $1::date', ['2026-06-01']),
    );
    expect(after.rows[0]).toEqual(snapshot.rows[0]);
  });
});
