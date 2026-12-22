/**
 * The golden dataset: one deterministic story told to a database through the
 * same RPCs the application calls, and the financial state it leaves behind,
 * with every identifier removed so two databases can be compared to the cent.
 *
 *   DATABASE_URL=… pnpm tsx scripts/golden-dataset.ts            # writes the story, prints the snapshot
 *   DATABASE_URL=… pnpm tsx scripts/golden-dataset.ts --years 3  # three years of installments (performance runs)
 *   DATABASE_URL=… pnpm tsx scripts/golden-dataset.ts --stable   # without the today-relative section (supabase/schema/golden.lock.json)
 *
 * The story: an agreement of 75 € a week from 2025-06-02 (a Monday) across a
 * year boundary, two DST changes and a five-week month; exact, partial,
 * multi-week and over payments; a refund from credit and a refund that
 * reverses a week; a reallocation; a void; expenses with FIFO funding;
 * transfers between accounts; an account reconciliation; a pause; published
 * weeks with comments; a confirmation that is signed, one that is revoked,
 * one that a refund kills; a refund after a signature; receipts registered
 * through upload tickets; and a closed month with a late payment after it.
 *
 * Nothing here is random: amounts and dates come from the week index, so the
 * canonical schema and a database migrated forward are told exactly the same story.
 */

import { createHash } from 'node:crypto';
import { Client } from 'pg';
import { config } from 'dotenv';
import { databaseConnection } from '../src/shared/database/ssl';

config({ path: '.env.local', quiet: true });

const OWNER = '11111111-1111-4111-8111-111111111111';
const CLIENT = '22222222-2222-4222-8222-222222222222';
const START = '2025-06-02';

interface Ctx {
  client: Client;
  workspace: string;
  agreement: string;
  accounts: Record<string, string>;
  methods: Record<string, string>;
  categories: Record<string, string>;
  sources: Record<string, string>;
}

