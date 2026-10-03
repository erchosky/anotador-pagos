import { revalidatePath } from 'next/cache';
import { NextResponse, type NextRequest } from 'next/server';
import { getSession, homePathFor, query } from '@/shared/auth';
import { deepLinkFor } from '@/modules/notifications/deep-link';

/**
 * Opening a notification reads it: marks it read and goes where it points.
 * A plain link to this route (never a prefetched `<Link>`, which would mark
 * it read just by being on screen). RLS and the `user_id` filter keep it to
 * the recipient's own notifications.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL('/entrar', request.url));
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.redirect(new URL(homePathFor(session.role), request.url));

  const row = await query(session, (db) =>
    db.one<{ deep_link: string | null }>(
      `update public.notifications set read_at = coalesce(read_at, now())
        where id = $1 and user_id = $2
        returning deep_link`,
      [id, session.userId],
    ),
  );
  revalidatePath('/', 'layout');
  const target = deepLinkFor(row?.deep_link ?? null, session.role) ?? (session.role === 'OWNER' ? '/mas' : '/cliente/avisos');
  return NextResponse.redirect(new URL(target, request.url));
}

export const dynamic = 'force-dynamic';
