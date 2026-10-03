/**
 * Imports payments received before this installation's first billing period.
 *
 *   pnpm tsx scripts/import-history.ts ./imports/historial.json
 *   pnpm tsx scripts/import-history.ts ./imports/historial.json --dry-run
 *
 * The file names a workspace by its OWNER's username, an agreement by its
 * CLIENT's username, and a list of payments. Nothing about any particular
 * person lives in this script: see `scripts/history.example.json`.
 *
 * Each payment carries a stable `reference`, which is what makes a re-run a
 * no-op: `import_historical_payment` derives its idempotency key from it, so
 * the same reference with the same figures returns the existing row and the
 * same reference with different figures is refused as a mismatch. Before
 * writing anything the script lists, per payment, whether it already exists,
 * matches, differs or is new — and stops on any discrepancy.
 *
 * A payment may name a `date` (YYYY-MM-DD) or only a `month` (YYYY-MM). With
 * only a month, the row is stored with `date_precision = 'MONTH'`: its
 * `paid_at` is an anchor on the month's last day at noon in the workspace's
 * timezone, used for sorting and for the month figures, and the screens show
 * "Julio de 2026", never that day. `monthTotal: true` says the amount is the
 * month's total by that method and the number of individual payments is not
 * known — the row then documents exactly that, no more.
 *
 * Reconciliation before writing, per payment:
 *   YA EXISTE        same agreement, amount, method, account, date (day, or
 *                    month when that is the precision), precision, status
 *                    RECORDED, historical — nothing to do
 *   EXISTE PARCIAL   same money, but imported before 0041 without the date
 *                    precision or the month-total flag — completed through
 *                    `set_historical_payment_precision`, audited
 *   DISCREPANCIA     same reference, different money or date — stop, nothing
 *                    is written
 *   NO EXISTE        imported
 *
 * Money goes through the same function the application uses: ledger, funding
 * lot and audit event included. Historical payments never cover a week and
 * never count as credit (`payments.historical`).
 */

import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { config } from 'dotenv';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });
config({ path: '.env', quiet: true });

interface HistoryPayment {
  reference: string;
  amountMinor: number;
  method: string;
  /** Account name; defaults to the first active account matching the method's kind. */
  account?: string;
  date?: string;
  month?: string;
  /** The amount is the month's total by this method; how many payments made it up is unknown. */
  monthTotal?: boolean;
  notes?: string;
}

interface HistoryFile {
  ownerUsername: string;
  clientUsername: string;
  payments: HistoryPayment[];
}

interface Resolved {
  ownerId: string;
  workspaceId: string;
  timezone: string;
  agreementId: string;
  methods: Map<string, { id: string; accountType: string | null; name: string }>;
  accounts: Array<{ id: string; name: string; type: string }>;
}

