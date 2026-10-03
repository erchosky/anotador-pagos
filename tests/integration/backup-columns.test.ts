import { beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser } from '../helpers/db';
import { signatureTicket } from '../helpers/storage';
import { ensurePeriods, listPeriods, setupWorld, type World } from '../helpers/world';
import type { Session } from '../../src/shared/auth/types';
import { BACKUP_TABLES } from '../../src/modules/exports/backup-tables';

/**
 * The OWNER's ZIP carries every column of every table it lists, except the
 * ones named as omitted. A column list written by hand goes stale with the
 * next migration: the first backups after 0054 lost the signed extra that
 * way. Here the rows the backup writes are held to the catalogue.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
process.env.STORAGE_PROVIDER = 'filesystem';

const { backupTableRows, BACKUP_OMITTED_COLUMNS, serializeBackupRow } = await import('../../src/modules/exports/backup');

function ownerSession(world: World): Session {
  return { userId: world.ownerId, username: 'owner', displayName: 'Owner', role: 'OWNER', workspaceId: world.workspaceId, timezone: 'Europe/Madrid', unreadCount: 0, mode: 'NORMAL' };
}

describe('backup columns', () => {
  let world: World;

  beforeAll(async () => {
    world = await setupWorld({ startsOn: '2026-06-01' });
    await ensurePeriods(world, '2026-06-20');
    const week = (await listPeriods(world))[0]!.billing_period_id as string;
    const paymentId = await asUser(world.ownerId, async (c) => {
      const { rows } = await c.query<{ r: { payment_id: string } }>(
        'select public.record_payment($1, 7500::bigint, $2::timestamptz, $3, $4, null, null, $5::jsonb, null) as r',
        [world.agreementId, '2026-06-10T10:00:00Z', world.methods.paypal, world.accounts.paypal, JSON.stringify([{ billing_period_id: week, amount_minor: 7500 }])],
      );
      return rows[0]!.r.payment_id;
    });
    await asUser(world.ownerId, (c) => c.query('select public.request_payment_confirmation($1, null, $2, 14)', [paymentId, 'y'.repeat(40)]));
    const signature = await signatureTicket(world, world.clientId);
    await asUser(world.clientId, (c) => c.query('select public.confirm_payment_request($1, $2, 1000)', ['y'.repeat(40), signature.ticketId]));
  });

  it('writes every catalogue column of every table with rows, minus the ones named as omitted', async () => {
    const { rows: catalogue } = await asService((c) =>
      c.query<{ table_name: string; column_name: string }>(
        `select table_name, column_name from information_schema.columns
          where table_schema = 'public' and table_name = any($1) order by 1, 2`,
        [[...BACKUP_TABLES]],
      ),
    );
    const expectedColumns = new Map<string, string[]>();
    for (const row of catalogue) (expectedColumns.get(row.table_name) ?? expectedColumns.set(row.table_name, []).get(row.table_name)!).push(row.column_name);

    const withRows: string[] = [];
    for (const table of BACKUP_TABLES) {
      const rows = await backupTableRows(ownerSession(world), table);
      if (rows.length === 0) continue;
      withRows.push(table);
      const omitted = (BACKUP_OMITTED_COLUMNS as Record<string, readonly string[] | undefined>)[table] ?? [];
      const expected = expectedColumns.get(table)!.filter((column) => !omitted.includes(column)).sort();
      expect(Object.keys(rows[0]!).sort(), table).toEqual(expected);
      for (const column of omitted) expect(rows[0]!, `${table}.${column} must never leave the database`).not.toHaveProperty(column);
    }

    // The evidence tables must be exercised, or the check above proves nothing about them.
    expect(withRows).toEqual(expect.arrayContaining(['payments', 'payment_confirmation_requests', 'payment_confirmation_request_lines', 'payment_confirmations']));
  });

  it('carries the signed extra and writes byte columns as hex', async () => {
    const [confirmation] = await backupTableRows(ownerSession(world), 'payment_confirmations');
    expect(confirmation).toMatchObject({ base_amount_minor: '7500', extra_minor: '1000', total_minor: '8500' });
    expect(confirmation!['signature_sha256']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('serialises a row without touching plain values', () => {
    expect(serializeBackupRow('payments', { id: 'x', amount: 5, hash: Buffer.from([0xde, 0xad]), when: null })).toEqual({ id: 'x', amount: 5, hash: 'dead', when: null });
    expect(serializeBackupRow('payment_confirmation_requests', { id: 'x', token_hash: Buffer.from([1]) })).toEqual({ id: 'x' });
  });
});
