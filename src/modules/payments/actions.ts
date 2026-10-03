'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { noonInWorkspace } from '@/shared/dates';
import { query, requireOwner } from '@/shared/auth';
import { formAction, zDateOnly, zMoneyMinor, zOptionalMoneyMinor } from '@/shared/validation';

const allocationSchema = z.array(
  z.object({ billing_period_id: z.string().uuid(), amount_minor: z.number().int().positive() }),
);

const paymentSchema = z.object({
  agreementId: z.string().uuid(),
  amountMinor: zMoneyMinor.refine((value) => value > 0, 'El importe debe ser mayor que cero.'),
  paidOn: zDateOnly,
  paymentMethodId: z.string().uuid(),
  destinationAccountId: z.string().uuid(),
  reference: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(2000).optional(),
  idempotencyKey: z.string().min(8).max(128),
  /** The CLIENT's «ya te he pagado» this payment answers (0060): closed in the same transaction. */
  noticeId: z.string().uuid().optional(),
  allocations: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (!value || value === 'auto') return null;
      try {
        const parsed = allocationSchema.safeParse(JSON.parse(value));
        if (!parsed.success) throw new Error('invalid');
        return parsed.data;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'El reparto por cuotas no es válido.' });
        return z.NEVER;
      }
    }),
});

export const recordPaymentAction = formAction(
  { name: 'record_payment' },
  paymentSchema,
  async (input, session) => {
    const result = await query(session, async (db) => {
      const recorded = await db.rpc<{ payment_id: string; allocated_minor: number; unallocated_minor: number }>(
        'public.record_payment',
        [
          input.agreementId,
          input.amountMinor,
          noonInWorkspace(input.paidOn, session.timezone),
          input.paymentMethodId,
          input.destinationAccountId,
          input.reference ?? null,
          input.notes ?? null,
          input.allocations ? JSON.stringify(input.allocations) : null,
          input.idempotencyKey,
        ],
      );
      if (input.noticeId) {
        await db.rpc('public.resolve_payment_notice', [input.noticeId, recorded.payment_id]);
      }
      return recorded;
    });

    revalidatePayment(result.payment_id);
    if (input.noticeId) revalidatePath('/cliente/pagos/avisar');
    return result;
  },
);

/** Live preview of where the money would go, before anything is written (§42). */
export async function previewAllocation(
  agreementId: string,
  amountMinor: number,
): Promise<{
  allocations: Array<{ billing_period_id: string; starts_on: string; ends_on: string; amount_minor: number }>;
  unallocated_minor: number;
} | null> {
  try {
    const session = await requireOwner();
    if (amountMinor <= 0) return null;
    return await query(session, (db) =>
      db.rpc('public.plan_payment_allocation', [agreementId, amountMinor]),
    );
  } catch {
    return null;
  }
}

export const recordRefundAction = formAction(
  { name: 'record_refund', successMessage: 'Reembolso registrado.' },
  z
    .object({
      paymentId: z.string().uuid(),
      // The base part and the extra part are named separately (0054): a refund
      // never guesses which one it returns. Either may be zero, not both.
      amountMinor: zMoneyMinor.refine((value) => value >= 0, 'El importe no puede ser negativo.'),
      extraMinor: zOptionalMoneyMinor.refine((value) => value === undefined || value >= 0, 'El extra no puede ser negativo.'),
      refundedOn: zDateOnly,
      reason: z.string().trim().max(500).optional(),
      idempotencyKey: z.string().min(8).max(128),
    })
    .refine((data) => data.amountMinor + (data.extraMinor ?? 0) > 0, { message: 'El importe debe ser mayor que cero.', path: ['amountMinor'] }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc('public.record_refund', [
        input.paymentId,
        input.amountMinor,
        noonInWorkspace(input.refundedOn, session.timezone),
        input.reason ?? null,
        input.idempotencyKey,
        input.extraMinor ?? 0,
      ]),
    );

    revalidatePayment(input.paymentId);
    return result;
  },
);

export const voidPaymentAction = formAction(
  { name: 'void_payment', successMessage: 'Pago anulado.' },
  z.object({
    paymentId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().min(8).max(128),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.void_payment', [input.paymentId, input.reason ?? null, input.idempotencyKey]),
    );

    revalidatePayment(input.paymentId);
    return undefined;
  },
);

const reallocationSchema = z.array(
  z.object({ billing_period_id: z.string().uuid(), amount_minor: z.number().int().positive() }),
);

/**
 * Moves a payment's allocations to a new set of weeks (§12). One RPC, one
 * transaction, audited with before and after; a pending confirmation request
 * that described the old distribution is revoked by the database (0038).
 */
export const reallocatePaymentAction = formAction(
  { name: 'reallocate_payment', successMessage: 'Reparto actualizado.' },
  z.object({
    paymentId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
    allocations: z.string().transform((value, ctx) => {
      try {
        const parsed = reallocationSchema.safeParse(JSON.parse(value));
        if (!parsed.success) throw new Error('invalid');
        return parsed.data;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'El reparto por cuotas no es válido.' });
        return z.NEVER;
      }
    }),
  }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ allocated_minor: number; unallocated_minor: number; confirmation_requests_revoked: number; signed_confirmations_superseded: number }>(
        'public.reallocate_payment',
        [input.paymentId, JSON.stringify(input.allocations), input.reason ?? null],
      ),
    );

    revalidatePayment(input.paymentId);
    return result;
  },
);

/** Everything a change to a payment can move, for both roles (§26). */
function revalidatePayment(paymentId: string): void {
  revalidatePath(`/pagos/${paymentId}`);
  revalidatePath('/pagos');
  revalidatePath('/panel');
  revalidatePath('/semanas');
  revalidatePath('/calendario');
  revalidatePath('/finanzas');
  revalidatePath('/cliente');
  revalidatePath('/cliente/pagos');
  revalidatePath(`/cliente/pagos/${paymentId}`);
  revalidatePath('/cliente/calendario');
  revalidatePath('/cliente/semanas');
}
