import 'server-only';

import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { AppError } from '@/shared/errors';
import { publicEnv, requireServiceRoleKey } from '@/shared/env';
import type { AuthProvider } from './types';

/** Identity, passwords, sessions and 2FA are owned by Supabase Auth (ADR-014). */
async function serverClient() {
  const cookieStore = await cookies();
  return createServerClient(publicEnv.NEXT_PUBLIC_SUPABASE_URL, publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (items) => {
        // A Server Component cannot write cookies. When the access token has
        // expired, the library refreshes it and tries to store the new pair
        // from here; without this guard that became an unhandled rejection
        // and a 500 on `/entrar` after an hour. The proxy refreshes the
        // session on every request and writes the cookies on the response,
        // so nothing is lost by ignoring the write here.
        try {
          for (const { name, value, options } of items) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // called from a Server Component: the proxy already did this
        }
      },
    },
  });
}

function adminClient() {
  return createClient(publicEnv.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey(), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export const supabaseAuthProvider: AuthProvider = {
  name: 'supabase',

  async currentUserId() {
    const supabase = await serverClient();
    // `getClaims()` verifies the access token's signature and expiry locally
    // against the project's JWKS (cached per instance) when the project signs
    // with an asymmetric key — this one does: ES256, checked at
    // `/auth/v1/.well-known/jwks.json`. That removes one network round trip to
    // the Auth server from every page. `getSession()` alone would not do: it
    // trusts the cookie without verifying it. What local verification does not
    // see is a user deleted or banned *after* the token was issued, for at most
    // the token's lifetime (one hour by default); membership is re-read from
    // our own database on every request anyway, so access revoked in the app is
    // immediate regardless. If the key is symmetric, the library calls the Auth
    // server itself; if anything fails, the server is asked directly.
    try {
      const { data, error } = await supabase.auth.getClaims();
      if (!error && data?.claims.sub) return data.claims.sub;
    } catch {
      // fall through to the authoritative check
    }
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return data.user.id;
  },

  async signIn({ email, password }) {
    const supabase = await serverClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      // Deliberately generic: the message must not reveal whether the account
      // exists (SECURITY.md §1, account enumeration). The cause is kept so the
      // log can tell a wrong password apart from an unreachable auth server —
      // it never reaches the response.
      throw new AppError('VALIDATION', {
        message: 'Usuario o contraseña incorrectos.',
        context: { reason: error?.code ?? error?.name ?? 'no_user' },
        cause: error,
      });
    }
    return { userId: data.user.id };
  },

  async signOut() {
    const supabase = await serverClient();
    await supabase.auth.signOut();
  },

  async createUser({ email, password }) {
    const { data, error } = await adminClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new AppError('UNEXPECTED', { message: 'No hemos podido crear la cuenta.', cause: error });
    }
    return { userId: data.user.id };
  },

  async deleteUser(userId) {
    const { error } = await adminClient().auth.admin.deleteUser(userId);
    if (error) throw new AppError('UNEXPECTED', { message: 'No hemos podido deshacer la cuenta.', cause: error });
  },

  async changePassword(_userId, currentPassword, newPassword) {
    const supabase = await serverClient();
    const { data: userData } = await supabase.auth.getUser();
    const email = userData.user?.email;
    if (!email) throw new AppError('UNAUTHENTICATED');

    const { error: reauthError } = await supabase.auth.signInWithPassword({
      email,
      password: currentPassword,
    });
    if (reauthError) {
      throw new AppError('VALIDATION', { message: 'La contraseña actual no es correcta.' });
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      throw new AppError('UNEXPECTED', { message: 'No hemos podido cambiar la contraseña.', cause: error });
    }
  },
};
