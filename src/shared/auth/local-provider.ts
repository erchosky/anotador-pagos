import 'server-only';

import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { AppError } from '@/shared/errors';
import { withServiceRole } from '@/shared/database';
import { localDevelopmentSecret } from '@/shared/env/local-secret';
import type { AuthProvider } from './types';

/**
 * Development-only stand-in for Supabase Auth.
 *
 * This machine has no Docker, so the local Supabase Auth container is not
 * available (INFRASTRUCTURE §2). This provider lets the application be run and
 * verified locally against plain PostgreSQL. It is impossible to enable in
 * production: the module refuses to load there.
 */
if (process.env.NODE_ENV === 'production') {
  throw new Error('The local auth provider must never be used in production');
}

const COOKIE_NAME = 'ap_local_session';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function sign(payload: string): string {
  return createHmac('sha256', localDevelopmentSecret()).update(payload).digest('base64url');
}

function encode(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, exp: Date.now() + MAX_AGE_SECONDS * 1000 }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function decode(token: string): string | null {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;

  const expected = Buffer.from(sign(payload));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub: string; exp: number };
    if (data.exp < Date.now()) return null;
    return data.sub;
  } catch {
    return null;
  }
}

export const localAuthProvider: AuthProvider = {
  name: 'local',

  async currentUserId() {
    const token = (await cookies()).get(COOKIE_NAME)?.value;
    return token ? decode(token) : null;
  },

  async signIn({ email, password }) {
    const userId = await withServiceRole(async (db) => {
      const row = await db.one<{ id: string }>(
        `select id from auth.users
         where email = $1 and encrypted_password = crypt($2, encrypted_password)`,
        [email.toLowerCase(), password],
      );
      return row?.id ?? null;
    });

    if (!userId) {
      throw new AppError('VALIDATION', { message: 'Usuario o contraseña incorrectos.' });
    }

    (await cookies()).set(COOKIE_NAME, encode(userId), {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: MAX_AGE_SECONDS,
    });

    return { userId };
  },

  async signOut() {
    (await cookies()).delete(COOKIE_NAME);
  },

  async createUser({ email, password }) {
    const userId = randomUUID();
    await withServiceRole((db) =>
      db.query(
        `insert into auth.users (id, email, encrypted_password)
         values ($1, $2, crypt($3, gen_salt('bf')))`,
        [userId, email.toLowerCase(), password],
      ),
    );
    return { userId };
  },

  async deleteUser(userId) {
    await withServiceRole((db) => db.query('delete from auth.users where id = $1', [userId]));
  },

  async changePassword(userId, currentPassword, newPassword) {
    const updated = await withServiceRole((db) =>
      db.query<{ id: string }>(
        `update auth.users
         set encrypted_password = crypt($3, gen_salt('bf'))
         where id = $1 and encrypted_password = crypt($2, encrypted_password)
         returning id`,
        [userId, currentPassword, newPassword],
      ),
    );
    if (updated.length === 0) {
      throw new AppError('VALIDATION', { message: 'La contraseña actual no es correcta.' });
    }
  },
};
