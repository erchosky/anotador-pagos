'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { z } from 'zod';
import { query, requireOwner } from '@/shared/auth';
import { AppError } from '@/shared/errors';
import { formAction, zDateOnly, zMoneyMinor } from '@/shared/validation';
import { pushRecentNotifications } from '@/modules/push/send';

function refresh(): void {
  revalidatePath('/ajustes/acuerdo');
  revalidatePath('/semanas');
  revalidatePath('/panel');
}

/** Changes the price from a date forward; past weeks keep theirs (BR-12). */
export const setRateAction = formAction(
  { name: 'set_agreement_rate', successMessage: 'Tarifa actualizada.' },
  z.object({
    agreementId: z.string().uuid(),
    amountMinor: zMoneyMinor.refine((value) => value > 0, 'El importe debe ser mayor que cero.'),
    effectiveFrom: zDateOnly,
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.set_agreement_rate', [input.agreementId, input.amountMinor, input.effectiveFrom]),
    );
    refresh();
    return undefined;
  },
);

export const pauseAgreementAction = formAction(
  { name: 'pause_agreement', successMessage: 'Pausa registrada.' },
  z
    .object({
      agreementId: z.string().uuid(),
      startsOn: zDateOnly,
      endsOn: zDateOnly,
      reason: z.string().trim().max(280).optional(),
    })
    .refine((data) => data.startsOn <= data.endsOn, {
      message: 'La fecha de fin no puede ser anterior al inicio.',
      path: ['endsOn'],
    }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.pause_agreement', [
        input.agreementId,
        input.startsOn,
        input.endsOn,
        input.reason ?? null,
      ]),
    );
    refresh();
    return undefined;
  },
);

export const removePauseAction = formAction(
  { name: 'resume_agreement', successMessage: 'Pausa eliminada.' },
  z.object({ pauseId: z.string().uuid() }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.resume_agreement', [input.pauseId]));
    refresh();
    return undefined;
  },
);

/** Generates any weeks that are missing, without waiting for the scheduler. */
export const ensurePeriodsAction = formAction(
  { name: 'ensure_periods', successMessage: 'Cuotas actualizadas.' },
  z.object({}),
  async (_input, session) => {
    const created = await query(session, (db) =>
      db.rpc<number>('public.ensure_billing_periods', [session.workspaceId, null]),
    );
    refresh();
    return { created };
  },
);

export interface Settlement {
  ends_on: string;
  owed_minor: number;
  credit_minor: number;
  to_void: Array<{ id: string; starts_on: string; ends_on: string; amount_due_minor: number }>;
  /** Unsigned «días cancelados» tickets on those installments: ending withdraws them (0062). */
  withdraw?: Array<{ id: string; starts_on: string; ends_on: string }>;
  blocked: Array<{ id: string; starts_on: string; ends_on: string; allocated_minor: number }>;
  can_end: boolean;
}

/** What ending on that day would mean: owed, credit to return, installments that go away. Read-only. */
export async function previewSettlement(agreementId: string, endsOn: string): Promise<{ ok: true; settlement: Settlement } | { ok: false; message: string }> {
  try {
    const session = await requireOwner();
    const settlement = await query(session, (db) => db.rpc<Settlement>('public.agreement_settlement', [agreementId, endsOn]));
    return { ok: true, settlement };
  } catch (error) {
    return { ok: false, message: AppError.from(error).message };
  }
}

export const endAgreementAction = formAction(
  { name: 'end_agreement', successMessage: 'Acuerdo finalizado.' },
  z.object({ agreementId: z.string().uuid(), endsOn: zDateOnly, reason: z.string().trim().max(500).optional() }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.end_agreement', [input.agreementId, input.endsOn, input.reason || null]));
    refresh();
    revalidatePath('/cliente');
    // The CLIENT's AGREEMENT_ENDED was written but never pushed (audit 2026-09-26).
    after(() => pushRecentNotifications({ entityType: 'agreement', entityId: input.agreementId }));
    return undefined;
  },
);

export const reopenAgreementAction = formAction(
  { name: 'reopen_agreement', successMessage: 'Acuerdo reabierto.' },
  z.object({ agreementId: z.string().uuid() }),
  async (input, session) => {
    await query(session, (db) => db.rpc('public.reopen_agreement', [input.agreementId]));
    refresh();
    revalidatePath('/cliente');
    after(() => pushRecentNotifications({ entityType: 'agreement', entityId: input.agreementId }));
    return undefined;
  },
);

