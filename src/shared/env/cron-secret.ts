import { timingSafeEqual } from 'node:crypto';
import { serverEnv } from './env';

/**
 * Whether a cron request carries `Authorization: Bearer <CRON_SECRET>`.
 * Constant-time, so a wrong secret leaks nothing through timing; false when
 * the secret is not configured, so an installation without it runs no job.
 */
export function cronSecretMatches(header: string | null): boolean {
  const expected = serverEnv().CRON_SECRET;
  if (!expected || !header) return false;
  const given = Buffer.from(header);
  const want = Buffer.from(`Bearer ${expected}`);
  return given.length === want.length && timingSafeEqual(given, want);
}
