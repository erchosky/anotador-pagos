'use server';

import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { query } from '@/shared/auth';
import { formAction } from '@/shared/validation';
import { RECEIPT_LINK_DAYS } from './constants';


/** 256 bits: guessing is not a strategy. Kept only as a sha256 in the database. */
function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export const createReceiptLinkAction = formAction(
  { name: 'create_payment_receipt_link' },
  z.object({ paymentId: z.string().uuid() }),
  async (input, session) => {
    const token = newToken();

    const result = await query(session, (db) =>
      db.rpc<{ created: boolean; expires_at: string }>('public.create_payment_receipt_link', [
        input.paymentId,
        token,
        RECEIPT_LINK_DAYS,
      ]),
    );

    revalidatePath(`/pagos/${input.paymentId}`);

    // The plain token leaves the server exactly once, to be copied or shared.
    // It is never stored anywhere we could read it back from.
    return { ...result, token };
  },
);

export const revokeReceiptLinkAction = formAction(
  { name: 'revoke_payment_receipt_link', successMessage: 'Enlace revocado. Ya no abre.' },
  z.object({ paymentId: z.string().uuid() }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ revoked: number }>('public.revoke_payment_receipt_link', [input.paymentId]),
    );
    revalidatePath(`/pagos/${input.paymentId}`);
    return result;
  },
);
