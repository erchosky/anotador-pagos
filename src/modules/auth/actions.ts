'use server';

import { randomBytes } from 'node:crypto';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AppError } from '@/shared/errors';
import { withServiceRole } from '@/shared/database';
import { getAuthProvider, getSession, homePathFor, normalizeUsername, query, USERNAME_HINT } from '@/shared/auth';
import { checkRateLimit, clientAddress, loginRules, RATE_LIMITS } from '@/shared/rate-limit';
import { isInternalPath } from '@/shared/validation/internal-path';
import { formAction, type ActionState } from '@/shared/validation';
import { logger, newCorrelationId } from '@/shared/logging';

const credentialsSchema = z.object({
  username: z.string().trim().toLowerCase().min(1),
  password: z.string().min(1, 'Introduce tu contraseña.'),
});

const GENERIC_SIGN_IN_ERROR = 'Usuario o contraseña incorrectos.';

/**
 * The email behind a handle, or null. Runs with the service role because the
 * visitor has no session yet, and the email never leaves the server: the form
 * only ever learns "wrong user or password".
 */
async function emailForUsername(username: string): Promise<string | null> {
  const row = await withServiceRole((db) =>
    db.one<{ email: string }>(
      `select u.email
         from public.profiles p
         join auth.users u on u.id = p.id
        where p.username = $1`,
      [username],
    ),
  );
  return row?.email ?? null;
}

/**
 * Where to land after signing in. Only in-app paths are accepted, so the
 * parameter cannot be used to bounce someone off-site.
 */
function safeNext(value: FormDataEntryValue | null): string | null {
  return isInternalPath(value) ? value : null;
}

export async function signInAction(
  _previous: ActionState<undefined>,
  formData: FormData,
): Promise<ActionState<undefined>> {
  const next = safeNext(formData.get('next'));
  const parsed = credentialsSchema.safeParse({
    username: formData.get('username'),
    password: formData.get('password'),
  });

  if (!parsed.success) {
    return { status: 'error', message: GENERIC_SIGN_IN_ERROR };
  }

  try {
    const address = clientAddress(await headers());
    for (const rule of loginRules(parsed.data.username, address)) {
      await checkRateLimit(rule);
    }

    // A handle that is not one — or one nobody has — still goes through the
    // auth server with a placeholder address, so the response takes the same
    // time either way and the form cannot be used to discover accounts.
    const username = normalizeUsername(parsed.data.username);
    const email = (username ? await emailForUsername(username) : null) ?? `${randomBytes(8).toString('hex')}@nobody.invalid`;

    const provider = await getAuthProvider();
    await provider.signIn({ email, password: parsed.data.password });
  } catch (error) {
    const appError = AppError.from(error);
    // The response stays generic so the form cannot be used to discover
    // accounts — but the real cause has to go somewhere, or an unreachable
    // database looks exactly like a mistyped password. It goes to the log.
    logger.error({
      event: 'auth.sign_in_failed',
      result: 'error',
      code: appError.code,
      correlationId: newCorrelationId(),
      error: appError,
    });
    return {
      status: 'error',
      message: appError.code === 'RATE_LIMITED' ? appError.message : GENERIC_SIGN_IN_ERROR,
    };
  }

  const session = await getSession();
  if (!session) redirect('/entrar');
  redirect((next ?? homePathFor(session.role)) as Parameters<typeof redirect>[0]);
}

/**
 * Signing out forgets this browser's push endpoint first, so the next person
 * on the same device never receives this one's nudges. The browser has
 * already tried to unsubscribe (release.ts); this is the server half, and a
 * failure here — endpoint unknown, database away — never keeps anyone
 * signed in.
 */
export async function signOutAction(pushEndpoint?: string | null): Promise<void> {
  const endpoint = typeof pushEndpoint === 'string' && /^https:\/\//.test(pushEndpoint) && pushEndpoint.length <= 2048 ? pushEndpoint : null;
  if (endpoint) {
    try {
      const session = await getSession();
      if (session) await query(session, (db) => db.rpc('public.remove_push_subscription', [endpoint]));
    } catch (error) {
      logger.warn({ event: 'push.release_failed', error });
    }
  }
  const provider = await getAuthProvider();
  await provider.signOut();
  redirect('/entrar');
}

export const changePasswordAction = formAction(
  { name: 'change_password', role: 'MEMBER', successMessage: 'Contraseña actualizada.' },
  z
    .object({
      currentPassword: z.string().min(1, 'Introduce tu contraseña actual.'),
      newPassword: z.string().min(12, 'Usa al menos 12 caracteres.'),
      newPasswordConfirmation: z.string(),
    })
    .refine((data) => data.newPassword === data.newPasswordConfirmation, {
      message: 'Las contraseñas no coinciden.',
      path: ['newPasswordConfirmation'],
    }),
  async (input, session) => {
    await checkRateLimit(RATE_LIMITS.passwordChange(session.userId));
    const provider = await getAuthProvider();
    await provider.changePassword(session.userId, input.currentPassword, input.newPassword);
    return undefined;
  },
);

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => normalizeUsername(value) !== null, USERNAME_HINT);

export const updateProfileAction = formAction(
  { name: 'update_profile', role: 'MEMBER', successMessage: 'Perfil actualizado.' },
  z.object({
    displayName: z.string().trim().min(1, 'Escribe tu nombre.').max(80),
    username: usernameSchema,
  }),
  async (input, session) => {
    try {
      await query(session, (db) =>
        db.query('update public.profiles set display_name = $2, username = $3 where id = $1', [
          session.userId,
          input.displayName,
          input.username,
        ]),
      );
    } catch (error) {
      const appError = AppError.from(error);
      if (appError.code === 'CONFLICT') {
        throw new AppError('CONFLICT', { message: 'Ese nombre de usuario ya está en uso. Elige otro.', cause: error });
      }
      throw error;
    }
    revalidatePath('/', 'layout');
    return undefined;
  },
);
