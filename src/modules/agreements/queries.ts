import 'server-only';

import { query, type Session } from '@/shared/auth';
import { notFound } from '@/shared/errors';
import type { DateOnly } from '@/shared/dates';

export interface AgreementRate {
  id: string;
  amount_minor: number;
  effective_from: DateOnly;
  effective_until: DateOnly | null;
  created_at: string;
  is_current: boolean;
}

export interface AgreementPause {
  id: string;
  starts_on: DateOnly;
  ends_on: DateOnly;
  reason: string | null;
  is_active: boolean;
  is_future: boolean;
}

export interface AgreementView {
  id: string;
  name: string;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
  starts_on: DateOnly;
  ends_on: DateOnly | null;
  /** When the OWNER ended it (0060), and why; null while it runs. */
  ended_at: string | null;
  end_reason: string | null;
  client_name: string | null;
  today: DateOnly;
  currentRateMinor: number | null;
  rates: AgreementRate[];
  pauses: AgreementPause[];
  weekCount: number;
}

export async function getAgreement(session: Session): Promise<AgreementView> {
  return query(session, async (db) => {
    const agreement = await db.one<{
      id: string;
      name: string;
      status: AgreementView['status'];
      starts_on: DateOnly;
      ends_on: DateOnly | null;
      ended_at: string | null;
      end_reason: string | null;
      client_name: string | null;
      today: DateOnly;
    }>(
      `select a.id, a.name, a.status::text as status, a.starts_on::text as starts_on,
              a.ends_on::text as ends_on, a.ended_at::text as ended_at, a.end_reason, p.display_name as client_name,
              (now() at time zone w.timezone)::date::text as today
       from public.agreements a
       join public.workspaces w on w.id = a.workspace_id
       left join public.profiles p on p.id = a.client_user_id
       where a.workspace_id = $1
       order by a.starts_on desc
       limit 1`,
      [session.workspaceId],
    );

    if (!agreement) throw notFound({ message: 'Todavía no hay ningún acuerdo configurado.' });

    // `current_date` is the server's day (UTC on Supabase); the flags must
    // agree with the `today` the page shows, which is the workspace's day.
    const rates = await db.query<AgreementRate>(
      `select id, amount_minor::int as amount_minor, effective_from::text as effective_from,
              effective_until::text as effective_until, created_at::text as created_at,
              (effective_from <= $2::date and (effective_until is null or $2::date < effective_until))
                as is_current
       from public.agreement_rates
       where agreement_id = $1
       order by effective_from desc`,
      [agreement.id, agreement.today],
    );

    const pauses = await db.query<AgreementPause>(
      `select id, starts_on::text as starts_on, ends_on::text as ends_on, reason,
              ($2::date between starts_on and ends_on) as is_active,
              (starts_on > $2::date) as is_future
       from public.agreement_pauses
       where agreement_id = $1
       order by starts_on desc`,
      [agreement.id, agreement.today],
    );

    const weeks = await db.one<{ count: number }>(
      'select count(*)::int as count from public.billing_periods where agreement_id = $1',
      [agreement.id],
    );

    return {
      ...agreement,
      currentRateMinor: rates.find((rate) => rate.is_current)?.amount_minor ?? null,
      rates,
      pauses,
      weekCount: weeks?.count ?? 0,
    };
  });
}
