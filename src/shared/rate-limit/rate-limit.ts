import 'server-only';

import { rateLimited } from '@/shared/errors';
import { withServiceRole } from '@/shared/database';

/**
 * Fixed-window limiter backed by PostgreSQL (SECURITY.md §3).
 *
 * A table is the right tool at this scale: two users, a handful of sensitive
 * endpoints, and no appetite for another paid service (§222).
 */
import type { RateLimitRule } from './login-rules';

export type { RateLimitRule };

export async function checkRateLimit(rule: RateLimitRule): Promise<void> {
  const allowed = await withServiceRole(async (db) => {
    const row = await db.one<{ allowed: boolean }>(
      `insert into public.rate_limit_counters (bucket_key, window_started_at, count)
       values ($1, now(), 1)
       on conflict (bucket_key) do update
         set count = case
               when public.rate_limit_counters.window_started_at < now() - ($3 || ' seconds')::interval
               then 1
               else public.rate_limit_counters.count + 1
             end,
             window_started_at = case
               when public.rate_limit_counters.window_started_at < now() - ($3 || ' seconds')::interval
               then now()
               else public.rate_limit_counters.window_started_at
             end,
             updated_at = now()
       returning (count <= $2) as allowed`,
      [rule.key, rule.limit, rule.windowSeconds],
    );
    return row?.allowed ?? false;
  });

  if (!allowed) {
    throw rateLimited();
  }
}

export { clientAddress, loginRules } from './login-rules';

/** Login has its own three-axis rules (`loginRules`); these are the per-user ones. */
export const RATE_LIMITS = {
  export: (userId: string): RateLimitRule => ({
    key: `export:${userId}`,
    limit: 5,
    windowSeconds: 60,
  }),
  upload: (userId: string): RateLimitRule => ({
    key: `upload:${userId}`,
    limit: 30,
    windowSeconds: 60 * 60,
  }),
  comment: (userId: string): RateLimitRule => ({
    key: `comment:${userId}`,
    limit: 20,
    windowSeconds: 60 * 60,
  }),
  passwordChange: (userId: string): RateLimitRule => ({
    key: `password:${userId}`,
    limit: 5,
    windowSeconds: 60 * 60,
  }),
} as const;
