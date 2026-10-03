/**
 * Development seed (spec §180, §254 — never run against production).
 *
 * Produces a realistic dataset: several weeks, a fully paid week, a partial
 * one, a payment covering two weeks, a refund, Twitch income, expenses funded
 * from different sources, a transfer, a pause, comments and reactions.
 */

import { createHash, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { config } from 'dotenv';
import { migrate } from './db-bootstrap';
import { uploadObject } from './storage-io';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

if (process.env.NODE_ENV === 'production') {
  throw new Error('Seeds never run in production');
}

const OWNER_EMAIL = 'owner@local.test';
const CLIENT_EMAIL = 'cliente@local.test';
const OWNER_USERNAME = 'owner';
const CLIENT_USERNAME = 'cliente';
const CLIENT_B_EMAIL = 'clienteb@local.test';
const CLIENT_B_USERNAME = 'clienteb';
const PASSWORD = 'desarrollo-local-2026';

/** A real, minimal PNG (1×1, opaque), salted with `label` in a tEXt chunk so two files differ. */
export function seedPng(label: string): Buffer {
  const crc = (bytes: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(typed));
    return Buffer.concat([length, typed, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  // One scanline: filter 0 + one RGB pixel, stored (uncompressed) deflate block.
  const raw = Buffer.from([0, 0x33, 0x66, 0x99]);
  const adler = (() => {
    let a = 1;
    let b = 0;
    for (const byte of raw) {
      a = (a + byte) % 65521;
      b = (b + a) % 65521;
    }
    return (b << 16) | a;
  })();
  const deflate = Buffer.concat([
    Buffer.from([0x78, 0x01, 0x01, raw.length, 0, (~raw.length) & 0xff, (~raw.length >> 8) & 0xff]),
    raw,
    (() => {
      const buffer = Buffer.alloc(4);
      buffer.writeUInt32BE(adler >>> 0);
      return buffer;
    })(),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from(`Comment\0${label}`, 'latin1')),
    chunk('IDAT', deflate),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Stores real bytes and writes the ticket the application would have written. */
export async function seedUpload(
  client: Client,
  workspaceId: string,
  userId: string,
  purpose: 'ATTACHMENT' | 'SIGNATURE',
  path: string,
  bytes: Buffer,
): Promise<string> {
  await uploadObject(path, bytes, 'image/png');
  const { rows } = await client.query<{ id: string }>(
    `insert into public.storage_uploads (workspace_id, user_id, purpose, storage_path, mime_type, size_bytes, sha256, width, height)
     values ($1, $2, $3::public.upload_purpose, $4, 'image/png', $5, $6, 1, 1) returning id`,
    [workspaceId, userId, purpose, path, bytes.length, createHash('sha256').update(bytes).digest()],
  );
  return rows[0]!.id;
}

async function main() {
  await migrate({ reset: true, quiet: true });

  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
  const client = new Client(databaseConnection(process.env.DATABASE_URL));
  await client.connect();

  const asUser = async (userId: string, run: () => Promise<void>) => {
    await client.query('begin');
    await client.query("select set_config('role', 'authenticated', true)");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ]);
    await run();
    await client.query('commit');
    await client.query('reset role');
  };

  try {
    const ownerId = randomUUID();
    const clientId = randomUUID();

    for (const [id, email] of [
      [ownerId, OWNER_EMAIL],
      [clientId, CLIENT_EMAIL],
    ] as const) {
      await client.query(
        `insert into auth.users (id, email, encrypted_password)
         values ($1, $2, crypt($3, gen_salt('bf')))`,
        [id, email, PASSWORD],
      );
    }

    const setup = await client.query<{ setup: { workspace_id: string; agreement_id: string } }>(
      'select public.setup_workspace($1, $2, $3, $4, $5::date, $6::bigint, $7) as setup',
      [ownerId, 'Cliente', 'Anotador Pagos', 'Acuerdo mensual', '2026-06-01', 30000, 'Europe/Madrid'],
    );
    const { workspace_id: workspaceId, agreement_id: agreementId } = setup.rows[0]!.setup;

    // Handles are what people sign in with; the seed gives each role its own.
    await client.query(`update public.profiles set username = $2 where id = $1`, [ownerId, OWNER_USERNAME]);
    await client.query(`insert into public.profiles (id, display_name, username) values ($1, 'Álex', $2)`, [
      clientId,
      CLIENT_USERNAME,
    ]);
    await client.query(
      `insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`,
      [workspaceId, clientId],
    );
    await client.query('update public.agreements set client_user_id = $1 where id = $2', [clientId, agreementId]);

    const ids = async (table: string, column: string) => {
      const { rows } = await client.query<{ key: string; id: string }>(
        `select ${column} as key, id from public.${table} where workspace_id = $1`,
        [workspaceId],
      );
      return Object.fromEntries(rows.map((row) => [row.key, row.id]));
    };

    const sources = await ids('income_sources', 'code');
    const categories = await ids('expense_categories', 'name');
    const methods = await ids('payment_methods', 'code');

    let paypal = '';
    let bank = '';
    let cash = '';

    // Tickets are written by the server, never by a signed-in user: issue them
    // here, with full privileges, before the OWNER's block consumes them.
    const receipts = [] as Array<{ name: string; share: boolean; ticket: string }>;
    for (const [name, share] of [
      ['recibo-compartido.png', true],
      ['nota-privada.png', false],
    ] as const) {
      const ticket = await seedUpload(client, workspaceId, ownerId, 'ATTACHMENT', `attachments/${workspaceId}/${randomUUID()}/${randomUUID()}.png`, seedPng(name));
      receipts.push({ name, share, ticket });
    }

    await asUser(ownerId, async () => {
      const create = async (name: string, type: string, opening: number) => {
        const { rows } = await client.query<{ id: string }>(
          'select public.create_account($1, $2, $3::public.account_type, $4::bigint, $5::date) as id',
          [workspaceId, name, type, opening, '2026-06-01'],
        );
        return rows[0]!.id;
      };
      paypal = await create('PayPal', 'PAYPAL', 20000);
      bank = await create('Banco', 'BANK', 45000);
      cash = await create('Efectivo', 'CASH', 6000);

      // A holiday pause in July.
      await client.query('select public.pause_agreement($1, $2::date, $3::date, $4)', [
        agreementId,
        '2026-07-13',
        '2026-07-26',
        'Vacaciones',
      ]);

      // Weeks up to today, not up to a date that was today when this was
      // written. A fixed horizon stops producing new weeks as time passes, and
      // the browser tests — which record payments against outstanding weeks —
      // then run out of fixture and start failing for reasons that have
      // nothing to do with what they assert.
      await client.query('select public.ensure_billing_periods($1, current_date)', [workspaceId]);

      const periods = await client.query<{ id: string; starts_on: string }>(
        `select id, starts_on::text from public.billing_periods
         where workspace_id = $1 order by starts_on`,
        [workspaceId],
      );

      // Weekly reports: publish the first few.
      for (const period of periods.rows.slice(0, 6)) {
        const report = await client.query<{ id: string }>(
          'select public.ensure_weekly_report($1) as id',
          [period.id],
        );
        const reportId = report.rows[0]!.id;

        await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
          reportId,
          `Tienda y contenido · ${period.starts_on.slice(8, 10)}/${period.starts_on.slice(5, 7)}`,
          JSON.stringify([
            { type: 'HEADING', content: { text: 'Qué he hecho esta semana' } },
            {
              type: 'PARAGRAPH',
              content: {
                text: 'Revisión de la tienda, dos publicaciones nuevas y ajustes de la ficha de producto.',
              },
            },
            { type: 'BULLET_LIST', content: { items: ['Fotos nuevas', 'Descripciones revisadas', 'Envíos al día'] } },
          ]),
        ]);
        await client.query('select public.publish_weekly_report($1, null, null)', [reportId]);
      }

      // A draft with unpublished changes on the most recent week.
      const latest = periods.rows.at(-1)!;
      const draft = await client.query<{ id: string }>('select public.ensure_weekly_report($1) as id', [latest.id]);
      await client.query('select public.save_weekly_report_draft($1, 1, $2, $3::jsonb)', [
        draft.rows[0]!.id,
        'Semana en curso',
        JSON.stringify([{ type: 'PARAGRAPH', content: { text: 'Todavía estoy escribiendo esta semana.' } }]),
      ]);

      // Payments: one exact, one covering two weeks, one partial.
      const pay = async (amount: number, paidAt: string) =>
        client.query('select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, null, null)', [
          agreementId,
          amount,
          paidAt,
          methods.PAYPAL,
          paypal,
        ]);

      await pay(7500, '2026-06-08T09:30:00Z');
      await pay(15000, '2026-06-22T18:05:00Z');
      await pay(5000, '2026-07-06T11:00:00Z');

      const refunded = await client.query<{ result: { payment_id: string } }>(
        `select public.record_payment($1, 7500, '2026-08-03T10:00:00Z'::timestamptz, $2, $3, 'REF-77', null, null, null) as result`,
        [agreementId, methods.PAYPAL, paypal],
      );
      await client.query('select public.record_refund($1, 2500::bigint, $2::timestamptz, $3, null)', [
        refunded.rows[0]!.result.payment_id,
        '2026-08-05T10:00:00Z',
        'Ajuste acordado',
      ]);

      // Money from before the first week (0035/0041): one month total whose
      // payments are not known, one individual payment whose day is not known.
      // The anchor inside the month is the last day at noon, never shown as a day.
      await client.query(
        `select public.import_historical_payment($1, 30000, ('2026-05-31'::date + time '12:00') at time zone 'Europe/Madrid', $2, $3, 'HIST-2026-05-CASH', 'Total de mayo en efectivo; no consta en cuántos pagos llegó.', 'MONTH', true)`,
        [agreementId, methods.CASH, cash],
      );
      await client.query(
        `select public.import_historical_payment($1, 7500, ('2026-04-30'::date + time '12:00') at time zone 'Europe/Madrid', $2, $3, 'HIST-2026-04-PAYPAL-75', 'Un pago de abril; el día no consta.', 'MONTH', false)`,
        [agreementId, methods.PAYPAL, paypal],
      );

      // Two receipts on the first payment: one shared with the CLIENT, one
      // private. Real bytes behind them, registered through an upload ticket
      // exactly as the application does, so `pnpm backup` finds the objects
      // and the recovery drill copies evidence, not only rows (0048).
      const first = await client.query<{ id: string }>(
        `select id from public.payments where agreement_id = $1 and kind = 'PAYMENT' and not historical order by paid_at limit 1`,
        [agreementId],
      );
      for (const { name, share, ticket } of receipts) {
        const registered = await client.query<{ r: { attachment_id: string } }>(
          `select public.register_attachment($1, 'IMAGE'::public.attachment_kind, $2, $3, null) as r`,
          [workspaceId, ticket, name],
        );
        await client.query('select public.link_attachment($1, $2, $3, $4)', [registered.rows[0]!.r.attachment_id, 'PAYMENT', first.rows[0]!.id, share]);
      }

      // Twitch: a recurring rule plus two confirmed months. The rule table is
      // retired from the interface (0038) and read-only for sessions (0052):
      // the seed writes it the way a restore would, with the session's own
      // superuser role, then goes back to being the OWNER.
      await client.query("select set_config('role', session_user, true)");
      await client.query(
        `insert into public.recurring_income_rules (workspace_id, source_id, account_id, day_of_month, expected_amount_minor)
         values ($1, $2, $3, 14, 18000)`,
        [workspaceId, sources.TWITCH, paypal],
      );
      await client.query("select set_config('role', 'authenticated', true)");

      for (const [amount, fee, on] of [
        [18436, 0, '2026-06-14'],
        [21050, 1250, '2026-07-14'],
      ] as const) {
        await client.query(
          'select public.record_income($1, $2, $3, $4::bigint, $5::bigint, $6::date, $7, null, null, null)',
          [workspaceId, paypal, sources.TWITCH, amount, fee, on, 'Pago mensual de Twitch'],
        );
      }

      // Expenses across categories and accounts.
      const expense = async (account: string, category: string, amount: number, on: string, description: string) =>
        client.query('select public.record_expense($1, $2, $3, $4::bigint, $5::date, $6, null, null, null)', [
          workspaceId,
          account,
          category,
          amount,
          on,
          description,
        ]);

      await expense(paypal, categories['Suscripciones']!, 1299, '2026-06-18', 'Almacenamiento en la nube');
      await expense(paypal, categories['Tecnología']!, 8990, '2026-06-27', 'Micrófono');
      await expense(cash, categories['Alimentación']!, 2000, '2026-07-02', 'Compra semanal');
      await expense(bank, categories['Transporte']!, 4550, '2026-07-20', 'Tren');
      await expense(paypal, categories['Ocio']!, 3200, '2026-08-08', 'Cine y cena');

      await client.query('select public.record_transfer($1, $2, $3, $4::bigint, $5::date, $6, null, null)', [
        workspaceId,
        paypal,
        bank,
        10000,
        '2026-08-10',
        'A la cuenta bancaria',
      ]);

      await client.query('select public.close_month($1, $2::date, null)', [workspaceId, '2026-06-01']);
    });

    // The client reads the published week, reacts and comments.
    await asUser(clientId, async () => {
      const version = await client.query<{ version_id: string }>(
        'select version_id from public.client_weekly_publications order by starts_on desc limit 1',
      );
      const versionId = version.rows[0]?.version_id;
      if (!versionId) return;

      await client.query(
        `insert into public.comments (workspace_id, subject_id, author_id, body)
         values ($1, $2, $3, $4)`,
        [workspaceId, versionId, clientId, '¡Genial! Las fotos nuevas se ven mucho mejor.'],
      );
      await client.query(
        `insert into public.reactions (workspace_id, subject_id, user_id, emoji) values ($1, $2, $3, '🔥')`,
        [workspaceId, versionId, clientId],
      );
    });

    // A second CLIENT with an agreement of its own in the same workspace, so a
    // browser can try, as B, every door that belongs to A. The agreement is
    // PAUSED and older than A's, so it adds no weeks to the OWNER's lists and
    // never becomes the dashboard's agreement; B still has money on record.
    const clientBId = randomUUID();
    await client.query(
      `insert into auth.users (id, email, encrypted_password) values ($1, $2, crypt($3, gen_salt('bf')))`,
      [clientBId, CLIENT_B_EMAIL, PASSWORD],
    );
    await client.query(`insert into public.profiles (id, display_name, username) values ($1, 'Bea', $2)`, [clientBId, CLIENT_B_USERNAME]);
    await client.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [workspaceId, clientBId]);
    const agreementB = await client.query<{ id: string }>(
      `insert into public.agreements (workspace_id, client_user_id, name, status, starts_on)
       values ($1, $2, 'Acuerdo B', 'PAUSED', '2026-05-04') returning id`,
      [workspaceId, clientBId],
    );
    await client.query(
      `insert into public.agreement_rates (workspace_id, agreement_id, amount_minor, effective_from) values ($1, $2, 9000, '2026-05-04')`,
      [workspaceId, agreementB.rows[0]!.id],
    );
    await asUser(ownerId, async () => {
      await client.query('select public.record_payment($1, 9000::bigint, $2::timestamptz, $3, $4, null, null, null, null)', [
        agreementB.rows[0]!.id,
        '2026-08-11T10:00:00Z',
        methods.CASH,
        cash,
      ]);
    });

    // The scheduler job, run with no session: as of 0031 it answers to the
    // service role only, because it takes no workspace and checks no caller.
    await client.query('select public.run_notification_jobs()');

    process.stdout.write(
      `✓ Seed ready\n  OWNER  ${OWNER_USERNAME} / ${PASSWORD}  (${OWNER_EMAIL})\n  CLIENT ${CLIENT_USERNAME} / ${PASSWORD}  (${CLIENT_EMAIL})\n  CLIENT B ${CLIENT_B_USERNAME} / ${PASSWORD}  (${CLIENT_B_EMAIL})\n`,
    );
  } finally {
    await client.end();
  }
}

const isDirectRun = process.argv[1]?.endsWith('db-seed.ts');
if (isDirectRun) {
  main().catch((error: unknown) => {
    process.stderr.write(`${(error as Error).stack ?? (error as Error).message}\n`);
    process.exit(1);
  });
}
