'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { formAction, zDateOnly, zMoneyMinor, zOptionalMoneyMinor } from '@/shared/validation';

function refreshFinance(): void {
  revalidatePath('/finanzas');
  revalidatePath('/panel');
  revalidatePath('/informes');
}

export const createAccountAction = formAction(
  { name: 'create_account', successMessage: 'Cuenta creada.' },
  z.object({
    name: z.string().trim().min(1, 'Escribe un nombre.').max(60),
    type: z.enum(['PAYPAL', 'CASH', 'BANK', 'OTHER']),
    openingBalanceMinor: zOptionalMoneyMinor,
    openingDate: zDateOnly.optional(),
    notes: z.string().trim().max(500).optional(),
  }),
  async (input, session) => {
    const accountId = await query(session, (db) =>
      db.rpc<string>('public.create_account', [
        session.workspaceId,
        input.name,
        input.type,
        input.openingBalanceMinor ?? 0,
        input.openingDate ?? null,
        null,
        input.notes ?? null,
      ]),
    );

    refreshFinance();
    revalidatePath('/finanzas/cuentas');
    return { accountId };
  },
);

export const archiveAccountAction = formAction(
  { name: 'archive_account', successMessage: 'Cuenta archivada.' },
  z.object({ accountId: z.string().uuid() }),
  async (input, session) => {
    // Archiving preserves history: nothing is deleted (BR-70).
    await query(session, (db) =>
      db.query('update public.accounts set archived_at = now(), active = false where id = $1', [input.accountId]),
    );
    refreshFinance();
    revalidatePath('/finanzas/cuentas');
    return undefined;
  },
);

/**
 * Brings an archived account back (audit 2026-09-26): archiving was one-way,
 * so an account archived with money on it kept that money out of every
 * selector for good. Nothing about its history changes.
 */
export const restoreAccountAction = formAction(
  { name: 'restore_account', successMessage: 'Cuenta recuperada.' },
  z.object({ accountId: z.string().uuid() }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('update public.accounts set archived_at = null, active = true where id = $1 and workspace_id = $2 and archived_at is not null', [
        input.accountId,
        session.workspaceId,
      ]),
    );
    refreshFinance();
    revalidatePath('/finanzas/cuentas');
    return undefined;
  },
);

const fundingSchema = z
  .string()
  .optional()
  .transform((value, ctx) => {
    if (!value || value === 'auto') return null;
    try {
      const parsed = z
        .array(z.object({ source_id: z.string().uuid(), amount_minor: z.number().int().positive() }))
        .safeParse(JSON.parse(value));
      if (!parsed.success) throw new Error('invalid');
      return parsed.data;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'El reparto por fuentes no es válido.' });
      return z.NEVER;
    }
  });

export const recordExpenseAction = formAction(
  { name: 'record_expense', successMessage: 'Gasto registrado.' },
  z.object({
    accountId: z.string().uuid(),
    categoryId: z.string().uuid(),
    amountMinor: zMoneyMinor.refine((value) => value > 0, 'El importe debe ser mayor que cero.'),
    occurredOn: zDateOnly,
    description: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(2000).optional(),
    funding: fundingSchema,
    idempotencyKey: z.string().min(8).max(128),
  }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ transaction_id: string }>('public.record_expense', [
        session.workspaceId,
        input.accountId,
        input.categoryId,
        input.amountMinor,
        input.occurredOn,
        input.description ?? null,
        input.notes ?? null,
        input.funding ? JSON.stringify(input.funding) : null,
        input.idempotencyKey,
      ]),
    );

    refreshFinance();
    revalidatePath('/finanzas/gastos');
    return result;
  },
);

export const reconcileAccountAction = formAction(
  { name: 'reconcile_account', successMessage: 'Cuenta conciliada.' },
  z.object({
    accountId: z.string().uuid(),
    realBalanceMinor: zMoneyMinor,
    occurredOn: zDateOnly,
    reason: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().min(8).max(128),
  }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ difference_minor: number }>('public.reconcile_account', [
        input.accountId,
        input.realBalanceMinor,
        input.occurredOn,
        input.reason ?? null,
        input.idempotencyKey,
      ]),
    );

    refreshFinance();
    revalidatePath('/finanzas/cuentas');
    return result;
  },
);

export const upsertCategoryAction = formAction(
  { name: 'upsert_category', successMessage: 'Categoría guardada.' },
  z.object({
    categoryId: z.string().uuid().optional(),
    name: z.string().trim().min(1, 'Escribe un nombre.').max(60),
    icon: z.string().trim().max(40).optional(),
  }),
  async (input, session) => {
    await query(session, (db) => {
      if (input.categoryId) {
        return db.query('update public.expense_categories set name = $2, icon = $3 where id = $1', [
          input.categoryId,
          input.name,
          input.icon ?? null,
        ]);
      }
      return db.query(
        'insert into public.expense_categories (workspace_id, name, icon) values ($1, $2, $3)',
        [session.workspaceId, input.name, input.icon ?? null],
      );
    });

    revalidatePath('/ajustes/categorias');
    return undefined;
  },
);

export const archiveCategoryAction = formAction(
  { name: 'archive_category', successMessage: 'Categoría archivada.' },
  z.object({ categoryId: z.string().uuid() }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('update public.expense_categories set archived_at = now() where id = $1 and workspace_id = $2', [
        input.categoryId,
        session.workspaceId,
      ]),
    );
    revalidatePath('/ajustes/categorias');
    return undefined;
  },
);

/**
 * Voids a movement.
 *
 * The function undoes the whole chain — entries, funding lots and the
 * consumptions that spent them — and refuses on a movement that belongs to a
 * payment, which has to be voided as a payment instead. Nothing is deleted.
 */
export const voidTransactionAction = formAction(
  { name: 'void_transaction', successMessage: 'Movimiento anulado.' },
  z.object({
    transactionId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('select public.void_finance_transaction($1, $2)', [input.transactionId, input.reason ?? null]),
    );

    refreshFinance();
    revalidatePath('/finanzas/gastos');
    revalidatePath('/finanzas/ingresos');
    revalidatePath('/finanzas/cuentas');
    return undefined;
  },
);
