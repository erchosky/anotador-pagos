/**
 * Creates one of the two accounts this app has (spec §132, §135).
 *
 * There is no public sign-up and no invitation flow in V1: the OWNER and the
 * CLIENT are created here, by whoever runs the server.
 *
 *   pnpm account:create --role owner  --email tu@correo.com     --username chosky --password '…' --name 'Nombre'
 *   pnpm account:create --role client --email cliente@correo.com --username cliente   --password '…' --name 'Cliente'
 *
 * People sign in with the username, never with the email, so it is required.
 *
 * Creating the OWNER also creates the workspace, the catalogues and the
 * agreement; extra options for that first run:
 *   --starts-on 2026-10-01   first day to bill (the 1st of a month; defaults to the next one)
 *   --monthly 300            monthly fee in euros, paid in four installments (0054)
 *   --workspace 'Anotador Pagos'
 *   --agreement 'Acuerdo mensual'
 *   --timezone 'Europe/Madrid'
 *
 * Before a restore, the destination needs the identities and nothing else —
 * the backup brings the workspace, the memberships and the agreement with it:
 *   pnpm account:create --role owner --email … --password … --accounts-only
 */

import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { config } from 'dotenv';
import { normalizeUsername, USERNAME_HINT } from '../src/shared/auth/username';
import { parseMoneyInput } from '../src/shared/money/money';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** Creates the auth user, through Supabase in production or directly in dev. */
async function createAuthUser(client: Client, email: string, password: string): Promise<string> {
  if (process.env.AUTH_PROVIDER === 'local') {
    const userId = randomUUID();
    await client.query(
      `insert into auth.users (id, email, encrypted_password)
       values ($1, $2, crypt($3, gen_salt('bf')))`,
      [userId, email.toLowerCase(), password],
    );
    return userId;
  }

  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  }

  const admin = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw error ?? new Error('Could not create the auth user');
  return data.user.id;
}

async function main() {
  const role = (arg('role') ?? 'owner').toLowerCase();
  const email = arg('email');
  const password = arg('password');

  if (role !== 'owner' && role !== 'client') {
    throw new Error("--role must be either 'owner' or 'client'");
  }
  const username = normalizeUsername(arg('username'));

  if (!email || !password || !username) {
    throw new Error(
      'Usage: pnpm account:create --role <owner|client> --email <email> --username <handle> --password <password> [--name <name>]\n' +
        `  --username: ${USERNAME_HINT}`,
    );
  }
  if (password.length < 12) {
    throw new Error('Choose a password of at least 12 characters');
  }

  const name = arg('name') ?? (role === 'owner' ? 'Owner' : 'Cliente');
  const accountsOnly = process.argv.includes('--accounts-only');
  // The agreement has been monthly since 0054; a weekly figure would be
  // stored as the month's rate and bill a quarter of what was meant.
  if (arg('weekly') !== undefined) {
    throw new Error('--weekly ya no existe: la tarifa es mensual desde 0054. Usa --monthly <euros al mes>.');
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
  const client = new Client(databaseConnection(process.env.DATABASE_URL));
  await client.connect();

  try {
    // The identity and nothing more. `pnpm restore` supplies the workspace,
    // the membership and the agreement from the backup, and refuses to run
    // against a database that already has them (RECOVERY.md §3).
    if (accountsOnly) {
      const userId = await createAuthUser(client, email, password);
      await client.query('insert into public.profiles (id, display_name, username) values ($1, $2, $3)', [
        userId,
        name,
        username,
      ]);
      process.stdout.write(
        `✓ ${role === 'owner' ? 'OWNER' : 'CLIENTE'} creado, sin espacio de trabajo\n` +
          `  usuario: ${userId}\n  Restaura la copia con pnpm restore para traer el resto.\n`,
      );
      return;
    }

    if (role === 'owner') {
      const userId = await createAuthUser(client, email, password);

      const { rows } = await client.query<{
        setup: { workspace_id: string; agreement_id: string; starts_on: string };
      }>('select public.setup_workspace($1, $2, $3, $4, $5::date, $6::bigint, $7) as setup', [
        userId,
        name,
        arg('workspace') ?? 'Anotador Pagos',
        arg('agreement') ?? 'Acuerdo mensual',
        arg('starts-on') ?? null,
        // The canonical parser: `300`, `300,50` and `300.50` all mean 30050 minor units.
        parseMoneyInput(arg('monthly') ?? '300'),
        arg('timezone') ?? 'Europe/Madrid',
      ]);
      await client.query('update public.profiles set username = $2 where id = $1', [userId, username]);

      process.stdout.write(
        `✓ OWNER creado\n  usuario:   ${username} (${userId})\n  espacio:   ${rows[0]!.setup.workspace_id}\n` +
          `  acuerdo:   ${rows[0]!.setup.agreement_id}\n  empieza:   ${rows[0]!.setup.starts_on}\n`,
      );
      return;
    }

    // The CLIENT joins the workspace the OWNER already created.
    const workspace = await client.query<{ id: string }>('select id from public.workspaces limit 1');
    if (workspace.rows.length === 0) {
      throw new Error('There is no workspace yet. Create the OWNER first.');
    }
    const workspaceId = workspace.rows[0]!.id;

    const existing = await client.query(
      `select 1 from public.memberships where workspace_id = $1 and role = 'CLIENT' and status = 'ACTIVE'`,
      [workspaceId],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      throw new Error('This workspace already has an active CLIENT. Revoke it before creating another.');
    }

    const userId = await createAuthUser(client, email, password);

    await client.query('begin');
    try {
      await client.query('insert into public.profiles (id, display_name, username) values ($1, $2, $3)', [
        userId,
        name,
        username,
      ]);
      await client.query(
        `insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`,
        [workspaceId, userId],
      );
      await client.query(
        'update public.agreements set client_user_id = $1 where workspace_id = $2 and client_user_id is null',
        [userId, workspaceId],
      );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }

    process.stdout.write(`✓ CLIENTE creado\n  usuario: ${username} (${userId})\n  espacio: ${workspaceId}\n`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
});
