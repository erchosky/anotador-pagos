import 'server-only';

import { query, type Session } from '@/shared/auth';
import { storage } from '@/shared/storage';
import type { DateOnly } from '@/shared/dates';
import { getPayment } from '@/modules/payments/queries';
import { getClientPayment } from '@/modules/client/queries';

/**
 * The payment dossier (Feature A): one payment and every piece of evidence the
 * database holds about it, for either role, under that role's own RLS. The
 * signature images are read from storage and embedded; nothing else leaves
 * the database that the screen does not already show.
 *
 * It is a record of what this application registered — not a qualified
 * electronic signature, not a legal certification — and the document says so.
 */

export interface DossierWeek {
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_minor: number;
  amount_due_minor: number;
}

export interface DossierConfirmation {
  confirmation_id: string;
  confirmed_at: string;
  client_name: string;
  statement_version: string;
  statement_text: string;
  signature_sha256: string | null;
  signature_size_bytes: number;
  signature_mime_type: string;
  /** PNG bytes, when storage still has them and the document's image budget allows; null otherwise. */
  signature: Buffer | null;
  /** Why the image is absent, said in the document; null when it is embedded. */
  signature_omitted: 'over_budget' | 'unavailable' | 'not_png' | null;
  request_revoked_at: string | null;
  superseded: boolean;
  lines: DossierWeek[];
}

export interface DossierReceipt {
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string | null;
  uploaded_by_client: boolean;
}

export interface PaymentDossier {
  generated_at: string;
  generated_for: 'OWNER' | 'CLIENT';
  workspace_name: string;
  agreement_name: string;
  client_name: string | null;
  payment: {
    id: string;
    amount_minor: number;
    /** The voluntary extra signed with the confirmation (0054); apart from the debt. */
    extra_minor: number;
    method: string | null;
    account: string | null;
    paid_at: string;
    date_precision: 'DAY' | 'MONTH';
    reference: string | null;
    status: string;
    historical: boolean;
    void_reason: string | null;
    allocated_minor: number;
    refunded_minor: number;
    extra_refunded_minor: number;
    unallocated_minor: number;
  };
  weeks: DossierWeek[];
  /** A refund returns a base part and an extra part, named apart (0054). */
  refunds: Array<{ id: string; amount_minor: number; extra_minor: number; at: string; status: string; notes: string | null }>;
  confirmations: DossierConfirmation[];
  receipts: DossierReceipt[];
  timeline: Array<{ at: string; event: string; summary: string | null }>;
  /** How many signature images the document embeds, out of how many confirmations it lists. */
  embedded_signatures: { shown: number; total: number };
}

const MAX_SIGNATURE_BYTES = 512 * 1024;
/**
 * The image budget of one document. Every confirmation is always listed with
 * its hash and its lines; beyond this many, the drawing itself is left out and
 * the document says so, in numbers — never a page that looks complete.
 */
export const MAX_EMBEDDED_SIGNATURES = 6;

/** Which confirmations get their image, and why the others do not. Pure, so it has a unit test. */
export function planSignatureImages<T extends { signature_size_bytes: number; signature_mime_type: string }>(
  confirmations: T[],
  budget = MAX_EMBEDDED_SIGNATURES,
): Array<{ item: T; embed: boolean; reason: DossierConfirmation['signature_omitted'] }> {
  let embedded = 0;
  return confirmations.map((item) => {
    if (item.signature_mime_type !== 'image/png') return { item, embed: false, reason: 'not_png' };
    if (item.signature_size_bytes > MAX_SIGNATURE_BYTES) return { item, embed: false, reason: 'unavailable' };
    if (embedded >= budget) return { item, embed: false, reason: 'over_budget' };
    embedded += 1;
    return { item, embed: true, reason: null };
  });
}

