# AUTOMATIONS

Rule: every automation is an **idempotent PostgreSQL function**. Schedulers only
call it. No business logic lives in the scheduler (§34).

| Job | Function | Schedule | Idempotency | On failure |
|---|---|---|---|---|
| Generate installments | `ensure_billing_periods(p_workspace)` | `pg_cron` daily 23:05 UTC + on OWNER dashboard load (self-heal) + «Generar cuotas» in Ajustes | skips any installment that already exists on those dates, **voided included** (0059); partial unique index on live rows | logged, retried next tick; the dashboard call also self-heals |
| Notices | `run_notification_jobs()` (`p_today` only for tests) | `pg_cron` daily 07:00 UTC | one `dedupe_key` per notice (below) + unique index `notifications_dedupe` | idem |
| Push delivery | `/api/cron/avisos` (Vercel Cron → `pushPendingNotifications`) | daily 07:10 UTC | claims the rows it reads, so a retry sends nothing twice | the inbox never depends on it |
| Storage cleanup + ticket purge + storage audit | `/api/cron/storage-cleanup` (Vercel Cron → service role) | daily 03:20 UTC | marks rows `deleted_at` only after the object is gone; tickets deleted after their object; safe to re-run | errors logged per object with an execution id; a `job_runs` row per step; **HTTP 500** when the run could not finish or had work and none succeeded, so the scheduler sees it |
| Backup outside Supabase | `/api/cron/copia` (Vercel Cron → `runScheduledBackup`) | Mondays 02:40 UTC | a new zip in the private Vercel Blob store `anotador-copias` (`copias/`), the 8 newest kept; a `job_runs` row `backup` | HTTP 500 and a failed `job_runs` row; /salud shows «Última copia» and the list; «Hacer una copia ahora» runs it by hand |
| Retention | `purge_notifications()` (read notifications past `notification_retention_months`, idempotency keys, rate-limit counters > 2 d, consumed tickets > 7 d, `job_runs` > 180 d; never audit events) | `pg_cron` Sundays 03:30 UTC | delete by predicate | idem |

The schedules live in `supabase/schema/11_operations.sql` (pg_cron, which runs
in UTC) and `vercel.json` (Vercel Cron). Retired: `create_income_expectations`
and `TWITCH_EXPECTED` (0038).

### What `run_notification_jobs()` writes

| Notice | To | When | `dedupe_key` |
|---|---|---|---|
| `PAYMENT_DAY` | OWNER and CLIENT | the payment day (the day after the last of the installment) of one that still owes (0064) | `PAYMENT_DAY:{period_id}` |
| `PAYMENT_OVERDUE` | OWNER | from the day after the payment day, an installment still owed, published or not (0059, 0064) | `PAYMENT_OVERDUE:{period_id}:{IYYY-IW}` — at most once per ISO week; only the first (`payload.first`) is pushed |
| `WEEK_UNPUBLISHED_REMINDER` | OWNER | an ended installment has no published report; not for one settled from the history nor one cancelled in full | `WEEK_UNPUBLISHED:{period_id}` |
| `MONTH_CLOSE_READY` | OWNER | the previous month is not closed yet | `MONTH_CLOSE_READY:{yyyy-mm}` |
| `INSTALLMENT_DUE_SOON` | CLIENT | the last day of an installment that still owes money (0060) | `INSTALLMENT_DUE_SOON:{period_id}` |
| `INSTALLMENT_OVERDUE` | CLIENT | from the day after the payment day, an installment still owed, within 7 days of that (0058, 0064) | `INSTALLMENT_OVERDUE:{period_id}` |

None of them is written while the agreement is paused (BR-23) or while
cancelled days wait for the CLIENT's signature (0059). Since 0064 none of the
payment ones (`INSTALLMENT_DUE_SOON`, `PAYMENT_DAY`, both overdue notices) is
written while a «ya te he pagado» waits for the OWNER
(`app.agreement_has_open_notice`). What the phone says for each lives in
`src/modules/push/payload.ts`: a friendly line with the amount, and the
CLIENT's name on the OWNER's side (the OWNER's choice, 2026-09-27). «Today» is each
person's own timezone.

## Why two schedulers

`pg_cron` runs inside Supabase Postgres and covers everything that is pure SQL —
no HTTP, no secrets, no cold starts, no cost. Physical deletion of Storage
objects needs the Storage API, which SQL cannot call safely, so exactly that job
runs as a Vercel Cron route (`vercel.json`) authenticated with `CRON_SECRET` in
constant time. It takes at most 200 objects per run, removes the object before
marking the row, and logs and skips anything that fails, so the next run retries
it. Exports need no expiry job: they are generated per request and never stored.

The route is idempotent and safe to trigger by hand:

```bash
curl -H "authorization: Bearer $CRON_SECRET" https://<host>/api/cron/storage-cleanup
```

## Installment generation algorithm

```
for each ACTIVE agreement (a PAUSED one owes nothing — BR-15, BR-21):
  for each month from the agreement's start up to the current month:
      for each of its four installments (1–7, 8–14, 15–21, 22–end):
          skip if it starts before the agreement or runs past its end
          skip if it overlaps an agreement_pause               (BR-21)
          skip if ANY installment already exists on those dates,
               voided included — a void must stick             (0059)
          rate = the rate in force on the month's first day    (BR-14)
          INSERT the installment with its share of the monthly rate
```
A month is owed from its first day, so all four installments exist from day 1;
months that have not started are a formula, not rows (BR-35). Never deletes.

## Failure strategy

Automations write an `audit_events` row with `actor_type = SYSTEM` on success
and on failure. A failing job never leaves partial state: each job is one
transaction per workspace/entity. Retries are the next scheduled tick — there is
no exponential backoff machinery because every job is idempotent and cheap.
