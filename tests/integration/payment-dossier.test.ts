import { beforeAll, describe, expect, it } from 'vitest';
import { asServiceAs, asUser } from '../helpers/db';
import { registerAttachment, signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import type { Session } from '../../src/shared/auth/types';

/**
 * The payment dossier (Feature A) for both roles, from a real payment with a
 * real signature and a receipt. The application's pool is pointed at the test
 * database before the modules load; RLS does the narrowing for each role.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
process.env.STORAGE_PROVIDER = 'filesystem';

const { getPaymentDossier } = await import('../../src/modules/exports/dossier');
const { renderPaymentDossier } = await import('../../src/modules/exports/dossier-pdf');

function sessionOf(world: World, role: 'OWNER' | 'CLIENT'): Session {
  return {
    userId: role === 'OWNER' ? world.ownerId : world.clientId,
    username: role.toLowerCase(),
    displayName: role,
    role,
    workspaceId: world.workspaceId,
    timezone: 'Europe/Madrid',
    unreadCount: 0,
    mode: 'NORMAL',
  };
}

describe('payment dossier', () => {
  let world: World;
  let paymentId: string;
  let signatureSha: string;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const weekA = (await listPeriods(world))[0]!.billing_period_id as string;
    paymentId = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, $5, null, $6::jsonb, null) as r',
        [world.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, 'REF-42', JSON.stringify([{ billing_period_id: weekA, amount_minor: 7500 }])],
      );
      return rows[0]!.r.payment_id;
    });
    const receipt = await registerAttachment(world, 'IMAGE', { filename: 'recibo.png' });
    await asUser(world.ownerId, (c) => c.query('select public.link_attachment($1, $2, $3, true)', [receipt.attachment_id, 'PAYMENT', paymentId]));
    await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, 'z'.repeat(40)]));
    const signature = await signatureTicket(world, world.clientId);
    signatureSha = signature.sha256.toString('hex');
    await asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2)', ['z'.repeat(40), signature.ticketId]));
    await asUser(world.ownerId, (c) => c.query('select public.record_refund($1, 1000::bigint, $2::timestamptz, $3, null)', [paymentId, '2026-06-12T10:00:00Z', 'devolución parcial']));
  });

  it('gathers the payment, weeks, receipt, signed confirmation with its hash and bytes, refunds and timeline for the OWNER', async () => {
    const dossier = await getPaymentDossier(sessionOf(world, 'OWNER'), paymentId);
    expect(dossier.payment).toMatchObject({ amount_minor: 7500, method: 'PayPal', reference: 'REF-42', refunded_minor: 1000, status: 'RECORDED' });
    expect(dossier.weeks).toHaveLength(1);
    expect(dossier.receipts.map((r) => r.filename)).toEqual(['recibo.png']);
    expect(dossier.receipts[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(dossier.confirmations).toHaveLength(1);
    expect(dossier.confirmations[0]!.signature_sha256).toBe(signatureSha);
    expect(dossier.confirmations[0]!.signature).toBeInstanceOf(Buffer);
    expect(dossier.confirmations[0]!.lines).toHaveLength(1);
    expect(dossier.refunds).toHaveLength(1);
    expect(dossier.timeline.map((t) => t.event)).toEqual(expect.arrayContaining(['payment.created', 'payment_confirmation.confirmed', 'payment.refunded']));

    const pdf = await renderPaymentDossier(dossier, 'Europe/Madrid');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.byteLength).toBeGreaterThan(5_000);
  });

  it('gives the CLIENT their own view: the shared receipt, the signature, no account and no audit internals', async () => {
    const dossier = await getPaymentDossier(sessionOf(world, 'CLIENT'), paymentId);
    expect(dossier.generated_for).toBe('CLIENT');
    expect(dossier.payment.account).toBeNull();
    expect(dossier.payment.reference).toBeNull();
    expect(dossier.receipts.map((r) => r.filename)).toEqual(['recibo.png']);
    expect(dossier.confirmations[0]!.signature_sha256).toBe(signatureSha);
    expect(dossier.timeline.every((t) => ['payment_confirmation.confirmed', 'payment.refunded'].includes(t.event))).toBe(true);
    const pdf = await renderPaymentDossier(dossier, 'Europe/Madrid');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it("refuses a payment that is not the CLIENT's", async () => {
    // A second agreement is a data change, not something a session can insert.
    const other = await asServiceAs(world.ownerId, async (c) => {
      const { rows: agreement } = await c.query<{ id: string }>(
        `insert into public.agreements (workspace_id, name, status, starts_on) values ($1, 'Otro', 'ACTIVE', '2026-06-01') returning id`,
        [world.workspaceId],
      );
      const { rows } = await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 500::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
        [agreement[0]!.id, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, '[]'],
      );
      return rows[0]!.r.payment_id;
    });
    await expect(getPaymentDossier(sessionOf(world, 'CLIENT'), other)).rejects.toThrow(/No hemos encontrado/);
  });
});