async function asUser<T>(client: Client, userId: string, run: () => Promise<T>, label = ''): Promise<T> {
  await client.query('begin');
  await client.query(`select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: userId, role: 'authenticated' }),
  ]);
  try {
    const result = await run();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw new Error(`${label} → ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

async function rpc<T = unknown>(ctx: Ctx, userId: string, sql: string, values: unknown[] = []): Promise<T> {
  try {
    return await asUser(ctx.client, userId, async () => (await ctx.client.query<{ r: T }>(sql, values)).rows[0]!.r, sql.trim().slice(0, 60));
  } catch (error) {
    throw new Error(`${sql.trim().slice(0, 80)} → ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function idem(label: string): string {
  return `golden-${label}`.padEnd(8, '0');
}

/** A signature or receipt ticket, written the way the server writes it. */
async function ticket(ctx: Ctx, userId: string, purpose: 'SIGNATURE' | 'ATTACHMENT', label: string): Promise<string> {
  const bytes = Buffer.from(`golden:${label}`);
  const folder = purpose === 'SIGNATURE' ? 'firmas' : 'recibos';
  const { rows } = await ctx.client.query<{ id: string }>(
    `insert into public.storage_uploads (workspace_id, user_id, purpose, storage_path, mime_type, size_bytes, sha256, width, height, expires_at)
     values ($1, $2, $3::public.upload_purpose, $4, 'image/png', $5, $6, 1, 1, now() + interval '1 hour') returning id`,
    [ctx.workspace, userId, purpose, `attachments/${ctx.workspace}/${folder}/${label}.png`, bytes.length, createHash('sha256').update(bytes).digest()],
  );
  return rows[0]!.id;
}

function weekOf(index: number): { starts: string; ends: string; paidAt: string } {
  const start = new Date(`${START}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() + index * 7);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const paid = new Date(end);
  paid.setUTCDate(paid.getUTCDate() + 1); // the Monday after: a week is owed once it ends
  return { starts: start.toISOString().slice(0, 10), ends: end.toISOString().slice(0, 10), paidAt: `${paid.toISOString().slice(0, 10)}T10:00:00Z` };
}

async function setup(client: Client, years: number): Promise<Ctx> {
  for (const [id, email] of [[OWNER, 'golden-owner@example.test'], [CLIENT, 'golden-client@example.test']]) {
    await client.query('insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing', [id, email]);
  }
  const { rows } = await client.query<{ setup: { workspace_id: string; agreement_id: string } }>(
    'select public.setup_workspace($1, $2, $3, $4, $5::date, $6::bigint, $7) as setup',
    [OWNER, 'Owner', 'Golden', 'Acuerdo semanal', START, 7500, 'Europe/Madrid'],
  );
  const { workspace_id: workspace, agreement_id: agreement } = rows[0]!.setup;
  await client.query(`insert into public.profiles (id, display_name) values ($1, 'Cliente') on conflict (id) do nothing`, [CLIENT]);
  await client.query(`insert into public.memberships (workspace_id, user_id, role) values ($1, $2, 'CLIENT')`, [workspace, CLIENT]);
  await client.query('update public.agreements set client_user_id = $1 where id = $2', [CLIENT, agreement]);

  const byKey = async (table: string, key: string) =>
    Object.fromEntries((await client.query<{ k: string; id: string }>(`select ${key} as k, id from public.${table} where workspace_id = $1`, [workspace])).rows.map((r) => [r.k, r.id]));
  const ctx: Ctx = {
    client,
    workspace,
    agreement,
    accounts: {},
    methods: await byKey('payment_methods', 'code'),
    categories: await byKey('expense_categories', 'name'),
    sources: await byKey('income_sources', 'code'),
  };
  // Accounts through the RPC, like the OWNER does; a bank account with an opening balance.
  ctx.accounts['PAYPAL'] = await rpc(ctx, OWNER, `select public.create_account($1, 'PayPal', 'PAYPAL', 0::bigint, $2::date, null, null) as r`, [workspace, START]);
  ctx.accounts['CASH'] = await rpc(ctx, OWNER, `select public.create_account($1, 'Efectivo', 'CASH', 5000::bigint, $2::date, null, null) as r`, [workspace, START]);
  ctx.accounts['BANK'] = await rpc(ctx, OWNER, `select public.create_account($1, 'Banco', 'BANK', 120000::bigint, $2::date, null, null) as r`, [workspace, START]);

  // Enough months for `52 * years` installments (four per month since 0054), plus one spare month.
  const through = new Date(`${START}T00:00:00Z`);
  through.setUTCMonth(through.getUTCMonth() + 13 * years + 1, 1);
  await rpc(ctx, OWNER, 'select public.ensure_billing_periods($1, $2::date) as r', [workspace, through.toISOString().slice(0, 10)]);
  return ctx;
}

async function periods(ctx: Ctx): Promise<Array<{ id: string; starts_on: string }>> {
  const { rows } = await ctx.client.query<{ id: string; starts_on: string }>(
    'select id, starts_on::text as starts_on from public.billing_periods where agreement_id = $1 and voided_at is null order by starts_on',
    [ctx.agreement],
  );
  return rows;
}

const pay = (ctx: Ctx, amount: number, paidAt: string, method: string, plan: Array<{ billing_period_id: string; amount_minor: number }> | null, label: string) =>
  rpc<{ payment_id: string }>(ctx, OWNER, 'select public.record_payment($1, $2::bigint, $3::timestamptz, $4, $5, null, null, $6::jsonb, $7) as r', [
    ctx.agreement,
    amount,
    paidAt,
    ctx.methods[method],
    ctx.accounts[method === 'BANK_TRANSFER' ? 'BANK' : method],
    plan ? JSON.stringify(plan) : null,
    idem(label),
  ]);

export async function tellTheStory(client: Client, years = 1): Promise<Ctx> {
  const ctx = await setup(client, years);
  const weeks = await periods(ctx);
  const w = (i: number) => weeks[i]!.id;
  const plan = (...parts: Array<[number, number]>) => parts.map(([i, amount]) => ({ billing_period_id: w(i), amount_minor: amount }));

  // The bulk: most weeks paid in full the Monday after, alternating methods.
  const total = Math.min(weeks.length, 52 * years);
  for (let i = 0; i < total; i += 1) {
    if ([3, 4, 5, 9, 10, 14, 15, 20, 21, 26, 27, 33, 40, 41, 47].includes(i % 52)) continue; // told below
    await pay(ctx, 7500, weekOf(i).paidAt, ['PAYPAL', 'CASH', 'BANK_TRANSFER'][i % 3]!, plan([i, 7500]), `w${i}`);
  }
  for (let y = 0; y < years; y += 1) {
    const b = y * 52;
    // Partial, then the rest.
    await pay(ctx, 3000, weekOf(b + 3).paidAt, 'PAYPAL', plan([b + 3, 3000]), `p${y}a`);
    await pay(ctx, 4500, weekOf(b + 4).paidAt, 'CASH', plan([b + 3, 4500]), `p${y}b`);
    // One payment for two weeks (4 and 5) plus 25 € of credit.
    const multi = await pay(ctx, 17500, weekOf(b + 5).paidAt, 'BANK_TRANSFER', plan([b + 4, 7500], [b + 5, 7500]), `m${y}`);
    // The credit is refunded (from credit: no week changes).
    await rpc(ctx, OWNER, 'select public.record_refund($1, 2500::bigint, $2::timestamptz, $3, $4) as r', [multi.payment_id, weekOf(b + 6).paidAt, 'Sobrante devuelto', idem(`rc${y}`)]);
    // Overpaid week 9 by manual allocation, then reallocated to cover 10.
    const over = await pay(ctx, 15000, weekOf(b + 9).paidAt, 'PAYPAL', plan([b + 9, 15000]), `o${y}`);
    await rpc(ctx, OWNER, 'select public.reallocate_payment($1, $2::jsonb, $3) as r', [over.payment_id, JSON.stringify(plan([b + 9, 7500], [b + 10, 7500])), 'Reparto corregido']);
    // Week 14 paid, then fully refunded (reverses the week), then paid again in cash.
    const refunded = await pay(ctx, 7500, weekOf(b + 14).paidAt, 'BANK_TRANSFER', plan([b + 14, 7500]), `r${y}a`);
    await rpc(ctx, OWNER, 'select public.record_refund($1, 7500::bigint, $2::timestamptz, $3, $4) as r', [refunded.payment_id, weekOf(b + 15).paidAt, 'Transferencia devuelta', idem(`rr${y}`)]);
    await pay(ctx, 7500, weekOf(b + 15).paidAt, 'CASH', plan([b + 14, 7500]), `r${y}b`);
    // Week 15 paid by mistake and voided, then paid properly.
    const mistaken = await pay(ctx, 7500, weekOf(b + 15).paidAt, 'PAYPAL', plan([b + 15, 7500]), `v${y}a`);
    await rpc(ctx, OWNER, 'select public.void_payment($1, $2, $3) as r', [mistaken.payment_id, 'Duplicado', idem(`vv${y}`)]);
    await pay(ctx, 7500, weekOf(b + 16).paidAt, 'PAYPAL', plan([b + 15, 7500]), `v${y}b`);
    // Weeks 20–21: a pause (no money owed), resumed after.
    const pauseId = await rpc<string>(ctx, OWNER, 'select public.pause_agreement($1, $2::date, $3::date, $4) as r', [ctx.agreement, weekOf(b + 20).starts, weekOf(b + 21).ends, 'Vacaciones']);
    await rpc(ctx, OWNER, 'select public.resume_agreement($1) as r', [pauseId]);
    // Week 26 paid without a plan: automatic oldest-first allocation.
    await pay(ctx, 7500, weekOf(b + 26).paidAt, 'CASH', null, `auto${y}`);
    // Week 27: unallocated credit (the CLIENT paid ahead).
    await pay(ctx, 10000, weekOf(b + 27).paidAt, 'PAYPAL', plan([b + 27, 7500]), `credit${y}`);
    // Week 33: a payment confirmed by the CLIENT, then refunded after the signature.
    const signed = await pay(ctx, 7500, weekOf(b + 33).paidAt, 'BANK_TRANSFER', plan([b + 33, 7500]), `s${y}`);
    const token1 = `golden-signed-${y}-`.padEnd(40, 'x');
    await rpc(ctx, OWNER, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [signed.payment_id, token1]);
    const sig = await ticket(ctx, CLIENT, 'SIGNATURE', `sig-${y}`);
    await rpc(ctx, CLIENT, 'select public.confirm_payment_request($1, $2) as r', [token1, sig]);
    await rpc(ctx, OWNER, 'select public.record_refund($1, 1000::bigint, $2::timestamptz, $3, $4) as r', [signed.payment_id, weekOf(b + 34).paidAt, 'Ajuste tras firma', idem(`rs${y}`)]);
    // Week 40: a request revoked by the OWNER.
    const revoked = await pay(ctx, 7500, weekOf(b + 40).paidAt, 'PAYPAL', plan([b + 40, 7500]), `rv${y}`);
    const token2 = `golden-revoked-${y}-`.padEnd(40, 'x');
    const req = await rpc<{ request_id: string }>(ctx, OWNER, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [revoked.payment_id, token2]);
    await rpc(ctx, OWNER, 'select public.revoke_payment_confirmation($1, $2) as r', [req.request_id, 'Enlace equivocado']);
    // Week 41: a request killed by a refund before anyone signs.
    const killed = await pay(ctx, 7500, weekOf(b + 41).paidAt, 'CASH', plan([b + 41, 7500]), `k${y}`);
    const token3 = `golden-killed-${y}-`.padEnd(40, 'x');
    await rpc(ctx, OWNER, 'select public.request_payment_confirmation($1, null, $2, 14) as r', [killed.payment_id, token3]);
    await rpc(ctx, OWNER, 'select public.record_refund($1, 500::bigint, $2::timestamptz, $3, $4) as r', [killed.payment_id, weekOf(b + 42).paidAt, 'Comisión', idem(`rk${y}`)]);
    // Week 47: a receipt registered through a ticket and linked to the payment.
    const receipted = await pay(ctx, 7500, weekOf(b + 47).paidAt, 'BANK_TRANSFER', plan([b + 47, 7500]), `rec${y}`);
    const upload = await ticket(ctx, OWNER, 'ATTACHMENT', `receipt-${y}`);
    const registered = await rpc<{ attachment_id: string }>(ctx, OWNER, `select public.register_attachment($1, 'IMAGE', $2, 'recibo.png', null) as r`, [ctx.workspace, upload]);
    await rpc(ctx, OWNER, `select public.link_attachment($1, 'PAYMENT', $2, true) as r`, [registered.attachment_id, receipted.payment_id]);

    // The OWNER's own money: expenses funded FIFO, a transfer, a reconciliation, an income.
    for (let m = 0; m < 12; m += 1) {
      const on = new Date(`${START}T00:00:00Z`);
      on.setUTCMonth(on.getUTCMonth() + y * 12 + m, 15);
      const day = on.toISOString().slice(0, 10);
      await rpc(ctx, OWNER, 'select public.record_expense($1, $2, $3, $4::bigint, $5::date, $6, null, null, $7) as r', [
        ctx.workspace, ctx.accounts['BANK'], ctx.categories['Comida'] ?? Object.values(ctx.categories)[0], 4200 + m * 100, day, `Compra ${m + 1}`, idem(`e${y}-${m}`),
      ]);
      if (m % 3 === 0) {
        await rpc(ctx, OWNER, 'select public.record_transfer($1, $2, $3, 20000::bigint, $4::date, $5, null, $6) as r', [ctx.workspace, ctx.accounts['PAYPAL'], ctx.accounts['BANK'], day, 'Retirada PayPal', idem(`t${y}-${m}`)]);
      }
    }
    const recon = new Date(`${START}T00:00:00Z`);
    recon.setUTCMonth(recon.getUTCMonth() + y * 12 + 2, 28);
    await rpc(ctx, OWNER, 'select public.reconcile_account($1, 4800::bigint, $2::date, $3, $4) as r', [ctx.accounts['CASH'], recon.toISOString().slice(0, 10), 'Cuadre de caja', idem(`rec-cash${y}`)]);
    await rpc(ctx, OWNER, 'select public.record_income($1, $2, $3, 15000::bigint, 500::bigint, $4::date, $5, null, null, $6) as r', [
      ctx.workspace, ctx.accounts['PAYPAL'], ctx.sources['TWITCH'] ?? Object.values(ctx.sources)[0], recon.toISOString().slice(0, 10), 'Twitch', idem(`inc${y}`),
    ]);

    // Published weeks with a comment and a reaction; one withdrawn.
    for (const i of [b + 1, b + 2, b + 30]) {
      const report = await rpc<string>(ctx, OWNER, 'select public.ensure_weekly_report($1) as r', [w(i)]);
      await rpc(ctx, OWNER, 'select public.save_weekly_report_draft($1, 1, $2, $3::jsonb) as r', [report, `Semana ${i + 1}`, JSON.stringify([{ type: 'PARAGRAPH', content: { text: `Trabajo de la semana ${i + 1}` } }])]);
      await rpc(ctx, OWNER, 'select public.publish_weekly_report($1, null, $2) as r', [report, idem(`pub${i}`)]);
    }
    const version = (await ctx.client.query<{ id: string }>('select id from public.weekly_report_versions where workspace_id = $1 order by published_at desc limit 1 offset 1', [ctx.workspace])).rows[0]!.id;
    await asUser(ctx.client, CLIENT, () => ctx.client.query(`insert into public.comments (workspace_id, subject_id, author_id, body) values ($1, $2, $3, 'Gracias')`, [ctx.workspace, version, CLIENT]), 'comment');
    await asUser(ctx.client, CLIENT, () => ctx.client.query(`insert into public.reactions (workspace_id, subject_id, user_id, emoji) values ($1, $2, $3, '👍')`, [ctx.workspace, version, CLIENT]), 'reaction');
    const last = (await ctx.client.query<{ id: string }>('select id from public.weekly_report_versions where workspace_id = $1 order by published_at desc limit 1', [ctx.workspace])).rows[0]!.id;
    await rpc(ctx, OWNER, 'select public.withdraw_publication($1, $2) as r', [last, 'Corrección']);

    // The first full month is closed; a late payment for one of its weeks lands afterwards.
    const closeMonth = new Date(`${START}T00:00:00Z`);
    closeMonth.setUTCMonth(closeMonth.getUTCMonth() + y * 12 + 1, 1);
    // Only a month that has ended can be closed; with several years the later ones are in the future.
    if (closeMonth.getTime() < Date.now() - 32 * 24 * 3600 * 1000) {
      await rpc(ctx, OWNER, 'select public.close_month($1, $2::date, $3) as r', [ctx.workspace, closeMonth.toISOString().slice(0, 10), idem(`close${y}`)]);
    }
  }
  return ctx;
}

/** The financial state, normalised: no ids, natural keys only, in a stable order. */
export async function snapshot(client: Client, workspace: string): Promise<Record<string, unknown>> {
  // As the OWNER: the summaries are RPCs that check who is asking, and the
  // views narrow by membership.
  const q = async (sql: string) => asUser(client, OWNER, async () => (await client.query(sql, [workspace])).rows, sql.trim().slice(0, 60));
  return {
    periods: await q(`select bp.starts_on::text, bp.ends_on::text, bp.month_key::text, bp.amount_due_minor::text, bp.status::text, (bp.voided_at is not null) as voided, app.period_allocated(bp.id)::text as allocated
                        from public.billing_periods bp where bp.workspace_id = $1 order by bp.starts_on`),
    payments: await q(`select p.kind::text, p.status::text, p.amount_minor::text, p.paid_at::text, p.reference, p.historical, p.date_precision, p.month_total,
                              pm.code as method, a.name as account, (p.parent_payment_id is not null) as is_refund,
                              app.payment_allocated(p.id)::text as allocated, app.payment_refunded(p.id)::text as refunded, app.payment_available(p.id)::text as available
                         from public.payments p left join public.payment_methods pm on pm.id = p.payment_method_id left join public.accounts a on a.id = p.destination_account_id
                        where p.workspace_id = $1 order by p.paid_at, p.kind, p.amount_minor, p.reference nulls first`),
    allocations: await q(`select pa.kind::text, pa.amount_minor::text, bp.starts_on::text as week, p.paid_at::text as paid_at, p.amount_minor::text as payment_amount, (pa.refund_id is not null) as by_refund
                            from public.payment_allocations pa join public.billing_periods bp on bp.id = pa.billing_period_id join public.payments p on p.id = pa.payment_id
                           where pa.workspace_id = $1 order by p.paid_at, p.amount_minor, bp.starts_on, pa.kind, pa.amount_minor, pa.created_at`),
    balances: await q(`select a.name, ab.balance_minor::text from public.account_balances ab join public.accounts a on a.id = ab.account_id where ab.workspace_id = $1 order by a.name`),
    transactions: await q(`select t.type::text, t.status::text, t.occurred_on::text, t.gross_amount_minor::text, t.fee_amount_minor::text, t.net_amount_minor::text, t.description, c.name as category, s.code as source, (t.payment_id is not null) as from_payment, (t.reverses_transaction_id is not null) as is_reversal
                             from public.finance_transactions t left join public.expense_categories c on c.id = t.category_id left join public.income_sources s on s.id = t.source_id
                            where t.workspace_id = $1 order by t.occurred_on, t.type, t.gross_amount_minor, t.description, is_reversal`),
    entries: await q(`select a.name as account, e.amount_minor::text, e.occurred_on::text, t.type::text, t.description
                        from public.finance_entries e join public.accounts a on a.id = e.account_id join public.finance_transactions t on t.id = e.transaction_id
                       where e.workspace_id = $1 order by e.occurred_on, a.name, e.amount_minor, t.type, t.description`),
    lots: await q(`select a.name as account, s.code as source, l.lot_date::text, l.amount_minor::text, l.status::text, app.lot_consumed(l.id)::text as consumed
                     from public.funding_lots l join public.accounts a on a.id = l.account_id join public.income_sources s on s.id = l.source_id
                    where l.workspace_id = $1 order by l.lot_date, a.name, s.code, l.amount_minor, l.status`),
    source_allocations: await q(`select sa.kind::text, sa.amount_minor::text, l.lot_date::text, s.code as source, t.occurred_on::text as consumer_on, t.gross_amount_minor::text as consumer_amount
                                   from public.source_allocations sa join public.funding_lots l on l.id = sa.lot_id join public.income_sources s on s.id = l.source_id join public.finance_transactions t on t.id = sa.consumer_transaction_id
                                  where sa.workspace_id = $1 order by t.occurred_on, t.gross_amount_minor, l.lot_date, sa.kind, sa.amount_minor`),
    monthly: await q(`select to_char(m, 'YYYY-MM') as month, public.month_summary($1::uuid, m::date) - 'periods' - 'account_balances' as summary
                        from generate_series(date '2025-06-01', date '2026-06-01', interval '1 month') m order by m`),
    client_monthly: await q(`select s.month_key::text, s.generated_minor::text, s.paid_minor::text, s.outstanding_minor::text, s.overpaid_minor::text
                               from public.client_monthly_summary s where s.workspace_id = $1 order by s.month_key`),
    coverage: await q(`select (public.coverage_summary(a.id) - 'agreement_id') #- '{next_pending,id}' #- '{current_week,id}' as coverage from public.agreements a where a.workspace_id = $1`),
    series: await q(`select month::text, generated_minor::text, collected_minor::text, outstanding_minor::text, overpaid_minor::text, cash_received_minor::text, income_minor::text, expenses_minor::text, net_minor::text, week_count
                       from public.monthly_series($1::uuid, date '2025-06-01', date '2026-06-01')`),
    health: await q(`select public.agreement_health($1::uuid) as health`),
    extras: await q(`select public.extras_summary($1::uuid, date '2026-06-30') as extras`),
    closures: await q(`select month::text, status::text, generated_minor::text, collected_minor::text, outstanding_minor::text, income_minor::text, expenses_minor::text, net_minor::text
                         from public.monthly_closures where workspace_id = $1 order by month`),
    confirmations: await q(`select r.payment_amount_minor::text, r.payment_paid_at::text, r.payment_refunded_minor::text, (r.revoked_at is not null) as revoked, r.revoke_reason,
                                   (c.id is not null) as signed, c.statement_version, app.confirmation_payment_changed(r.id) as changed,
                                   (select count(*) from public.payment_confirmation_request_lines l where l.request_id = r.id)::text as lines
                              from public.payment_confirmation_requests r left join public.payment_confirmations c on c.request_id = r.id
                             where r.workspace_id = $1 order by r.payment_paid_at, r.payment_amount_minor, r.created_at`),
    publications: await q(`select v.version_number, v.status::text, v.title_snapshot, bp.starts_on::text as week, (v.withdrawn_at is not null) as withdrawn
                             from public.weekly_report_versions v join public.weekly_reports r on r.id = v.report_id join public.billing_periods bp on bp.id = r.billing_period_id
                            where v.workspace_id = $1 order by bp.starts_on, v.version_number`),
    attachments: await q(`select a.kind::text, a.visibility::text, v.original_filename, v.size_bytes::text, l.entity_type::text, l.shared_with_client
                            from public.attachments a join public.attachment_versions v on v.attachment_id = a.id join public.attachment_links l on l.attachment_id = a.id
                           where a.workspace_id = $1 order by v.original_filename, l.entity_type`),
    audit_by_type: await q(`select event_type, count(*)::text as n from public.audit_events where workspace_id = $1 group by event_type order by event_type collate "C"`),
    notifications_by_type: await q(`select type::text, count(*)::text as n from public.notifications where workspace_id = $1 group by type order by type`),
    pauses: await q(`select starts_on::text, ends_on::text, reason from public.agreement_pauses where workspace_id = $1 order by starts_on`),
  };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not configured');
  const yearsArg = process.argv.indexOf('--years');
  const years = yearsArg >= 0 ? Number(process.argv[yearsArg + 1]) : 1;
  const client = new Client(databaseConnection(url));
  await client.connect();
  // The snapshot prints timestamps with an offset: fix it, or the lock file only matches on a server set to Madrid.
  await client.query("set time zone 'Europe/Madrid'");
  try {
    const ctx = await tellTheStory(client, years);
    if (!process.argv.includes('--no-snapshot')) {
      const state = await snapshot(client, ctx.workspace);
      // `--stable`: only what does not depend on the day the story is told
      // (coverage_summary answers relative to today), for a snapshot kept in git.
      if (process.argv.includes('--stable')) delete state['coverage'];
      process.stdout.write(JSON.stringify(state, null, 1) + '\n');
    } else {
      process.stdout.write(`${ctx.workspace}\n`);
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1]?.endsWith('golden-dataset.ts')) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}
