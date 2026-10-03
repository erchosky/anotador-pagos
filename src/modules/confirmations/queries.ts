import 'server-only';

import { query, type Session } from '@/shared/auth';
import { storage } from '@/shared/storage';
import type { DateOnly } from '@/shared/dates';

export type ConfirmationStatus = 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'REVOKED';

export interface ConfirmationLine {
  billing_period_id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  period_amount_due_minor: number;
  allocated_amount_minor: number;
}

export interface ConfirmationRequestView {
  found: boolean;
  request_id?: string;
  status?: ConfirmationStatus;
  statement_version?: string;
  statement_text?: string;
  payment_amount_minor?: number;
  payment_method_display?: string | null;
  payment_paid_at?: string;
  expires_at?: string;
  lines?: ConfirmationLine[];
  confirmed_at?: string | null;
  /** The voluntary extra signed with the confirmation; 0 until then (0054). */
  extra_minor?: number;
  /** base + extra once signed; the base before. */
  total_minor?: number;
  /** The ceiling for an extra, from the workspace settings. */
  max_extra_minor?: number;
  payment_id?: string;
  /** True only for the CLIENT the request names (§6). */
  can_confirm?: boolean;
  /** The OWNER read their own client's request. Nothing renders it: the client
   *  layout sends the OWNER to `/panel` before this page runs. */
  is_owner_view?: boolean;
  /** The payment was edited or voided after the snapshot was taken (§25). */
  payment_changed_since?: boolean;
}

export interface ConfirmationRequestForPayment extends ConfirmationRequestView {
  payment_id?: string;
}

/**
 * Reads the request attached to a payment, for the CLIENT's own Pagos screen.
 * Same shape, same permissions; it is found by the payment rather than by a
 * link the CLIENT may never have kept.
 */
export async function getConfirmationRequestForPayment(
  session: Session,
  paymentId: string,
): Promise<ConfirmationRequestForPayment> {
  return query(session, (db) =>
    db.rpc<ConfirmationRequestForPayment>('public.confirmation_request_for_payment', [paymentId]),
  );
}

/** Reads a request by its token, under the caller's own permissions. */
export async function getConfirmationRequest(session: Session, token: string): Promise<ConfirmationRequestView> {
  return query(session, (db) =>
    db.rpc<ConfirmationRequestView>('public.confirmation_request_by_token', [token]),
  );
}

export interface PaymentConfirmationState {
  exists: boolean;
  request_id?: string;
  status?: ConfirmationStatus;
  expires_at?: string;
  confirmed_at?: string | null;
  confirmation_id?: string | null;
  client_name?: string | null;
  revoke_reason?: string | null;
  /** False when the payment's live allocations no longer match what was (or is being) signed for (0038). */
  matches_allocations?: boolean;
  /** When the CLIENT first opened the request (0048). */
  client_viewed_at?: string | null;
  created_at?: string;
  /** What was signed (0054): the base the request named, the extra added, their sum. */
  base_amount_minor?: number | null;
  extra_minor?: number | null;
  total_minor?: number | null;
}

/** The confirmation block on a payment, for the OWNER (§33). */
export async function getPaymentConfirmationState(
  session: Session,
  paymentId: string,
): Promise<PaymentConfirmationState> {
  return query(session, (db) =>
    db.rpc<PaymentConfirmationState>('public.payment_confirmation_state', [paymentId]),
  );
}

export interface ConfirmationDetail {
  confirmation_id: string;
  request_id: string;
  payment_id: string;
  client_name: string;
  confirmed_at: string;
  statement_version: string;
  statement_text: string;
  payment_amount_minor: number;
  /** What was signed (0054): the base, the voluntary extra, their sum. */
  base_amount_minor: number;
  extra_minor: number;
  total_minor: number;
  payment_method_display: string | null;
  payment_paid_at: string;
  lines: ConfirmationLine[];
  signature_url: string | null;
}

/** Everything the OWNER may want to look at afterwards (§23). */
export async function getConfirmationDetail(
  session: Session,
  confirmationId: string,
): Promise<ConfirmationDetail | null> {
  const row = await query(session, (db) =>
    db.one<Omit<ConfirmationDetail, 'lines' | 'signature_url'> & {
      signature_storage_path: string;
      lines: ConfirmationLine[];
    }>(
      `select c.id as confirmation_id, c.request_id, c.payment_id,
              p.display_name as client_name,
              c.confirmed_at::text as confirmed_at,
              c.statement_version, c.statement_text,
              c.signature_storage_path,
              r.payment_amount_minor::int as payment_amount_minor,
              c.base_amount_minor::int as base_amount_minor,
              c.extra_minor::int as extra_minor,
              c.total_minor::int as total_minor,
              r.payment_method_display,
              r.payment_paid_at::text as payment_paid_at,
              coalesce((
                select jsonb_agg(jsonb_build_object(
                  'billing_period_id', l.billing_period_id,
                  'starts_on', l.period_starts_on,
                  'ends_on', l.period_ends_on,
                  'period_amount_due_minor', l.period_amount_due_minor,
                  'allocated_amount_minor', l.allocated_amount_minor
                ) order by l.position)
                from public.payment_confirmation_request_lines l
                where l.request_id = c.request_id
              ), '[]'::jsonb) as lines
       from public.payment_confirmations c
       join public.payment_confirmation_requests r on r.id = c.request_id
       join public.profiles p on p.id = c.client_user_id
       where c.id = $1`,
      [confirmationId],
    ),
  );

  if (!row) return null;

  const provider = await storage();
  const { signature_storage_path: path, ...rest } = row;

  return {
    ...rest,
    // Short-lived, issued only now that permission has been established.
    signature_url: await provider.signedUrl(path, 300).catch(() => null),
  };
}

/** Weeks whose money the CLIENT has acknowledged (§34, §35). */
export async function listConfirmedPeriodIds(session: Session): Promise<Set<string>> {
  const rows = await query(session, (db) =>
    db.query<{ billing_period_id: string }>('select billing_period_id from public.confirmed_billing_periods'),
  );
  return new Set(rows.map((row) => row.billing_period_id));
}
