'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { pushRecentNotifications } from '@/modules/push/send';
import { z } from 'zod';
import { query, requireOwner } from '@/shared/auth';
import { formAction } from '@/shared/validation';
import { BLOCK_TYPES } from './types';

const blockSchema = z.object({
  type: z.enum(BLOCK_TYPES),
  content: z.record(z.string(), z.unknown()).default({}),
  attachment_id: z.string().uuid().nullable().optional(),
});

const saveSchema = z.object({
  reportId: z.string().uuid(),
  periodId: z.string().uuid(),
  expectedVersion: z.coerce.number().int().positive(),
  title: z.string().trim().max(160).optional(),
  blocks: z.string().transform((value, ctx) => {
    try {
      const parsed = z.array(blockSchema).safeParse(JSON.parse(value));
      if (!parsed.success) throw new Error('invalid');
      return parsed.data;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'El contenido del informe no es válido.' });
      return z.NEVER;
    }
  }),
});

export const saveDraftAction = formAction(
  { name: 'save_weekly_draft', successMessage: 'Borrador guardado.' },
  saveSchema,
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ draft_version: number; has_unpublished_changes: boolean }>('public.save_weekly_report_draft', [
        input.reportId,
        input.expectedVersion,
        input.title ?? null,
        JSON.stringify(input.blocks),
      ]),
    );

    revalidatePath(`/semanas/${input.periodId}`);
    revalidatePath(`/semanas/${input.periodId}/editar`);
    return result;
  },
);

export const publishWeekAction = formAction(
  { name: 'publish_week', successMessage: 'Cuota publicada.' },
  z.object({
    reportId: z.string().uuid(),
    periodId: z.string().uuid(),
    expectedVersion: z.coerce.number().int().positive().optional(),
    idempotencyKey: z.string().min(8).optional(),
  }),
  async (input, session) => {
    const result = await query(session, (db) =>
      db.rpc<{ version_id: string; version_number: number }>('public.publish_weekly_report', [
        input.reportId,
        input.expectedVersion ?? null,
        input.idempotencyKey ?? randomUUID(),
      ]),
    );

    revalidatePath(`/semanas/${input.periodId}`);
    revalidatePath('/semanas');
    revalidatePath('/panel');
    revalidatePath('/calendario');
    revalidatePath('/cliente');
    revalidatePath('/cliente/semanas');
    revalidatePath(`/cliente/semanas/${input.periodId}`);
    revalidatePath('/cliente/calendario');
    after(() => pushRecentNotifications({ entityType: 'weekly_report_version', entityId: result.version_id }));
    return result;
  },
);

export const withdrawPublicationAction = formAction(
  { name: 'withdraw_publication', successMessage: 'Publicación retirada.' },
  z.object({
    versionId: z.string().uuid(),
    periodId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.rpc('public.withdraw_publication', [input.versionId, input.reason ?? null]),
    );

    revalidatePath(`/semanas/${input.periodId}`);
    revalidatePath('/semanas');
    revalidatePath('/panel');
    revalidatePath('/calendario');
    revalidatePath('/cliente');
    revalidatePath('/cliente/semanas');
    revalidatePath(`/cliente/semanas/${input.periodId}`);
    revalidatePath('/cliente/calendario');
    return undefined;
  },
);

/**
 * Voids a week.
 *
 * `void_billing_period` refuses while any payment is still allocated to it, so
 * this is only ever reachable for a week that owes nothing and was billed by
 * mistake. The row survives, marked VOID, because the audit trail has to keep
 * saying that the week existed (BR-31), and it is never generated again (0059).
 */
export const voidWeekAction = formAction(
  { name: 'void_week', successMessage: 'Cuota anulada.' },
  z.object({
    periodId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('select public.void_billing_period($1, $2)', [input.periodId, input.reason ?? null]),
    );

    revalidatePath('/semanas');
    revalidatePath(`/semanas/${input.periodId}`);
    revalidatePath('/panel');
    revalidatePath('/informes');
    return undefined;
  },
);

/**
 * The previous week's content as a starting point for this one (§14.4).
 *
 * Structure and text only: headings, paragraphs, lists, callouts, quotes,
 * links and separators. Files are not copied — last week's screenshots are
 * last week's — and nothing about payments, publication or identity travels.
 * The caller receives blocks without ids and decides what to do with them;
 * nothing is saved here.
 */
export async function previousWeekTemplate(periodId: string): Promise<{
  source: { starts_on: string; ends_on: string } | null;
  title: string | null;
  blocks: Array<{ type: string; content: Record<string, unknown>; attachment_id: null }>;
}> {
  const session = await requireOwner();
  return query(session, async (db) => {
    const previous = await db.one<{ id: string; starts_on: string; ends_on: string; report_id: string | null; published_version_id: string | null; title: string | null }>(
      `select prev.id, prev.starts_on::text as starts_on, prev.ends_on::text as ends_on,
              wr.id as report_id, wr.published_version_id, wr.title
       from public.billing_periods bp
       join public.billing_periods prev
         on prev.agreement_id = bp.agreement_id and prev.starts_on < bp.starts_on and prev.voided_at is null
       left join public.weekly_reports wr on wr.billing_period_id = prev.id
       where bp.id = $1 and bp.workspace_id = $2
       order by prev.starts_on desc
       limit 1`,
      [periodId, session.workspaceId],
    );
    if (!previous?.report_id) return { source: null, title: null, blocks: [] };

    const blocks = previous.published_version_id
      ? await db.query<{ type: string; content: Record<string, unknown> }>(
          `select type::text as type, content from public.weekly_report_version_blocks
           where version_id = $1 and type in ('PARAGRAPH','HEADING','BULLET_LIST','NUMBERED_LIST','LINK','SEPARATOR','CALLOUT','QUOTE')
           order by position`,
          [previous.published_version_id],
        )
      : await db.query<{ type: string; content: Record<string, unknown> }>(
          `select type::text as type, content from public.weekly_report_blocks
           where report_id = $1 and type in ('PARAGRAPH','HEADING','BULLET_LIST','NUMBERED_LIST','LINK','SEPARATOR','CALLOUT','QUOTE')
           order by position`,
          [previous.report_id],
        );

    return {
      source: { starts_on: previous.starts_on, ends_on: previous.ends_on },
      title: previous.title,
      blocks: blocks.map((block) => ({ ...block, attachment_id: null })),
    };
  });
}

/** A note on the week that only the OWNER ever reads (§14.6). RLS: `weekly_reports` has no CLIENT policy at all. */
export const saveOwnerNotesAction = formAction(
  { name: 'save_owner_notes', successMessage: 'Nota guardada.' },
  z.object({
    reportId: z.string().uuid(),
    periodId: z.string().uuid(),
    notes: z.string().max(4000),
  }),
  async (input, session) => {
    await query(session, (db) =>
      db.query('update public.weekly_reports set owner_notes = nullif($2, \'\'), updated_by = $3 where id = $1', [
        input.reportId,
        input.notes,
        session.userId,
      ]),
    );
    revalidatePath(`/semanas/${input.periodId}`);
    return undefined;
  },
);
