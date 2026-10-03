/**
 * What the code expects the database to be at.
 *
 * `supabase/schema` is the whole database as it is today; `app.schema_version()`
 * answers this string when a database matches it, whether it was built from
 * the schema or reached the same state through the forward migrations in
 * `supabase/migrations`. Neither folder ships to the serverless function, so
 * the health page and the preflight compare against these constants;
 * `migrations.test.ts` fails the build the moment they drift from the files.
 */
export const SCHEMA_VERSION = 'v1.11-2026-09-27';
/** The first forward migration kept on disk; everything before it lives in `supabase/schema`. */
export const FIRST_FORWARD_MIGRATION = 55;
export const LATEST_MIGRATION = '0064_payment_day_notices';
