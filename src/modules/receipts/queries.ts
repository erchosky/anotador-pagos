import 'server-only';
import { withServiceRole } from '@/shared/database';
import { query, type Session } from '@/shared/auth';

/** One installment this payment paid for. Dates only: an id has no business in a public page. */
export interface ReceiptInstallment {
  starts_on: string;
  ends_on: string;
  amount_minor: number;
  /** What signed days not charged took off this installment (0059); the days, never the reason. */
  cancelled_minor?: number;
  cancelled_days?: Array<{ from: string; to: string; amount_minor: number }>;
}

/**
 * What a receipt says, and nothing else.
 *
 * The shape is the database's whitelist (`app.receipt_payload`) read back: no
 * identifier, no signature, no attachment, no figure belonging to another
 * payment. Both doors — the public token and the CLIENT's own session — return
 * this same object, so there is one thing to get right.
 */
export interface Receipt {
  base_minor: number;
  extra_minor: number;
  total_minor: number;
  refunded_minor: number;
  currency: string;
  method: string;
  paid_at: string;
  /** The day in the workspace's timezone, so a reader abroad sees the same date. */
  paid_on: string;
  date_precision: string;
  kind: string;
  voided: boolean;
  confirmed: boolean;
  confirmed_on: string | null;
  installments: ReceiptInstallment[];
}

export type ReceiptLookup =
  | { found: true; receipt: Receipt }
  | { found: false; reason: 'unknown' | 'revoked' | 'expired' };

/**
 * The receipt behind a shared link.
 *
 * Runs with the service role because there is no session to run as: the token
 * is the authorisation, and checking it is the database's job. `receipt_by_token`
 * is granted to `service_role` alone, so this function is the only way in and
 * nothing in the schema became reachable by `anon`.
 */
export async function getReceiptByToken(token: string): Promise<ReceiptLookup> {
  const row = await withServiceRole((db) =>
    db.rpc<Receipt & { found: boolean; reason?: string }>('public.receipt_by_token', [token]),
  );

  if (!row?.found) {
    const reason = row?.reason;
    return { found: false, reason: reason === 'revoked' || reason === 'expired' ? reason : 'unknown' };
  }
  return { found: true, receipt: row };
}

/** The same receipt, for someone who is signed in and allowed to see that payment. */
export async function getPaymentReceipt(session: Session, paymentId: string): Promise<ReceiptLookup> {
  const row = await query(session, (db) =>
    db.rpc<Receipt & { found: boolean }>('public.payment_receipt', [paymentId]),
  );
  return row?.found ? { found: true, receipt: row } : { found: false, reason: 'unknown' };
}

export interface ReceiptLinkState {
  /** Null when nothing has been shared, or when what was shared is revoked or stale. */
  expiresAt: string | null;
  lastViewedAt: string | null;
  viewCount: number;
}

/** What the OWNER needs to know about the live link, never the token itself. */
export async function getReceiptLink(session: Session, paymentId: string): Promise<ReceiptLinkState> {
  const row = await query(session, (db) =>
    db.one<{ expires_at: string; last_viewed_at: string | null; view_count: number }>(
      `select expires_at::text, last_viewed_at::text, view_count
         from public.payment_receipt_links
        where payment_id = $1 and revoked_at is null and expires_at > now()`,
      [paymentId],
    ),
  );

  return {
    expiresAt: row?.expires_at ?? null,
    lastViewedAt: row?.last_viewed_at ?? null,
    viewCount: row?.view_count ?? 0,
  };
}
