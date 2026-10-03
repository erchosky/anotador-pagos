import { beforeEach, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { issueTicket, signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';

/**
 * 0060: the CLIENT's «ya te he pagado», the reminder the day before an
 * installment falls due, and ending (and reopening) the agreement.
 */

async function notifications(type: string) {
  return asService(async (c) => {
    const { rows } = await c.query<{ user_id: string; entity_id: string; payload: Record<string, unknown> }>(
      'select user_id, entity_id, payload from public.notifications where type = $1::public.notification_type',
      [type],
    );
    return rows;
  });
}

async function today(): Promise<string> {
  // The workspace's today, as the functions see it.
  return asService(async (c) => (await c.query<{ d: string }>(`select (now() at time zone 'Europe/Madrid')::date::text as d`)).rows[0]!.d);
}

describe('«ya te he pagado»', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
  });

  async function submit(amount = 7500, paidOn?: string, proof?: string) {
    const day = paidOn ?? (await today());
    return asUser(world.clientId, async (c) => {
      const { rows } = await c.query<{ r: { notice_id: string } }>(
        'select public.submit_payment_notice($1, $2::date, $3, $4, $5) as r',
        [amount, day, world.methods.paypal, 'Por PayPal', proof ?? null],
      );
      return rows[0]!.r.notice_id;
    });
  }

  it('the CLIENT tells, the OWNER is told, and no money moves', async () => {
    const before = await listPeriods(world);
    const proof = await issueTicket({ workspaceId: world.workspaceId, userId: world.clientId, purpose: 'PAYMENT_PROOF', mimeType: 'image/png' });
    const id = await submit(7500, undefined, proof.ticketId);

    expect(await listPeriods(world)).toEqual(before);
    const told = await notifications('PAYMENT_NOTICE_SUBMITTED');
    expect(told.map((n) => n.user_id)).toEqual([world.ownerId]);

    const row = await asUser(world.ownerId, async (c) =>
      (await c.query<{ proof_storage_path: string | null }>('select proof_storage_path from public.payment_notices where id = $1', [id])).rows[0]!,
    );
    expect(row.proof_storage_path).toBe(proof.path);

    // The same money twice is a double tap, not two payments.
    await expect(submit(7500)).rejects.toThrow(/Ya has avisado/);
  });

  it('the OWNER turns it into a payment or dismisses it with a reason the CLIENT sees', async () => {
    const first = await submit(7500);
    const payment = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, now(), $2, $3, null, null, null, null) as r',
        [world.agreementId, world.methods.paypal, world.accounts.paypal],
      );
      return rows[0]!.r.payment_id;
    });
    await asUser(world.ownerId, (c) => c.query('select public.resolve_payment_notice($1, $2)', [first, payment]));
    // Once answered it stays answered; the same answer again is a no-op (0062).
    await expect(asUser(world.ownerId, (c) => c.query('select public.resolve_payment_notice($1, $2)', [first, payment]))).resolves.toBeTruthy();

    const second = await submit(5000);
    await expect(asUser(world.ownerId, (c) => c.query("select public.dismiss_payment_notice($1, ' ')", [second]))).rejects.toThrow(/motivo/);
    await asUser(world.ownerId, (c) => c.query("select public.dismiss_payment_notice($1, 'No me ha llegado')", [second]));
    expect((await notifications('PAYMENT_NOTICE_DISMISSED')).map((n) => n.user_id)).toEqual([world.clientId]);
  });

  it('only the CLIENT submits, only the OWNER closes, and the methods list is names only', async () => {
    await expect(
      asUser(world.ownerId, (c) => c.query("select public.submit_payment_notice(7500, current_date, null, null, null)")),
    ).rejects.toThrow(/acuerdo/);
    const id = await submit(7500);
    await expect(asUser(world.clientId, (c) => c.query("select public.dismiss_payment_notice($1, 'x')", [id]))).rejects.toThrow();

    const methods = await asUser(world.clientId, async (c) => (await c.query('select * from public.client_payment_methods()')).rows);
    expect(methods.length).toBeGreaterThan(0);
    expect(Object.keys(methods[0]!).sort()).toEqual(['id', 'name']);
  });

  it('two taps at the same moment leave one notice, and the other is told why (0062)', async () => {
    const results = await Promise.allSettled([submit(6000), submit(6000)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/Ya has avisado/);
  });

  it('a retried «Registrar pago» closes the notice once and does not fail the second time (0062)', async () => {
    const notice = await submit(7500);
    const payment = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500, now(), $2, $3, null, null, null, null) as r',
        [world.agreementId, world.methods.paypal, world.accounts.paypal],
      )).rows[0]!.r.payment_id,
    );
    await asUser(world.ownerId, (c) => c.query('select public.resolve_payment_notice($1, $2)', [notice, payment]));
    await expect(asUser(world.ownerId, (c) => c.query('select public.resolve_payment_notice($1, $2)', [notice, payment]))).resolves.toBeTruthy();
    // A different payment is still refused: the notice has its answer.
    const other = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 100, now(), $2, $3, null, null, null, null) as r',
        [world.agreementId, world.methods.paypal, world.accounts.paypal],
      )).rows[0]!.r.payment_id,
    );
    await expect(asUser(world.ownerId, (c) => c.query('select public.resolve_payment_notice($1, $2)', [notice, other]))).rejects.toThrow(/cerrado/);
  });
});

