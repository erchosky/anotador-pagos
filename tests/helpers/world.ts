/**
 * Builds a realistic workspace for tests: an OWNER, a CLIENT, the default
 * catalogues, an agreement at 75 EUR/week and a PayPal account.
 */

import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { asService, asUser, truncateAll } from './db';

export interface World {
  ownerId: string;
  clientId: string;
  workspaceId: string;
  agreementId: string;
  startsOn: string;
  accounts: { paypal: string; bank: string; cash: string };
  sources: { clientWork: string; twitch: string; other: string; initial: string };
  categories: { food: string; tech: string };
  methods: { paypal: string; cash: string; bankTransfer: string; other: string };
}

export async function createUser(client: PoolClient, email: string): Promise<string> {
  const id = randomUUID();
  await client.query('insert into auth.users (id, email) values ($1, $2)', [id, email]);
  return id;
}

export interface WorldOptions {
  /** Agreement start; defaults to the first of a month well in the past so installments exist. */
  startsOn?: string;
  /** The monthly amount (0054). 30 000 minor → four installments of 7 500. */
  monthlyAmountMinor?: number;
  /** @deprecated alias of `monthlyAmountMinor`, kept so older tests read as before (a "weekly" 7 500 × 4). */
  weeklyAmountMinor?: number;
  withClient?: boolean;
}

export async function setupWorld(options: WorldOptions = {}): Promise<World> {
  await truncateAll();

  const startsOn = options.startsOn ?? '2026-06-01';
  const weekly = options.monthlyAmountMinor ?? (options.weeklyAmountMinor !== undefined ? options.weeklyAmountMinor * 4 : 30000);

  const base = await asService(async (client) => {
    const ownerId = await createUser(client, 'owner@example.test');
    const clientId = await createUser(client, 'client@example.test');

    const { rows } = await client.query<{ setup_workspace: { workspace_id: string; agreement_id: string } }>(
      'select public.setup_workspace($1, $2, $3, $4, $5::date, $6::bigint, $7) as setup_workspace',
      [ownerId, 'Owner', 'Anotador Pagos', 'Acuerdo mensual', startsOn, weekly, 'Europe/Madrid'],
    );

    const setup = rows[0]!.setup_workspace;

    if (options.withClient !== false) {
      await client.query(
        `insert into public.profiles (id, display_name) values ($1, 'Cliente')
         on conflict (id) do nothing`,
        [clientId],
      );
      await client.query(
        `insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`,
        [setup.workspace_id, clientId],
      );
      await client.query('update public.agreements set client_user_id = $1 where id = $2', [
        clientId,
        setup.agreement_id,
      ]);
    }

    return { ownerId, clientId, workspaceId: setup.workspace_id, agreementId: setup.agreement_id };
  });

  const catalogues = await asService(async (client) => {
    const sources = await client.query<{ code: string; id: string }>(
      'select code, id from public.income_sources where workspace_id = $1',
      [base.workspaceId],
    );
    const categories = await client.query<{ name: string; id: string }>(
      'select name, id from public.expense_categories where workspace_id = $1',
      [base.workspaceId],
    );
    const methods = await client.query<{ code: string; id: string }>(
      'select code, id from public.payment_methods where workspace_id = $1',
      [base.workspaceId],
    );

    const byCode = (rows: { code: string; id: string }[], code: string) =>
      rows.find((row) => row.code === code)!.id;
    const byName = (rows: { name: string; id: string }[], name: string) =>
      rows.find((row) => row.name === name)!.id;

    return {
      sources: {
        clientWork: byCode(sources.rows, 'CLIENT_WORK'),
        twitch: byCode(sources.rows, 'TWITCH'),
        other: byCode(sources.rows, 'OTHER'),
        initial: byCode(sources.rows, 'INITIAL'),
      },
      categories: {
        food: byName(categories.rows, 'Alimentación'),
        tech: byName(categories.rows, 'Tecnología'),
      },
      methods: {
        paypal: byCode(methods.rows, 'PAYPAL'),
        cash: byCode(methods.rows, 'CASH'),
        bankTransfer: byCode(methods.rows, 'BANK_TRANSFER'),
        other: byCode(methods.rows, 'OTHER'),
      },
    };
  });

  const accounts = await asUser(base.ownerId, async (client) => {
    const paypal = await client.query<{ create_account: string }>(
      'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as create_account',
      [base.workspaceId, 'PayPal', 'PAYPAL', 0, startsOn],
    );
    const bank = await client.query<{ create_account: string }>(
      'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as create_account',
      [base.workspaceId, 'Banco', 'BANK', 0, startsOn],
    );
    // A cash account, because "Efectivo" now has to land somewhere that is
    // actually cash (0030).
    const cash = await client.query<{ create_account: string }>(
      'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as create_account',
      [base.workspaceId, 'Efectivo', 'CASH', 0, startsOn],
    );
    return {
      paypal: paypal.rows[0]!.create_account,
      bank: bank.rows[0]!.create_account,
      cash: cash.rows[0]!.create_account,
    };
  });

  return { ...base, startsOn, accounts, ...catalogues };
}

/** Generates the weekly periods up to a given date, as the OWNER. */
export async function ensurePeriods(world: World, today: string): Promise<number> {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ ensure_billing_periods: number }>(
      'select public.ensure_billing_periods($1, $2::date) as ensure_billing_periods',
      [world.workspaceId, today],
    );
    return rows[0]!.ensure_billing_periods;
  });
}

export async function listPeriods(world: World) {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query(
      `select billing_period_id, starts_on::text, ends_on::text, month_key::text,
              amount_due_minor, allocated_minor, outstanding_minor, status
       from public.billing_period_balances
       where workspace_id = $1
       order by starts_on`,
      [world.workspaceId],
    );
    return rows;
  });
}

export async function accountBalance(world: World, accountId: string): Promise<number> {
  return asUser(world.ownerId, async (client) => {
    const { rows } = await client.query<{ balance_minor: string }>(
      'select balance_minor from public.account_balances where account_id = $1',
      [accountId],
    );
    return Number(rows[0]?.balance_minor ?? 0);
  });
}
