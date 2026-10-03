/**
 * Which tables the OWNER's backup ZIP carries, and which it deliberately does
 * not. Pure, so `tests/integration/backup-coverage.test.ts` can hold it
 * against the catalogue: a table that is in neither list fails CI, and the
 * decision has to be made out loud (AUDIT_2026-09-15.md, Phase 6).
 */
export const BACKUP_TABLES = [
  'workspaces',
  'profiles',
  'memberships',
  'app_settings',
  'agreements',
  'agreement_rates',
  'agreement_pauses',
  'billing_periods',
  'payment_methods',
  'payments',
  'payment_allocations',
  'weekly_reports',
  'weekly_report_blocks',
  'weekly_report_versions',
  'weekly_report_version_blocks',
  'attachments',
  'attachment_versions',
  'attachment_links',
  'accounts',
  'income_sources',
  'expense_categories',
  'finance_transactions',
  'finance_entries',
  'funding_lots',
  'source_allocations',
  'recurring_income_rules',
  'income_expectations',
  'monthly_closures',
  'monthly_closure_events',
  'comments',
  'reactions',
  'notifications',
  'audit_events',
  'payment_confirmation_requests',
  'payment_confirmation_request_lines',
  'payment_confirmations',
  'day_cancellations',
  'day_cancellation_lines',
  'payment_notices',
] as const;


/**
 * Tables that older backups carry and the V1 schema no longer has (0052
 * dropped the dormant invitation and payment-proposal surface). `pnpm
 * restore` skips them when they hold no rows — every backup ever taken of
 * this installation has none — and refuses the restore when they do, so a
 * row is never silently lost.
 */
export const RETIRED_TABLES = ['invitations', 'payment_proposals'] as const;

/** What `pnpm restore` does with the retired tables a backup carries: skip the empty ones, refuse on rows. */
export function retiredInBackup(
  tables: readonly string[],
  data: Record<string, unknown[]>,
  presentInTarget: ReadonlySet<string>,
): { skipped: string[]; blocked: Array<{ table: string; rows: number }> } {
  const skipped: string[] = [];
  const blocked: Array<{ table: string; rows: number }> = [];
  for (const table of tables) {
    if (presentInTarget.has(table) || !(RETIRED_TABLES as readonly string[]).includes(table)) continue;
    const rows = data[table]?.length ?? 0;
    if (rows > 0) blocked.push({ table, rows });
    else skipped.push(table);
  }
  return { skipped, blocked };
}

/** Operational or cache tables the ZIP does not carry, each with its reason. */
export const BACKUP_EXCLUDED: Record<string, string> = {
  schema_migrations: 'the migration ledger describes the schema, not the data; pnpm db:bootstrap recreates it',
  idempotency_keys: 'a 24-hour dedupe cache for in-flight requests; expired by purge_notifications',
  rate_limit_counters: 'sliding-window counters, minutes of state; nothing to restore',
  exports: 'metadata of generated exports; the files are regenerated on request and never stored',
  storage_uploads: 'upload tickets, consumed within minutes; the attachment or signature row is the record',
  job_runs: 'operational history (cron, backup, restore) for /salud; not evidence',
  operational_mode: 'a singleton switch; a restored installation always starts in NORMAL',
  push_subscriptions: 'browser push endpoints, valid only for the device that created them; re-created by opting in again',
  payment_receipt_links:
    'share links for a receipt: a token hash, an expiry and a revocation. Access grants, not the record of a payment — and a link that was meant to lapse must not come back from a restore. The payment itself is in the backup; the OWNER shares it again if they want to',
};
