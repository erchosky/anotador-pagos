import { describe, expect, it } from 'vitest';
import { asService } from '../helpers/db';
import { BACKUP_EXCLUDED, BACKUP_TABLES } from '../../src/modules/exports/backup-tables';

/**
 * PUBLIC_TABLES = BACKUP_INCLUDED + BACKUP_EXCLUDED_WITH_REASON (Phase 6).
 *
 * A migration that adds a table fails here until somebody decides whether the
 * OWNER's ZIP carries it, and writes the reason down if it does not.
 */
describe('backup coverage', () => {
  it('accounts for every table in public', async () => {
    const { rows } = await asService((client) =>
      client.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public' order by 1"),
    );
    const actual = rows.map((row) => row.tablename).sort();
    const decided = [...BACKUP_TABLES, ...Object.keys(BACKUP_EXCLUDED)].sort();

    const undecided = actual.filter((table) => !decided.includes(table));
    const phantom = decided.filter((table) => !actual.includes(table));
    expect(undecided, 'tables with no backup decision').toEqual([]);
    expect(phantom, 'backup lists a table that does not exist').toEqual([]);
  });

  it('never lists a table twice, and never excludes an included one', () => {
    const included = new Set<string>(BACKUP_TABLES);
    expect(included.size).toBe(BACKUP_TABLES.length);
    for (const table of Object.keys(BACKUP_EXCLUDED)) expect(included.has(table)).toBe(false);
  });

  it('keeps the evidence tables', () => {
    for (const table of [
      'payment_confirmations',
      'payment_confirmation_requests',
      'payment_confirmation_request_lines',
      'payments',
      'payment_allocations',
      'agreement_rates',
      'attachments',
      'attachment_versions',
      'attachment_links',
      'weekly_report_versions',
      'audit_events',
    ]) {
      expect(BACKUP_TABLES).toContain(table);
    }
  });
});