export async function getPaymentDossier(session: Session, paymentId: string): Promise<PaymentDossier> {
  const names = await query(session, (db) =>
    db.one<{ workspace_name: string; agreement_name: string; client_name: string | null }>(
      `select w.name as workspace_name, a.name as agreement_name, p.display_name as client_name
         from public.agreements a
         join public.workspaces w on w.id = a.workspace_id
         left join public.profiles p on p.id = a.client_user_id
        where a.workspace_id = $1
        order by a.starts_on desc limit 1`,
      [session.workspaceId],
    ),
  );

  // Both roles may read the confirmations of a payment they are party to
  // (confirmations_read); the lines through can_read_confirmation_request.
  const confirmations = await query(session, (db) =>
    db.query<Omit<DossierConfirmation, 'signature' | 'lines' | 'superseded'> & { signature_storage_path: string; lines: DossierWeek[] | null; matches: boolean }>(
      `select c.id as confirmation_id, c.confirmed_at::text as confirmed_at, p.display_name as client_name,
              c.statement_version, c.statement_text, encode(c.signature_sha256, 'hex') as signature_sha256,
              c.signature_size_bytes::int as signature_size_bytes, c.signature_mime_type, c.signature_storage_path,
              r.revoked_at::text as request_revoked_at,
              app.confirmation_matches_allocations(r.id) as matches,
              (select jsonb_agg(jsonb_build_object('starts_on', l.period_starts_on, 'ends_on', l.period_ends_on,
                                                   'amount_minor', l.allocated_amount_minor, 'amount_due_minor', l.period_amount_due_minor)
                                order by l.position)
                 from public.payment_confirmation_request_lines l where l.request_id = c.request_id) as lines
         from public.payment_confirmations c
         join public.payment_confirmation_requests r on r.id = c.request_id
         join public.profiles p on p.id = c.client_user_id
        where c.payment_id = $1
        order by c.confirmed_at`,
      [paymentId],
    ),
  );

  const provider = await storage();
  const withSignatures: DossierConfirmation[] = [];
  for (const { item: row, embed, reason } of planSignatureImages(confirmations)) {
    const { signature_storage_path, lines, matches, ...rest } = row;
    let signature: Buffer | null = null;
    let omitted = reason;
    if (embed) {
      signature = await provider.download(signature_storage_path).catch(() => null);
      if (!signature) omitted = 'unavailable';
    }
    withSignatures.push({ ...rest, signature, signature_omitted: omitted, lines: lines ?? [], superseded: !matches });
  }
  const embedded_signatures = { shown: withSignatures.filter((c) => c.signature).length, total: withSignatures.length };

  const receipts = await query(session, (db) =>
    session.role === 'OWNER'
      ? db.query<DossierReceipt>(
          `select e.original_filename as filename, e.mime_type, e.size_bytes::int as size_bytes,
                  encode(av.sha256, 'hex') as sha256, e.uploaded_by_client
             from public.entity_attachments('PAYMENT', $1) e
             join public.attachment_versions av on av.id = e.version_id`,
          [paymentId],
        )
      : db.query<DossierReceipt>(
          `select v.original_filename as filename, v.mime_type, v.size_bytes::int as size_bytes, null::text as sha256, false as uploaded_by_client
             from public.client_payment_attachments v where v.payment_id = $1`,
          [paymentId],
        ),
  );

  const base = {
    generated_at: new Date().toISOString(),
    generated_for: session.role,
    workspace_name: names?.workspace_name ?? '',
    agreement_name: names?.agreement_name ?? '',
    client_name: names?.client_name ?? null,
    confirmations: withSignatures,
    receipts,
    embedded_signatures,
  };

  if (session.role === 'OWNER') {
    const detail = await getPayment(session, paymentId);
    return {
      ...base,
      payment: {
        id: detail.id,
        amount_minor: detail.amount_minor,
        extra_minor: detail.extra_minor,
        method: detail.method,
        account: detail.account,
        paid_at: detail.paid_at,
        date_precision: detail.date_precision,
        reference: detail.reference,
        status: detail.status,
        historical: detail.historical,
        void_reason: detail.void_reason,
        allocated_minor: detail.allocated_minor,
        refunded_minor: detail.refunded_minor,
        extra_refunded_minor: detail.extra_refunded_minor,
        unallocated_minor: detail.unallocated_minor,
      },
      weeks: detail.allocations.map((a) => ({ starts_on: a.starts_on, ends_on: a.ends_on, amount_minor: a.amount_minor, amount_due_minor: a.amount_due_minor })),
      refunds: detail.refunds.map((r) => ({ id: r.id, amount_minor: r.amount_minor, extra_minor: r.extra_minor, at: r.paid_at, status: r.status, notes: r.notes })),
      timeline: detail.timeline,
    };
  }

  const mine = await getClientPayment(session, paymentId);
  return {
    ...base,
    payment: {
      id: mine.id,
      amount_minor: mine.amount_minor,
      extra_minor: mine.extra_minor,
      method: mine.method_name,
      account: null,
      paid_at: mine.paid_at,
      date_precision: mine.date_precision,
      reference: null,
      status: mine.is_voided ? 'VOIDED' : 'RECORDED',
      historical: mine.historical,
      void_reason: null,
      allocated_minor: mine.allocated_minor,
      refunded_minor: mine.refunded_minor,
      extra_refunded_minor: mine.extra_refunded_minor,
      unallocated_minor: Math.max(mine.amount_minor - mine.allocated_minor - mine.refunded_minor, 0),
    },
    weeks: mine.weeks.map((w) => ({ starts_on: w.starts_on, ends_on: w.ends_on, amount_minor: w.allocated_minor, amount_due_minor: w.amount_due_minor })),
    refunds: mine.refunds.map((r) => ({ id: r.id, amount_minor: r.amount_minor, extra_minor: r.extra_minor, at: r.refunded_at, status: 'RECORDED', notes: null })),
    // The CLIENT's timeline is what they can see: the signatures and the refunds.
    timeline: [
      ...withSignatures.map((c) => ({ at: c.confirmed_at, event: 'payment_confirmation.confirmed', summary: `Confirmado por ${c.client_name}` })),
      ...mine.refunds.map((r) => ({ at: r.refunded_at, event: 'payment.refunded', summary: null })),
    ].sort((a, b) => a.at.localeCompare(b.at)),
  };
}
