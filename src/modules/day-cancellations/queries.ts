import 'server-only';

import { query, type Session } from '@/shared/auth';
import { storage } from '@/shared/storage';
import type { DateOnly } from '@/shared/dates';
import type { DayCancellationStatus } from './status';

/** One installment a ticket takes money off: which of its days, and how much. */
export interface DayCancellationLine {
  billing_period_id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  days_from: DateOnly;
  days_to: DateOnly;
  /** What the installment owed when the ticket was written. */
  period_amount_due_minor: number;
  amount_minor: number;
}

/** A ticket of days not charged (0059), as both sides read it. */
export interface DayCancellation {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  amount_minor: number;
  reason: string;
  statement_text: string;
  status: DayCancellationStatus;
  created_at: string;
  expires_at: string;
  client_viewed_at: string | null;
  withdrawn_at: string | null;
  withdraw_reason: string | null;
  confirmed_at: string | null;
  annulled_at: string | null;
  annul_reason: string | null;
  client_name: string | null;
  owner_name: string | null;
  lines: DayCancellationLine[];
}

const COLUMNS = `
  c.id, c.starts_on::text as starts_on, c.ends_on::text as ends_on, c.amount_minor::int as amount_minor,
  c.reason, c.statement_text,
  app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) as status,
  c.created_at::text as created_at, c.expires_at::text as expires_at, c.client_viewed_at::text as client_viewed_at,
  c.withdrawn_at::text as withdrawn_at, c.withdraw_reason,
  c.confirmed_at::text as confirmed_at, c.annulled_at::text as annulled_at, c.annul_reason,
  (select p.display_name from public.profiles p where p.id = c.client_user_id) as client_name,
  (select p.display_name from public.profiles p where p.id = c.created_by) as owner_name,
  coalesce((
    select jsonb_agg(jsonb_build_object(
      'billing_period_id', l.billing_period_id,
      'starts_on', b.starts_on, 'ends_on', b.ends_on,
      'days_from', l.days_from, 'days_to', l.days_to,
      'period_amount_due_minor', l.period_amount_due_minor, 'amount_minor', l.amount_minor
    ) order by l.position)
    -- The installment's bounds from the grid, not from billing_periods: the
    -- CLIENT cannot read that table, and an installment is always on the grid.
    from public.day_cancellation_lines l
    cross join lateral app.installment_of(l.days_from) b
    where l.cancellation_id = c.id
  ), '[]'::jsonb) as lines`;

/**
 * Every ticket the session may read, newest days first. RLS decides: the
 * OWNER reads the workspace's, the CLIENT the ones addressed to them.
 * `periodId` narrows to the tickets that touch one installment.
 */
export async function listDayCancellations(
  session: Session,
  options: { periodId?: string; statuses?: DayCancellationStatus[] } = {},
): Promise<DayCancellation[]> {
  const rows = await query(session, (db) =>
    db.query<DayCancellation>(
      `select ${COLUMNS}
       from public.day_cancellations c
       where c.workspace_id = $1
         and ($2::uuid is null or exists (
           select 1 from public.day_cancellation_lines l where l.cancellation_id = c.id and l.billing_period_id = $2))
       order by c.starts_on desc, c.created_at desc`,
      [session.workspaceId, options.periodId ?? null],
    ),
  );
  return options.statuses ? rows.filter((row) => options.statuses!.includes(row.status)) : rows;
}

export async function getDayCancellation(session: Session, id: string): Promise<DayCancellation | null> {
  return query(session, (db) =>
    db.one<DayCancellation>(`select ${COLUMNS} from public.day_cancellations c where c.id = $1`, [id]),
  );
}

/** The signature the CLIENT drew, as a short-lived URL, for the OWNER's copy of the ticket. */
export async function dayCancellationSignatureUrl(session: Session, id: string): Promise<string | null> {
  const row = await query(session, (db) =>
    db.one<{ path: string | null }>(
      'select signature_storage_path as path from public.day_cancellations where id = $1 and workspace_id = $2',
      [id, session.workspaceId],
    ),
  );
  if (!row?.path) return null;
  const provider = await storage();
  return provider.signedUrl(row.path, 300).catch(() => null);
}

/** The agreement the OWNER cancels days of, and who signs for it. */
export async function getCancellableAgreement(
  session: Session,
): Promise<{ agreementId: string; clientName: string | null } | null> {
  return query(session, (db) =>
    db.one<{ agreementId: string; clientName: string | null }>(
      `select a.id as "agreementId", p.display_name as "clientName"
       from public.agreements a
       left join public.profiles p on p.id = a.client_user_id
       where a.workspace_id = $1 and a.status in ('ACTIVE', 'PAUSED') and a.client_user_id is not null
       order by a.starts_on desc
       limit 1`,
      [session.workspaceId],
    ),
  );
}
