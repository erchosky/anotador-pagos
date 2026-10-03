import 'server-only';

import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { AppRoute } from '@/shared/ui/routes';
import { AppError, forbidden, unauthenticated } from '@/shared/errors';
import { withUser } from '@/shared/database';
import { isInternalPath } from '@/shared/validation/internal-path';
import type { AuthProvider, Session } from './types';

/**
 * Picks the auth provider. Production always uses Supabase; the local provider
 * only exists so the app can run without Docker or cloud credentials (ADR-014).
 */
async function provider(): Promise<AuthProvider> {
  if (process.env.NODE_ENV !== 'production' && process.env.AUTH_PROVIDER === 'local') {
    const { localAuthProvider } = await import('./local-provider');
    return localAuthProvider;
  }
  const { supabaseAuthProvider } = await import('./supabase-provider');
  return supabaseAuthProvider;
}

export async function getAuthProvider(): Promise<AuthProvider> {
  return provider();
}

/**
 * The current session, or null. Cached per request: several server components
 * ask for it and none of them should trigger a second round trip.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const userId = await (await provider()).currentUserId();
  if (!userId) return null;

  try {
    return await withUser(userId, async (db) => {
      // One statement answers everything every page needs before it can render:
      // who this is, their role, their workspace, and the unread badge the
      // shell shows. It used to be two transactions per request.
      const row = await db.one<{
        user_id: string;
        username: string | null;
        display_name: string;
        role: Session['role'];
        workspace_id: string;
        timezone: string;
        unread_count: number;
        mode: Session['mode'];
      }>(
        `select m.user_id, p.username::text as username, p.display_name, m.role, m.workspace_id, w.timezone,
                (select count(*)::int from public.notifications n
                  where n.user_id = m.user_id and n.read_at is null) as unread_count,
                (select o.mode from public.operational_mode o where o.singleton) as mode
         from public.memberships m
         join public.profiles p on p.id = m.user_id
         join public.workspaces w on w.id = m.workspace_id
         where m.user_id = $1 and m.status = 'ACTIVE'
         order by case when m.role = 'OWNER' then 0 else 1 end
         limit 1`,
        [userId],
      );

      if (!row) return null;

      return {
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        workspaceId: row.workspace_id,
        timezone: row.timezone,
        unreadCount: row.unread_count,
        mode: row.mode ?? 'NORMAL',
      } satisfies Session;
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'UNAUTHENTICATED') return null;
    throw error;
  }
});

/** For server actions: throws instead of redirecting. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw unauthenticated();
  return session;
}

export async function requireOwner(): Promise<Session> {
  const session = await requireSession();
  if (session.role !== 'OWNER') throw forbidden();
  return session;
}

/**
 * `/entrar` for someone who is not signed in, remembering where they were
 * going. Deep links matter here: a confirmation link opened on a phone with no
 * session must come back to the same link after signing in, not to the home
 * page. The path arrives from the proxy (src/proxy.ts), which is the only place that
 * knows it.
 */
async function signInPath(): Promise<AppRoute> {
  const path = (await headers()).get('x-pathname');
  const next = isInternalPath(path) ? path : null;
  if (!next || next === '/' || next.startsWith('/entrar')) return '/entrar';
  return `/entrar?next=${encodeURIComponent(next)}` as AppRoute;
}

/** For pages and layouts: sends the visitor somewhere sensible. */
export async function requireOwnerPage(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect(await signInPath());
  if (session.role !== 'OWNER') redirect('/cliente');
  return session;
}

export async function requireClientPage(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect(await signInPath());
  if (session.role !== 'CLIENT') redirect('/panel');
  return session;
}

/** Runs a query as the session user, under their RLS policies. */
export async function query<T>(
  session: Session,
  work: Parameters<typeof withUser<T>>[1],
): Promise<T> {
  return withUser(session.userId, work);
}

export const homePathFor = (role: Session['role']): AppRoute => (role === 'OWNER' ? '/panel' : '/cliente');
