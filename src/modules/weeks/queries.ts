import 'server-only';

import { query, type Session } from '@/shared/auth';
import { notFound } from '@/shared/errors';
import type { ReportBlock, WeekCardItem, WeekDetail, WeekListItem } from './types';

/**
 * The allocation total is joined once per row. `app.period_allocated()` is
 * SECURITY DEFINER, which the planner cannot inline, so calling it per row and
 * per column ran the same aggregate several times for every week.
 */
const ALLOCATED_JOIN = `
  left join public.weekly_reports wr on wr.billing_period_id = bp.id
  left join lateral (
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)::bigint as net
    from public.payment_allocations pa
    join public.payments p on p.id = pa.payment_id
    where pa.billing_period_id = bp.id and p.status = 'RECORDED'
  ) al on true
`;

const LIST_COLUMNS = `
  bp.id,
  bp.starts_on::text as starts_on,
  bp.ends_on::text as ends_on,
  bp.month_key::text as month_key,
  bp.amount_due_minor::int as amount_due_minor,
  al.net::int as allocated_minor,
  greatest(bp.amount_due_minor - al.net, 0)::int as outstanding_minor,
  app.billing_status(bp.amount_due_minor, al.net, bp.voided_at) as status,
  (wr.published_version_id is not null) as is_published,
  (wr.id is not null and wr.draft_content_hash is distinct from wr.last_published_hash) as has_unpublished_changes,
  wr.id as report_id,
  coalesce((
    select count(*) from public.comments c
    where c.subject_id = wr.published_version_id and c.deleted_at is null
  ), 0)::int as comment_count
`;

/**
 * What the card view shows of each report: its title, the first line of
 * text and how many images it carries — from the published version when
 * there is one (what the CLIENT reads), from the draft otherwise.
 */
const PREVIEW_BLOCKS = `(
  select vb.type::text as type, vb.content, vb.position
    from public.weekly_report_version_blocks vb
   where vb.version_id = wr.published_version_id
  union all
  select db.type::text, db.content, db.position
    from public.weekly_report_blocks db
   where db.report_id = wr.id and wr.published_version_id is null
)`;
const PREVIEW_TEXT = `btrim(coalesce(b.content ->> 'text', b.content -> 'items' ->> 0, ''))`;
const REPORT_PREVIEW = `
  left join lateral (
    select coalesce(v.title_snapshot, wr.title) as report_title,
           (select left(regexp_replace(${PREVIEW_TEXT}, '\\s+', ' ', 'g'), 220)
              from ${PREVIEW_BLOCKS} b
             where b.type in ('PARAGRAPH', 'HEADING', 'QUOTE', 'CALLOUT', 'BULLET_LIST', 'NUMBERED_LIST')
               and ${PREVIEW_TEXT} <> ''
             order by b.position
             limit 1) as report_excerpt,
           (select count(*) from ${PREVIEW_BLOCKS} b where b.type in ('IMAGE', 'GALLERY'))::int as report_images
      from (select 1) one
      left join public.weekly_report_versions v on v.id = wr.published_version_id
  ) rp on true
`;

/**
 * The payments behind each installment, net of reversals, with the day each
 * was received in the workspace: what the card's breakdown bar is drawn from.
 */
const PAYMENT_BREAKDOWN = `
  left join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('amount_minor', x.net, 'paid_on', x.paid_on) order by x.paid_on), '[]'::jsonb) as payments
      from (
        select (p.paid_at at time zone w.timezone)::date::text as paid_on,
               sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end)::bigint as net
          from public.payment_allocations pa
          join public.payments p on p.id = pa.payment_id
          join public.workspaces w on w.id = p.workspace_id
         where pa.billing_period_id = bp.id and p.status = 'RECORDED'
         group by p.id, p.paid_at, w.timezone
        having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
      ) x
  ) bd on true
`;

export interface WeekFilters {
  status?: string;
  month?: string;
  /** "pending" keeps every week that still owes money, whatever its exact status. */
  only?: 'pending';
}

