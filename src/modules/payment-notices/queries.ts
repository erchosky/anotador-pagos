import 'server-only';

import { query, type Session } from '@/shared/auth';
import type { DateOnly } from '@/shared/dates';
import { storage } from '@/shared/storage';

export type PaymentNoticeStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';

/** «Ya te he pagado» (0060), as both sides read it. */
export interface PaymentNotice {
  id: string;
  amount_minor: number;
  paid_on: DateOnly;
  payment_method_id: string | null;
  method: string | null;
  note: string | null;
  has_proof: boolean;
  created_at: string;
  status: PaymentNoticeStatus;
  resolved_payment_id: string | null;
  dismiss_reason: string | null;
  client_name: string | null;
}

const COLUMNS = `
  n.id, n.amount_minor::int as amount_minor, n.paid_on::text as paid_on, n.payment_method_id,
  (select m.name from public.client_payment_methods() m where m.id = n.payment_method_id) as method,
  n.note, (n.proof_storage_path is not null) as has_proof, n.created_at::text as created_at,
  case when n.resolved_at is not null then 'RESOLVED' when n.dismissed_at is not null then 'DISMISSED' else 'OPEN' end as status,
  n.resolved_payment_id, n.dismiss_reason,
  (select p.display_name from public.profiles p where p.id = n.client_user_id) as client_name`;

/** The notices the session may read (RLS), newest first; `open` keeps the ones still waiting. */
export async function listPaymentNotices(session: Session, options: { open?: boolean } = {}): Promise<PaymentNotice[]> {
  return query(session, (db) =>
    db.query<PaymentNotice>(
      `select ${COLUMNS} from public.payment_notices n
       where n.workspace_id = $1
         and ($2::boolean is not true or (n.resolved_at is null and n.dismissed_at is null))
       order by n.created_at desc
       limit 50`,
      [session.workspaceId, options.open ?? false],
    ),
  );
}

export async function getPaymentNotice(session: Session, id: string): Promise<PaymentNotice | null> {
  return query(session, (db) => db.one<PaymentNotice>(`select ${COLUMNS} from public.payment_notices n where n.id = $1`, [id]));
}

/** The CLIENT's screenshot, as a short-lived URL, for whoever may read the notice. */
export async function paymentNoticeProofUrl(session: Session, id: string): Promise<string | null> {
  const row = await query(session, (db) =>
    db.one<{ path: string | null }>('select proof_storage_path as path from public.payment_notices where id = $1', [id]),
  );
  if (!row?.path) return null;
  return (await storage()).signedUrl(row.path, 300).catch(() => null);
}

/** What the CLIENT can pick as the method they paid with. */
export async function clientPaymentMethods(session: Session): Promise<Array<{ id: string; name: string }>> {
  return query(session, (db) => db.query<{ id: string; name: string }>('select id, name from public.client_payment_methods()'));
}
