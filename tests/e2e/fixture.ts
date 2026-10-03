import { Client } from 'pg';

/**
 * Giving the outstanding weeks back.
 *
 * The seed is one shared fixture and every browser project replays the same
 * specs against it, so a spec that records payments quietly eats the weeks the
 * next one needs. That failure looks like a bug in whichever test ran last,
 * which is the worst kind of test failure: true, and about nothing.
 *
 * These run in Node, beside the browser rather than inside it, and use the same
 * database the application does.
 */
async function withOwner<T>(run: (client: Client, ownerId: string) => Promise<T>): Promise<T> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const client = new Client({ connectionString });
  await client.connect();

  try {
    const { rows } = await client.query<{ user_id: string }>(
      `select user_id from public.memberships where role = 'OWNER' and status = 'ACTIVE' limit 1`,
    );
    const ownerId = rows[0]?.user_id;
    if (!ownerId) throw new Error('the seed has no OWNER');

    await client.query('begin');
    await client.query("select set_config('role', 'authenticated', true)");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: ownerId, role: 'authenticated' }),
    ]);

    const result = await run(client, ownerId);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

/**
 * Voids the given payments, releasing the weeks they covered.
 *
 * Anything that cannot be voided — a payment that has a refund against it — is
 * skipped rather than raised: cleanup must never be the reason a suite fails.
 */
export async function releasePayments(paymentIds: string[]): Promise<void> {
  if (paymentIds.length === 0) return;

  await withOwner(async (client) => {
    for (const id of paymentIds) {
      await client
        .query('select public.void_payment($1, $2)', [id, 'Limpieza de la suite de pruebas'])
        .catch(() => undefined);
    }
  });
}

/** Ids the isolation and history specs need, read straight from the seed. */
export async function seedIds(): Promise<{
  agreementA: string;
  paymentA: string;
  periodA: string;
  monthTotal: string;
  monthOnly: string;
  privateReceiptPath: string;
}> {
  return withOwner(async (client) => {
    const owner = await client.query<{ workspace_id: string }>(`select workspace_id from public.memberships where role = 'OWNER' limit 1`);
    const workspaceId = owner.rows[0]!.workspace_id;
    const a = await client.query<{ id: string }>(
      `select a.id from public.agreements a join public.profiles p on p.id = a.client_user_id where a.workspace_id = $1 and p.username = 'cliente'`,
      [workspaceId],
    );
    const agreementA = a.rows[0]!.id;
    const paymentA = await client.query<{ id: string }>(
      `select id from public.payments where agreement_id = $1 and kind = 'PAYMENT' and not historical order by paid_at limit 1`,
      [agreementA],
    );
    const periodA = await client.query<{ id: string }>(
      `select bp.id from public.billing_periods bp join public.weekly_reports wr on wr.billing_period_id = bp.id
        where bp.agreement_id = $1 and wr.published_version_id is not null order by bp.starts_on limit 1`,
      [agreementA],
    );
    const monthTotal = await client.query<{ id: string }>(`select id from public.payments where agreement_id = $1 and month_total limit 1`, [agreementA]);
    const monthOnly = await client.query<{ id: string }>(
      `select id from public.payments where agreement_id = $1 and historical and not month_total and date_precision = 'MONTH' limit 1`,
      [agreementA],
    );
    const privateReceipt = await client.query<{ storage_path: string }>(
      `select av.storage_path from public.attachment_links l
         join public.attachments a on a.id = l.attachment_id
         join public.attachment_versions av on av.id = a.current_version_id
        where l.entity_type = 'PAYMENT' and l.entity_id = $1 and a.visibility = 'PRIVATE' limit 1`,
      [paymentA.rows[0]!.id],
    );
    return {
      agreementA,
      paymentA: paymentA.rows[0]!.id,
      periodA: periodA.rows[0]!.id,
      monthTotal: monthTotal.rows[0]!.id,
      monthOnly: monthOnly.rows[0]!.id,
      privateReceiptPath: privateReceipt.rows[0]!.storage_path,
    };
  });
}

/**
 * An empty account made only for a spec that archives things, so no other
 * spec ever finds one of the seed's accounts missing. Unique per call.
 */
export async function throwawayAccount(): Promise<string> {
  const name = `Hucha E2E ${Date.now().toString(36)}`;
  await withOwner(async (client) => {
    const { rows } = await client.query<{ workspace_id: string }>(
      "select workspace_id from public.memberships where role = 'OWNER' and status = 'ACTIVE' limit 1",
    );
    await client.query(
      "select public.create_account($1, $2, 'OTHER'::public.account_type, 0::bigint, current_date)",
      [rows[0]!.workspace_id, name],
    );
  });
  return name;
}