describe('reminder before an installment falls due', () => {
  it('reaches the CLIENT on the last day of an installment that still owes, once, and not for a paid one', async () => {
    const world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-24');
    const [first, second] = await listPeriods(world);
    await asUser(world.ownerId, (c) =>
      c.query('select public.record_payment($1, 7500, $2::timestamptz, $3, $4, null, null, $5::jsonb, null)', [
        world.agreementId, '2026-06-03T10:00:00Z', world.methods.paypal, world.accounts.paypal,
        JSON.stringify([{ billing_period_id: first!.billing_period_id, amount_minor: 7500 }]),
      ]),
    );

    await asService((c) => c.query("select public.run_notification_jobs('2026-06-07'::date)"));
    expect(await notifications('INSTALLMENT_DUE_SOON')).toEqual([]);

    await asService((c) => c.query("select public.run_notification_jobs('2026-06-14'::date)"));
    await asService((c) => c.query("select public.run_notification_jobs('2026-06-14'::date)"));
    const soon = await notifications('INSTALLMENT_DUE_SOON');
    expect(soon.map((n) => [n.entity_id, n.user_id])).toEqual([[second!.billing_period_id, world.clientId]]);
    expect(soon[0]!.payload['due_on']).toBe('2026-06-15');
  });
});

describe('ending the agreement', () => {
  let world: World;

  beforeEach(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-07-10');
  });

  it('shows the settlement, voids what comes after, stops generating, tells the CLIENT, and can be undone', async () => {
    const settlement = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { owed_minor: number; to_void: unknown[]; can_end: boolean } }>(
        "select public.agreement_settlement($1, '2026-06-30'::date) as r", [world.agreementId])).rows[0]!.r,
    );
    expect(settlement.owed_minor).toBe(30000);
    expect(settlement.to_void).toHaveLength(4);
    expect(settlement.can_end).toBe(true);

    await expect(
      asUser(world.ownerId, (c) => c.query("select public.end_agreement($1, '2026-06-29'::date, null)", [world.agreementId])),
    ).rejects.toThrow(/último día de una cuota/);

    await asUser(world.ownerId, (c) => c.query("select public.end_agreement($1, '2026-06-30'::date, 'Fin del proyecto')", [world.agreementId]));
    const july = (await listPeriods(world)).filter((p) => p.starts_on >= '2026-07-01');
    expect(july.map((p) => p.status)).toEqual(['VOID', 'VOID', 'VOID', 'VOID']);
    expect(await ensurePeriods(world, '2026-08-10')).toBe(0);
    expect((await notifications('AGREEMENT_ENDED')).map((n) => n.user_id)).toEqual([world.clientId]);

    await asUser(world.ownerId, (c) => c.query('select public.reopen_agreement($1)', [world.agreementId]));
    const back = (await listPeriods(world)).filter((p) => p.starts_on >= '2026-07-01' && p.status !== 'VOID');
    expect(back.length).toBeGreaterThanOrEqual(4);
  });

  it('withdraws the unsigned «días cancelados» tickets on the installments it voids (0062)', async () => {
    const ticket = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { cancellation_id: string } }>(
        "select public.request_day_cancellation($1, '2026-07-02'::date, '2026-07-03'::date, 'Viaje', null, 14) as r",
        [world.agreementId],
      )).rows[0]!.r.cancellation_id,
    );
    // One inside the agreement stays: it is still signable.
    const kept = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { cancellation_id: string } }>(
        "select public.request_day_cancellation($1, '2026-06-02'::date, '2026-06-03'::date, 'Médico', null, 14) as r",
        [world.agreementId],
      )).rows[0]!.r.cancellation_id,
    );

    const settlement = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { withdraw: Array<{ id: string }> } }>("select public.agreement_settlement($1, '2026-06-30'::date) as r", [world.agreementId])).rows[0]!.r,
    );
    expect(settlement.withdraw.map((t) => t.id)).toEqual([ticket]);

    const ended = await asUser(world.ownerId, async (c) =>
      (await c.query<{ r: { withdrawn_cancellations: number } }>("select public.end_agreement($1, '2026-06-30'::date, null) as r", [world.agreementId])).rows[0]!.r,
    );
    expect(ended.withdrawn_cancellations).toBe(1);

    const rows = await asService(async (c) =>
      (await c.query<{ id: string; withdrawn_at: string | null; withdraw_reason: string | null }>(
        'select id, withdrawn_at, withdraw_reason from public.day_cancellations where id = any($1)', [[ticket, kept]])).rows,
    );
    expect(rows.find((r) => r.id === ticket)).toMatchObject({ withdraw_reason: 'Acuerdo finalizado' });
    expect(rows.find((r) => r.id === ticket)!.withdrawn_at).not.toBeNull();
    expect(rows.find((r) => r.id === kept)!.withdrawn_at).toBeNull();

    // The one that stays can still be signed.
    const signature = await signatureTicket(world, world.clientId);
    await expect(asUser(world.clientId, (c) => c.query('select public.confirm_day_cancellation($1, $2)', [kept, signature.ticketId]))).resolves.toBeTruthy();
  });

  it('refuses while an installment after the last day holds money', async () => {
    const july = (await listPeriods(world)).find((p) => p.starts_on === '2026-07-01')!;
    await asUser(world.ownerId, (c) =>
      c.query('select public.record_payment($1, 7500, now(), $2, $3, null, null, $4::jsonb, null)', [
        world.agreementId, world.methods.paypal, world.accounts.paypal,
        JSON.stringify([{ billing_period_id: july.billing_period_id, amount_minor: 7500 }]),
      ]),
    );
    await expect(
      asUser(world.ownerId, (c) => c.query("select public.end_agreement($1, '2026-06-30'::date, null)", [world.agreementId])),
    ).rejects.toThrow(/dinero asignado/);
  });
});