function lastDayOfMonth(month: string): string {
  const [year, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

/** Noon on that day in the workspace's timezone, as an ISO instant. */
async function noonInZone(client: Client, day: string, timezone: string): Promise<string> {
  const { rows } = await client.query<{ at: string }>(`select (($1::date + time '12:00') at time zone $2)::timestamptz::text as at`, [
    day,
    timezone,
  ]);
  return rows[0]!.at;
}

async function resolve(client: Client, file: HistoryFile): Promise<Resolved> {
  const owner = await client.query<{ user_id: string; workspace_id: string; timezone: string }>(
    `select m.user_id, m.workspace_id, w.timezone
     from public.profiles p
     join public.memberships m on m.user_id = p.id and m.role = 'OWNER' and m.status = 'ACTIVE'
     join public.workspaces w on w.id = m.workspace_id
     where p.username = $1`,
    [file.ownerUsername],
  );
  if (owner.rows.length !== 1) throw new Error(`No hay exactamente un OWNER activo con usuario «${file.ownerUsername}»`);
  const { user_id: ownerId, workspace_id: workspaceId, timezone } = owner.rows[0]!;

  const agreement = await client.query<{ id: string }>(
    `select a.id from public.agreements a
     join public.profiles p on p.id = a.client_user_id
     where a.workspace_id = $1 and p.username = $2
     order by a.starts_on desc limit 1`,
    [workspaceId, file.clientUsername],
  );
  if (agreement.rows.length !== 1) throw new Error(`No hay un acuerdo con el cliente «${file.clientUsername}» en ese espacio`);

  const methods = await client.query<{ id: string; code: string; name: string; account_type: string | null }>(
    'select id, code, name, account_type::text as account_type from public.payment_methods where workspace_id = $1',
    [workspaceId],
  );
  const accounts = await client.query<{ id: string; name: string; type: string }>(
    'select id, name, type::text as type from public.accounts where workspace_id = $1 and archived_at is null order by sort_order, name',
    [workspaceId],
  );

  return {
    ownerId,
    workspaceId,
    timezone,
    agreementId: agreement.rows[0]!.id,
    methods: new Map(methods.rows.map((row) => [row.code, { id: row.id, accountType: row.account_type, name: row.name }])),
    accounts: accounts.rows,
  };
}

type Classification = 'YA EXISTE' | 'EXISTE PARCIAL' | 'DISCREPANCIA' | 'NO EXISTE';

interface Planned {
  payment: HistoryPayment;
  methodId: string;
  accountId: string;
  paidAt: string;
  precision: 'DAY' | 'MONTH';
  monthTotal: boolean;
  notes: string;
}

/**
 * Every field that makes the record what it is, compared in the database so
 * the date lands in the workspace's timezone exactly as the app reads it.
 */
async function classify(
  client: Client,
  resolved: Resolved,
  plan: Planned,
  fileReferences: string[],
): Promise<{ kind: Classification; detail: string; id?: string }> {
  const existing = await client.query<{
    id: string;
    agreement_id: string;
    amount_minor: string;
    payment_method_id: string | null;
    destination_account_id: string | null;
    status: string;
    historical: boolean;
    date_precision: string;
    month_total: boolean;
    stored_day: string;
    wanted_day: string;
  }>(
    `select p.id, p.agreement_id, p.amount_minor::text, p.payment_method_id, p.destination_account_id,
            p.status::text as status, p.historical, p.date_precision, p.month_total,
            to_char(p.paid_at at time zone $3, 'YYYY-MM-DD') as stored_day,
            to_char($4::timestamptz at time zone $3, 'YYYY-MM-DD') as wanted_day
     from public.payments p
     where p.workspace_id = $1 and p.reference = $2 and p.kind = 'PAYMENT'`,
    [resolved.workspaceId, plan.payment.reference, resolved.timezone, plan.paidAt],
  );
  if (existing.rows.length === 0) {
    // New reference, same money as a historical row already there: most
    // likely the same payment renamed. Not imported twice by default; the
    // operator resolves it (keep the old reference, or void the old row).
    const twin = await client.query<{ reference: string; month_total: boolean }>(
      `select p.reference, p.month_total
         from public.payments p
        where p.workspace_id = $1 and p.agreement_id = $2 and p.kind = 'PAYMENT' and p.status = 'RECORDED' and p.historical
          and p.payment_method_id = $3 and p.destination_account_id = $4
          and p.reference <> all($6::text[])
          and (
            (p.month_total and $7)
            or (p.amount_minor = $5 and p.date_precision = $8
                and to_char(p.paid_at at time zone $9, $10) = to_char($11::timestamptz at time zone $9, $10))
          )
        limit 1`,
      [
        resolved.workspaceId,
        resolved.agreementId,
        plan.methodId,
        plan.accountId,
        plan.payment.amountMinor,
        fileReferences,
        plan.monthTotal,
        plan.precision,
        resolved.timezone,
        plan.precision === 'DAY' ? 'YYYY-MM-DD' : 'YYYY-MM',
        plan.paidAt,
      ],
    );
    if (twin.rows.length > 0) {
      const t = twin.rows[0]!;
      return {
        kind: 'DISCREPANCIA',
        detail: t.month_total
          ? `ya hay un total de ese mes por este método con la referencia ${t.reference}`
          : `el mismo importe, método y ${plan.precision === 'DAY' ? 'día' : 'mes'} ya está registrado con la referencia ${t.reference}`,
      };
    }
    return { kind: 'NO EXISTE', detail: '' };
  }
  if (existing.rows.length > 1) return { kind: 'DISCREPANCIA', detail: `${existing.rows.length} pagos con la misma referencia` };
  const row = existing.rows[0]!;

  const problems: string[] = [];
  if (row.agreement_id !== resolved.agreementId) problems.push('otro acuerdo');
  if (Number(row.amount_minor) !== plan.payment.amountMinor) problems.push(`importe ${Number(row.amount_minor) / 100} €`);
  if (row.payment_method_id !== plan.methodId) problems.push('otro método');
  if (row.destination_account_id !== plan.accountId) problems.push('otra cuenta');
  if (row.status !== 'RECORDED') problems.push(row.status.toLowerCase());
  if (!row.historical) problems.push('no es histórico');
  const sameDate = plan.precision === 'DAY' ? row.stored_day === row.wanted_day : row.stored_day.slice(0, 7) === row.wanted_day.slice(0, 7);
  if (!sameDate) problems.push(`fecha ${row.stored_day}`);
  if (problems.length > 0) return { kind: 'DISCREPANCIA', detail: `en base de datos: ${problems.join(', ')}`, id: row.id };

  const sameMetadata = row.date_precision === plan.precision && row.month_total === plan.monthTotal;
  if (sameMetadata) return { kind: 'YA EXISTE', detail: row.id, id: row.id };
  // Completing metadata is safe only in the honest direction: a row that
  // claimed a day may be told it only knew the month; a row that only knew the
  // month can never be told its anchor was a real day.
  if (row.date_precision === 'MONTH' && plan.precision === 'DAY') {
    return { kind: 'DISCREPANCIA', detail: `en base de datos: precisión MONTH; el archivo da un día (${plan.paidAt.slice(0, 10)}) que no consta`, id: row.id };
  }
  if (row.month_total && !plan.monthTotal) {
    return { kind: 'DISCREPANCIA', detail: 'en base de datos: total del mes; el archivo lo presenta como un pago concreto', id: row.id };
  }
  return { kind: 'EXISTE PARCIAL', detail: `sin precisión de fecha (${row.date_precision}${row.month_total ? ', total' : ''} → ${plan.precision}${plan.monthTotal ? ', total' : ''})`, id: row.id };
}

async function asOwner(client: Client, ownerId: string): Promise<void> {
  await client.query('begin');
  await client.query("select set_config('role', 'authenticated', true)");
  await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: ownerId, role: 'authenticated' })]);
}