export async function getWeekDetail(session: Session, periodId: string): Promise<WeekDetail> {
  return query(session, async (db) => {
    const period = await db.one<
      WeekListItem & {
        title: string | null;
        draft_version: number | null;
        owner_notes: string | null;
        blocks: ReportBlock[] | null;
        publication_history: WeekDetail['publicationHistory'] | null;
        payments: WeekDetail['payments'] | null;
      }
    >(
      `select ${LIST_COLUMNS},
              wr.title, wr.draft_version, wr.owner_notes,
              (select jsonb_agg(jsonb_build_object('id', b.id, 'type', b.type::text, 'content', b.content, 'attachment_id', b.attachment_id) order by b.position)
                 from public.weekly_report_blocks b where b.report_id = wr.id) as blocks,
              (select jsonb_agg(jsonb_build_object(
                 'version_id', v.id, 'version_number', v.version_number, 'status', v.status::text,
                 'published_at', v.published_at::text, 'withdrawn_at', v.withdrawn_at::text,
                 'withdraw_reason', v.withdraw_reason, 'published_by_name', pr.display_name) order by v.version_number desc)
                 from public.weekly_report_versions v
                 left join public.profiles pr on pr.id = v.published_by
                 where v.report_id = wr.id) as publication_history,
              (select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'kind', p.kind::text, 'amount_minor', p.amount_minor::int,
                 'allocated_minor', x.net::int, 'paid_at', p.paid_at::text, 'method', pm.name) order by p.paid_at desc)
                 from (
                   select pa.payment_id, sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) as net
                   from public.payment_allocations pa
                   join public.payments px on px.id = pa.payment_id
                   where pa.billing_period_id = bp.id and px.status = 'RECORDED'
                   group by pa.payment_id
                   having sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end) <> 0
                 ) x
                 join public.payments p on p.id = x.payment_id
                 left join public.payment_methods pm on pm.id = p.payment_method_id) as payments
       from public.billing_periods bp
       ${ALLOCATED_JOIN}
       where bp.workspace_id = $1 and bp.id = $2`,
      [session.workspaceId, periodId],
    );

    if (!period) throw notFound({ message: 'No hemos encontrado esa cuota.' });

    const publicationHistory = period.publication_history ?? [];
    const publication = publicationHistory.find((version) => version.status === 'PUBLISHED') ?? null;

    const publishedBlocks = publication
      ? await db.query<ReportBlock>(
          `select id, type::text as type, content, attachment_version_id as attachment_id
           from public.weekly_report_version_blocks
           where version_id = $1
           order by position`,
          [publication.version_id],
        )
      : [];

    const { title, draft_version, owner_notes, blocks, publication_history: _history, payments, ...rest } = period;
    void _history;

    return {
      ...rest,
      title: title ?? null,
      draft_version: draft_version ?? 1,
      owner_notes: owner_notes ?? null,
      blocks: blocks ?? [],
      publication,
      publicationHistory,
      publishedBlocks,
      payments: payments ?? [],
    };
  });
}

/** The list and its month filter (the months that actually have weeks) in one transaction. */
export async function getWeeksPage(
  session: Session,
  filters: WeekFilters = {},
  options: { withReport?: boolean } = {},
): Promise<{ weeks: WeekCardItem[]; months: string[] }> {
  // The card view reads a little of each report; the list does not pay for it.
  const preview = options.withReport
    ? {
        columns: ', rp.report_title, rp.report_excerpt, rp.report_images, bp.cancelled_minor::int as cancelled_minor, bd.payments',
        join: REPORT_PREVIEW + PAYMENT_BREAKDOWN,
      }
    : {
        columns:
          ", null::text as report_title, null::text as report_excerpt, 0 as report_images, bp.cancelled_minor::int as cancelled_minor, '[]'::jsonb as payments",
        join: '',
      };
  return query(session, async (db) => {
    const weeks = await db.query<WeekCardItem>(
      `select ${LIST_COLUMNS}${preview.columns}
       from public.billing_periods bp
       ${ALLOCATED_JOIN}
       ${preview.join}
       where bp.workspace_id = $1
         and ($2::text is null or app.billing_status(bp.amount_due_minor, al.net, bp.voided_at)::text = $2)
         and ($3::text is null or to_char(bp.month_key, 'YYYY-MM') = $3)
         and ($4::boolean is not true or (bp.voided_at is null and al.net < bp.amount_due_minor))
       order by bp.starts_on desc`,
      [session.workspaceId, filters.status ?? null, filters.month ?? null, filters.only === 'pending'],
    );
    const months = await db.query<{ month: string }>(
      `select distinct to_char(month_key, 'YYYY-MM') as month
       from public.billing_periods where workspace_id = $1
       order by 1 desc`,
      [session.workspaceId],
    );
    return { weeks, months: months.map((row) => row.month) };
  });
}

/** The frozen blocks of one publication. */
export async function getVersionBlocks(session: Session, versionId: string): Promise<ReportBlock[]> {
  return query(session, (db) =>
    db.query<ReportBlock>(
      `select b.id, b.type::text as type, b.content, b.attachment_version_id as attachment_id
       from public.weekly_report_version_blocks b
       where b.version_id = $1 and b.workspace_id = $2
       order by b.position`,
      [versionId, session.workspaceId],
    ),
  );
}