async function main() {
  const [, , path, ...flags] = process.argv;
  if (!path) {
    process.stderr.write('Uso: pnpm tsx scripts/import-history.ts <archivo.json> [--dry-run]\n');
    process.exit(2);
  }
  const dryRun = flags.includes('--dry-run');
  const file = JSON.parse(readFileSync(path, 'utf8')) as HistoryFile;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL no está definida');

  const client = new Client(databaseConnection(process.env.DATABASE_URL));
  await client.connect();

  try {
    const resolved = await resolve(client, file);
    process.stdout.write(`Espacio ${resolved.workspaceId} · acuerdo ${resolved.agreementId} · zona ${resolved.timezone}\n\n`);

    const seen = new Set<string>();
    const plan: Array<Planned & { classification: Classification; detail: string; id?: string }> = [];
    for (const payment of file.payments) {
      if (seen.has(payment.reference)) throw new Error(`${payment.reference}: referencia repetida en el archivo`);
      seen.add(payment.reference);
      if (!Number.isInteger(payment.amountMinor) || payment.amountMinor <= 0) throw new Error(`${payment.reference}: importe inválido`);
      const method = resolved.methods.get(payment.method);
      if (!method) throw new Error(`${payment.reference}: método «${payment.method}» no existe en el espacio`);
      const account =
        (payment.account ? resolved.accounts.find((a) => a.name === payment.account) : undefined) ??
        resolved.accounts.find((a) => method.accountType === null || a.type === method.accountType);
      if (!account) throw new Error(`${payment.reference}: no hay cuenta para el método «${payment.method}»`);
      if (!payment.date && !payment.month) throw new Error(`${payment.reference}: indica date o month`);
      if (payment.date && payment.month) throw new Error(`${payment.reference}: indica date o month, no ambos`);
      if (payment.monthTotal && payment.date) throw new Error(`${payment.reference}: un total del mes no lleva día`);
      const precision: 'DAY' | 'MONTH' = payment.date ? 'DAY' : 'MONTH';
      const monthTotal = payment.monthTotal === true;
      const day = payment.date ?? lastDayOfMonth(payment.month!);
      const paidAt = await noonInZone(client, day, resolved.timezone);
      const notes = [
        payment.notes,
        precision === 'DAY'
          ? null
          : monthTotal
            ? `Importado del histórico: total de ${payment.month} por este método; no consta el número de pagos ni los días.`
            : `Importado del histórico: el día exacto no consta; el pago corresponde a ${payment.month}.`,
      ]
        .filter(Boolean)
        .join(' ');
      const planned: Planned = { payment, methodId: method.id, accountId: account.id, paidAt, precision, monthTotal, notes };
      const { kind, detail, id } = await classify(client, resolved, planned, file.payments.map((entry) => entry.reference));
      plan.push({ ...planned, classification: kind, detail, id });
    }

    for (const entry of plan) {
      const when = entry.precision === 'DAY' ? entry.paidAt.slice(0, 10) : `${entry.payment.month}   `;
      process.stdout.write(
        `${entry.classification.padEnd(15)} ${entry.payment.reference.padEnd(24)} ${(entry.payment.amountMinor / 100).toFixed(2).padStart(9)} €  ${entry.payment.method.padEnd(14)} ${when} ${entry.monthTotal ? 'total mes ' : '          '}${entry.detail}\n`,
      );
    }

    if (plan.some((entry) => entry.classification === 'DISCREPANCIA')) {
      throw new Error('Hay discrepancias con lo ya registrado. No se ha escrito nada.');
    }

    const pending = plan.filter((entry) => entry.classification === 'NO EXISTE');
    const partial = plan.filter((entry) => entry.classification === 'EXISTE PARCIAL');
    if (dryRun || (pending.length === 0 && partial.length === 0)) {
      process.stdout.write(
        `\n${dryRun ? 'Simulación' : 'Nada que importar'}: ${pending.length} pago(s) nuevos, ${partial.length} por completar.\n`,
      );
      return;
    }

    // As the OWNER, so the function's own permission check and audit attribution hold.
    await asOwner(client, resolved.ownerId);
    for (const entry of partial) {
      await client.query('select public.set_historical_payment_precision($1, $2, $3)', [entry.id, entry.precision, entry.monthTotal]);
      process.stdout.write(`completado     ${entry.payment.reference} → ${entry.id} (${entry.precision}${entry.monthTotal ? ', total del mes' : ''})\n`);
    }
    for (const entry of pending) {
      const { rows } = await client.query<{ r: { payment_id: string } }>(
        'select public.import_historical_payment($1, $2::bigint, $3::timestamptz, $4, $5, $6, $7, $8, $9) as r',
        [
          resolved.agreementId,
          entry.payment.amountMinor,
          entry.paidAt,
          entry.methodId,
          entry.accountId,
          entry.payment.reference,
          entry.notes,
          entry.precision,
          entry.monthTotal,
        ],
      );
      process.stdout.write(`importado      ${entry.payment.reference} → ${rows[0]!.r.payment_id}\n`);
    }
    await client.query('commit');

    // What the OWNER will see, from the same function the app uses.
    await asOwner(client, resolved.ownerId);
    const months = [...new Set(plan.map((entry) => entry.paidAt.slice(0, 7)))].sort();
    for (const month of months) {
      const { rows } = await client.query<{ r: { gross_received_minor: number; received_by_method: Record<string, number> } }>(
        'select public.month_summary($1, $2::date) as r',
        [resolved.workspaceId, `${month}-01`],
      );
      const summary = rows[0]!.r;
      process.stdout.write(
        `\n${month}: recibido ${(summary.gross_received_minor / 100).toFixed(2)} €  ${Object.entries(summary.received_by_method)
          .map(([method, amount]) => `${method} ${(Number(amount) / 100).toFixed(2)} €`)
          .join(' · ')}`,
      );
    }
    await client.query('commit');
    process.stdout.write('\n');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
});
