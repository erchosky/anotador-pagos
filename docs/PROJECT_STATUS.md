# PROJECT_STATUS

Updated: 2026-09-19, after the reconciliation of Fase 1 (`docs/FASE1_ENTREGA.md`), Fase 2 (shared receipt, CLIENT overdue notice, migration 0058) and the production catch-up (0057 + 0058 applied, `main` fast-forwarded to the Fase 2 head; before that the SQL consolidation with `supabase/schema` + forward migrations 0055/0056, `docs/SQL_CONSOLIDATION_2026-09-18.md`; before that the full code audit of the same day, the monthly-installments change with 0054 + the monthly history, 0053 + the September reset, the V1 close with the SQL rework + 0052, the fix pack with 0051, the V1 closing with 0050, `docs/AUDIT_2026-09-15.md`, DEPLOY_RUNBOOK.md §8–§9, `docs/QA_FINAL_2026-09-13.md` and `docs/FIX_PACK_2026-09-13.md`).
Written from the repository as it is — routes counted with `find src/app`,
the schema with `ls supabase/schema supabase/migrations`, tests by running
them — not from memory. Where a feature is listed as done, it has its SQL, a
Server Action or query, a screen, a permission test and a browser or
integration test; an RPC on its own is not a feature.

## Build gates — run on 2026-09-19 from `main` at the Fase 2 head (`e29d1b7`), in this order

Run from `~/Developer/anotador-pagos` (outside iCloud Drive) after
`rm -rf .next` and `pnpm db:reset` — the canonical schema, 11 files
(`supabase/schema`, which already includes the forward migrations 0055–0058).

| Gate | Result |
|---|---|
| `pnpm lint` | ✅ clean |
| `pnpm typecheck` | ✅ clean |
| `pnpm test:unit` | ✅ 37 files, 224 passed, 0 failed, 0 skipped (unit + dom) |
| `pnpm test:integration` | ✅ 43 files, 310 passed, 0 failed, 0 skipped (incl. `shared-receipt`, `client-overdue-notice`) |
| `pnpm test:rls` | ✅ 4 files, 155 passed, 0 failed (new: every view read-only for sessions, nothing readable by anon) |
| `pnpm test:e2e` | ✅ 144 passed, 0 failed, 4 skipped by design (`movil` + `escritorio`) |
| `pnpm build` | ✅ `next build` (Turbopack) |
| `pnpm audit` | 2 advisories, both accepted and classified (SECURITY.md §8): `sharp` via `next` → not exploitable at runtime; `js-yaml` via `eslint` → dev only |
| schema@0056 + 0057 + 0058 vs `supabase/schema` | ✅ `pnpm db:compare` → 0 differences; golden financial snapshot byte-identical, and identical to `golden.lock.json` |
| `supabase/schema` vs its locks | ✅ `inventory.lock.json` and `golden.lock.json` regenerated from a clean build (what CI checks) |
| production vs `supabase/schema` (read-only, through the MCP, after 0058) | ✅ identical: functions (comment-normalised bodies; one inline comment in `app.assert_transaction_valid` is the only residue), views, columns, indexes, policies, triggers, table and function grants, enum values; the only extra objects in production are Supabase's own (extension functions, storage/cron triggers) and the only extra object locally is the bootstrap ledger `public.schema_migrations` |
| `pnpm preflight` (database checks, local) | ✅ migrations, RLS, schema version `v1.5-2026-09-19`, critical grants (views included); `accounts` fails only because the dev seed has two CLIENTs |
| `scripts/invariants.ts` | ✅ zero rows on every invariant (also run in production through the MCP after 0057 and after 0058) |
| backup → restore | ✅ recovery drill (CI job unchanged: `db:bootstrap` builds the empty target from the schema) |

`pnpm preflight` against production needs the production credentials and is
run from the deployment, not here (DEPLOYMENT.md); its database checks were
executed through the MCP after 0058. Production is at 0058
(`v1.5-2026-09-19`, DEPLOYMENT.md §13j).

## V1 scope (2026-09-16)

| Feature | Status | Evidence |
|---|---|---|
| Two fixed accounts: OWNER + CLIENT, created from the server | DONE / V1 | `pnpm account:create`, `/ajustes/personas`, E2E `v1-surface.spec.ts` |
| OWNER direct payment registration (payment + allocations + ledger at once) | DONE / V1 | `record_payment`, `payments.test.ts`, E2E `v1-surface.spec.ts`; production smoke 2026-09-16 (DEPLOY_RUNBOOK.md) |
| Payment confirmations: optional evidence requested after registration, signed by the CLIENT; a refund, a new split or a void revokes a pending request and a stale snapshot can never be signed (0051) | DONE / V1 | `confirmations.test.ts`, `confirmation-lifecycle.test.ts`, `confirmation-changes-no-money.test.ts` (financial state byte-identical before/after the signature), `confirmation-after-mutation.test.ts`, E2E `confirmations.spec.ts` |
| Invitations | OUT OF V1 / dormant | no route (`/invitacion/*` → 404), no action, no component; `authenticated` revoked in 0050; `tests/rls/v1-lockdown.test.ts` |
| Payment proposals | OUT OF V1 / dormant | no route (`/cliente/pagos/propuestas/*` → 404), no button, no list, no notification; `authenticated` revoked in 0050; `tests/rls/v1-lockdown.test.ts` |
| Web Push | PARTIAL (env-gated) | needs `VAPID_*` in production; registration through `register_push_subscription` (0050) |
| Exports of very large workspaces (streaming) | FUTURE | in-memory ZIP/PDF/XLSX; fine for two people and years of data, documented in EXPORTS.md |

Dormant means: the tables, functions, RLS and migrations stay (`invitations`,
`create_invitation`, `redeem_invitation`, `list_invitations`,
`inspect_invitation`; `payment_proposals`, `propose_payment`,
`accept_payment_proposal`, `reject_payment_proposal`,
`cancel_payment_proposal`, `client_payment_proposals`), **no role but
`service_role` can execute or read them** (0050; OWNER, CLIENT and `anon` get
`permission denied`), their coherence tests run with service privileges so the
migrations stay restorable, and **nothing in the interface or any route
reaches them**.

### External audit (2026-09-16) — each finding verified, not trusted

| Finding | Verdict | Where |
|---|---|---|
| Dormant RPCs/tables reachable by a signed-in session through PostgREST | CONFIRMED + FIXED | 0050 §A; `v1-lockdown.test.ts`; production DENY matrix |
| Push upsert refused by RLS when an endpoint changes user (OWNER → CLIENT on one browser) | CONFIRMED + FIXED | reproduced («new row violates row-level security policy»); 0050 §C `register_push_subscription`; `hardening-0048.test.ts` §push |
| Deadlock between concurrent `reallocate_payment` calls | CONFIRMED + FIXED | reproduced 19/20 rounds; `app.lock_payment_periods` in every allocation writer; 0/20 after; `hardening-0048.test.ts` §locks |
| Storage cleanup: one failing phase aborted the others | CONFIRMED + FIXED | `runStorageJobs` phases isolated, `phase_errors`, route 500; `storage-jobs.test.ts` |
| Dossier PDF truncated signature images silently | CONFIRMED + FIXED | `MAX_EMBEDDED_SIGNATURES = 6`, explicit «se incluyen X de Y» and per-signature reason; `dossier.test.ts` |
| `${paidOn}T12:00:00Z` | CONFIRMED (Madrid-safe, not canonical) + FIXED | `noonInWorkspace(date, tz)`; DST tests 2026-03-29 / 2026-10-25 in `dates.test.ts` |
| `app.period_allocated` evaluated three times per row in the balance views | CONFIRMED + FIXED | one lateral aggregate; EXPLAIN 77 ms → 8.6 ms on 155 weeks; `period-allocated-equivalence.test.ts` (0 mismatches) |
| Missing index on `audit_events` | NOT APPLICABLE | `audit_events_entity` and `audit_events_recent` exist; lookup 0.4 ms |
| `to_char` filters / multi-pass `month_summary` | NOT APPLICABLE | measured 6–10 ms at the real data size; no change without a plan that shows a problem |
| `next build` should use webpack | NOT REPRODUCED | Turbopack builds pass on a clean tree; the only instability came from iCloud Drive duplicating `.next` files (working copy moved to `~/Developer`) |
| Exports may exhaust memory | FUTURE | documented; not a V1 risk for two users |
| Fiscal module, e-mail, Cmd+K, UX pack | NOT APPLICABLE | features; out of scope by decision |

`pnpm audit` (2026-09-16): `sharp` via `next` → *not exploitable at runtime*
(image optimiser off, `next/image` unused); `js-yaml` via `eslint` → *dev
only*. Nothing in *runtime exploitable* or *must fix*.

## What this app is

Two people. One OWNER who records weeks, work done, payments received and their
own expenses. One CLIENT who reads their weeks, what they owe, what is paid and
the work published. No sign-up, no third user, and **no money is ever moved by
this app** — PayPal, cash and transfers are labels the OWNER writes down after
the money has already arrived.

**Scope decision (0038, final):** the CLIENT's payments by any method — PayPal
included — are the product. The OWNER's *other* income (Twitch, sponsorships,
anything else) is **not** kept here: no income form, no expectations, no
recurring rules, no reminders, no income-source catalogue in the UI. The ledger,
accounts, expenses and transfers stay, because the CLIENT's payments live in
them. Data recorded before 0038 is untouched and still counts.

## Feature status

### DONE — migration + action/query + screen + permissions + test

| Feature | Screen | Evidence |
|---|---|---|
| Money as integer minor units; blank never becomes 0 | every form | `src/shared/money`, `money-schema.test.ts`, `money-input.test.tsx` |
| Double-entry ledger, derived balances, funding lots FIFO | `/finanzas`, `/finanzas/cuentas` | `finance.test.ts`, `invariants.test.ts` |
| Expenses with funding split, transfers, reconciliation | `/finanzas/gastos/nuevo`, `/finanzas/transferencias/nueva`, `/finanzas/cuentas` | `finance.test.ts` |
| Movements: filters composable + "Limpiar filtros", DB-side pagination, detail page with files and audit | `/finanzas/gastos`, `/finanzas/movimientos/[id]` | `query-params.test.ts`, E2E owner |
| Versioned weekly rate, pauses, Monday-first period generation, cross-month week counted once | `/ajustes/acuerdo` | `billing.test.ts`, `billing-rules.test.ts` |
| Payments: auto/manual allocation, partial, multi-week, account compatibility, duplicate and overpay warnings with confirmation, period preselection (`?semana=`), allocation preview | `/pagos/nuevo` | `payments.test.ts`, `confirmation-lifecycle.test.ts`, `duplicate.test.ts`, E2E owner |
| Payment detail: amount hero, weeks, refunds, receipts, actions, timeline | `/pagos/[id]` | E2E confirmations, `refund-integrity.test.ts` |
| Payments recorded by the OWNER after external receipt: one primary action «Registrar pago», then the payment page with «Solicitar confirmación» | `/pagos/nuevo`, `/pagos/[id]` | `payments.test.ts`, E2E `v1-surface.spec.ts`, `confirmations.spec.ts` |
| Due when ended: owed weeks vs the week in progress with its due date, on both dashboards, the widget and the calendar; started weeks exist for the CLIENT | `/panel`, `/calendario`, `/cliente`, `/cliente/calendario` | `due-when-ended.test.ts`, `coverage.test.ts`, `client-isolation.test.ts` |
| History settled onto the weeks before the app (`settle_history`), audited, idempotent | SQL, run once per installation | `due-when-ended.test.ts` |
| Reallocation between weeks, with pending requests revoked and signed ones kept as history | `/pagos/[id]` → «Cambiar reparto» | `overpayment-and-reallocation.test.ts` |
| Refunds (credit first, then newest weeks) and voids of payments and refunds, all as reversals | `/pagos/[id]` | `refund-integrity.test.ts`, `payments.test.ts` |
| Debt per week: cubierto = Σ min, pendiente = Σ max(due − alloc, 0), pagado de más apart, one SQL source | `/panel`, `/informes`, `/informes/cierre`, `/calendario`, `/cliente` | `overpayment-and-reallocation.test.ts` (A 150/75 + B 0/75 → 150 · 75 · 75 · 75) |
| Coverage calendar: states with text + icon, paid-through with gaps, next pending, day panel, cross-month single period | `/calendario`, `/cliente/calendario`, dashboard widget | `coverage.test.ts`, `coverage_summary` in SQL |
| Historical payments: real money, never allocated, no credit, no notification, no confirmation; `DAY`/`MONTH` date precision and month totals (a month total is informational: void only, no refund); generic idempotent importer with `YA EXISTE / EXISTE PARCIAL / DISCREPANCIA / NO EXISTE`, discrepancies on amount, method, account, month, precision, aggregate and renamed twins | `/pagos`, `/pagos/[id]`, `/cliente/pagos`, exports | `historical-import.test.ts`, `payment-date.test.ts`, E2E `history-and-isolation.spec.ts`, `scripts/import-history.ts` |
| Payment confirmation by link or in-app, signed by the CLIENT; expiry; one open request; superseded state after reallocation | `/pagos/[id]`, `/cliente/pagos/[id]/confirmar`, `/cliente/confirmar/[token]` | `confirmations.test.ts`, `confirmation-lifecycle.test.ts`, E2E confirmations/methods |
| Weekly editor: autosave (2 s debounce, states Guardando/Guardado/Cambios pendientes/Error), optimistic concurrency with conflict banner, localStorage recovery, clone previous week (text only, new ids), full block palette, GALLERY with multi-upload/grid/lightbox, private owner notes, version diff | `/semanas/[id]/editar`, `/semanas/[id]/versiones` | `block-editor.test.tsx`, `diff.test.ts`, `reports.test.ts`, `payment-attachments.test.ts` (owner notes), E2E owner |
| Publish / republish / withdraw with immutable versions; withdrawing makes files private again unless another live publication uses them | `/semanas/[id]` | `reports.test.ts`, `attachments.test.ts` |
| Files on payments (receipts, shareable with that CLIENT only) and on movements (always private); unlink retires an unused file | `/pagos/[id]`, `/finanzas/movimientos/[id]`, `/cliente/pagos/[id]` | `payment-attachments.test.ts`, `attachments.test.ts` |
| CLIENT: humane dashboard, calendar, payments list with filters and pagination, payment detail with timeline and receipts, weeks, comments and reactions, notifications with deep links and a separate «Leído» | `/cliente/*` | `client-experience.test.ts`, `client-isolation.test.ts`, `notification-list.test.tsx`, E2E client |
| CLIENT A / CLIENT B isolation per agreement; drafts invisible; owner notes unreachable | every `client_*` view and RPC | `client-isolation.test.ts`, `payment-attachments.test.ts`, RLS suite |
| Monthly close: checklist (BLOCKER/WARNING/READY), past months only, timezone-correct, dated money frozen, coverage not | `/informes/cierre` | `closed-months.test.ts`, `closures.test.ts`, E2E owner |
| Analytics and agreement health | `/informes` | `analytics.test.ts` |
| Exports: PDF ×2 (long reports paginate), XLSX, CSV (formula-safe, never `undefined`), backup ZIP | `/api/exportar/*` | `exports.test.ts`, `pdf-pagination.test.ts`, `csv.test.ts` |
| Ver como cliente | `/vista-cliente` | equivalence proven in SQL, E2E owner |
| Login rate limit by identity + IP; auth orphan compensation; path-traversal guard with realpath | `/entrar`, `/api/archivos` | `login-rules.test.ts`, `safe-path.test.ts` |
| RLS on every table; no RPC callable by `anon` or PUBLIC (0039) | — | RLS suite, `invariants.test.ts`, Supabase advisor |
| Audit trail, append-only | `/actividad` | RLS suite |
| Notifications inbox, read / read-all | `/mas`, `/cliente/avisos` | `notification-list.test.tsx`, RLS columns |
| CSP with per-request nonce, setup screen without credentials | `src/proxy.ts`, `/configuracion` | `env.test.ts` |
| Backup / restore, package, preflight, CI | scripts | `RECOVERY.md`, `.github/workflows/ci.yml`, `recovery-drill.test.ts` (real bytes) |
| Upload tickets: a signature or file is registered only through a ticket the server wrote after validating and storing the bytes; consumed transactionally by the financial RPC | signature pad, uploader | `hardening-0048.test.ts`, SECURITY.md §4 |
| Receipt sharing per link (a file shared on payment A and private on B; withdrawing a week keeps receipts) | `/pagos/[id]`, `/cliente/pagos/[id]` | `hardening-0048.test.ts` §sharing |
| Operational mode NORMAL / READ_ONLY / MAINTENANCE, enforced in the database, banner for both roles | `/salud` | `hardening-0048.test.ts` §operational mode |
| `/salud`: database, migrations, last backup and drill, storage cleanup and audit, orphans, rows/signatures without object, bin, tickets, pending confirmations, unallocated money, pg_cron | `/salud` | `storage-jobs.test.ts`, `run-failed.test.ts` |
| Papelera with «Restaurar» during the grace period | `/ajustes/archivos` | `hardening-0048.test.ts` §restore |
| Expediente de pago (PDF): payment, weeks, receipts with sha256, signed confirmations with the drawing and its sha256, refunds, timeline; both roles; honest notice | `/pagos/[id]`, `/cliente/pagos/[id]` → «Descargar expediente» | `payment-dossier.test.ts` |
| «Visto»: first view of a confirmation request and a publication, shown to the OWNER | `/pagos/[id]` | `hardening-0048.test.ts` §seen |
| Expired confirmation link: «Pedir un enlace nuevo» notifies the OWNER once; nothing is minted | `/cliente/confirmar/[token]` | `hardening-0048.test.ts` §expired link |
| Rate-change simulator (weekly difference, first affected month, first weeks; changes nothing) | `/ajustes/acuerdo` | `rate-simulation.test.ts` |
| Web Push, env-gated (VAPID): generic copy, no amounts; opt-in per device; sent after the five Server Actions | `/cliente/perfil`, `/ajustes` | `payload.test.ts`, RLS test on `push_subscriptions` |
| Comment deletion (was refused by RLS since 0020; nothing tested it) | weeks | `hardening-0048.test.ts` |

### PARTIAL — works, with a deliberate limit

| Feature | Where it stops |
|---|---|
| Notifications | In-app is the source of truth. Web Push (0049) sends a generic nudge for signatures, publications and confirmation requests once `VAPID_*` are set; pg_cron reminders are not pushed. |
| Offline | App shell only. HTML is never cached: every page here is someone's balances. |
| Attachments cleanup | The daily job runs, records `job_runs`, purges expired tickets and audits storage; exercised against the filesystem provider in `storage-jobs.test.ts`, not yet observed against the real bucket on a production night. |
| Auth orphan compensation | Only the invitation flow created auth users from the app, and invitations are OUT OF V1; accounts are created from the server (`pnpm account:create`). |

### RETIRED FROM THE UI (0038) — structures kept for the ledger and old data

`/finanzas/ingresos/nuevo`, the income form, income expectations, recurring
income rules and their reminders (`TWITCH_EXPECTED`), the «Fuentes de ingreso»
catalogue, «Ingresos por fuente» on `/informes` and `/informes/cierre`, the
«Fuentes» workbook sheet. `/finanzas/ingresos` redirects to
`/finanzas/gastos?tipo=INCOME`, where the CLIENT's payments show as the income
they are. Tables `income_sources`, `income_expectations`,
`recurring_income_rules` and the SQL `income_by_source` remain; nothing was
deleted or truncated.

### OUT OF V1 — code exists, deliberately not in the interface

| Feature | Why |
|---|---|
| Multi-workspace / more members | `workspaces` and `memberships` exist so a second agreement is a data change, not a migration. No UI. |
| ICS export | Secondary in the spec, no value for two people. |
| Void a billing period from the client side | The CLIENT has no destructive controls at all, by design. |

### MISSING

| Feature | Note |
|---|---|
| 2FA enrolment UI | Supabase MFA is available to the account; the app respects whatever session it is handed. Not built: the local auth provider has no MFA, so it could not be tested end to end here (SECURITY.md §2). |
| Session list / revoke elsewhere | Sign-out is local to the browser. Revoking a membership ends access on the next request (tested). |
| Leaked-password check | A Supabase Auth setting (HaveIBeenPwned). Not toggleable from the code; enable it in Authentication → Providers → Email. |

### DEPLOYED

- **2026-09-17:** 0051 and 0052 applied to production (ledger 56 rows,
  `app.schema_version()` = `v1.0-2026-09-16`); `DATABASE_SSL_CA` set on
  Vercel; commit `f20f377` deployed to production and smoke-tested
  (docs/FINAL_V1_AUDIT.md). Production's catalogue now equals the canonical
  schema (`supabase/schema/`).
- **2026-09-16:** 0048, 0049 and 0050 applied in order through the Supabase
  MCP (DEPLOYMENT.md §13b–§13c); DENY matrix and option-B smoke inside a
  rolled-back transaction (DEPLOY_RUNBOOK.md).
- Vercel `anotador-pagos-v3` against Supabase `fzijqtlsgtraeloinwzq`, functions
  pinned to **fra1** next to the database (eu-central-1) since 2026-09-14 —
  they ran in iad1 before and every query crossed the Atlantic. **47
  migrations** applied there (`0030` in five pieces); `0035`–`0047` through
  the Supabase MCP, in order, the advisor read after each. Verified there: 0 functions in
  `public` or `app` callable by `anon` or PUBLIC; 0 `SECURITY DEFINER`
  functions without a pinned `search_path`. Remaining advisor findings, each
  classified in QA_FINAL_2026-09-13.md §Advisor: the thirteen
  `security_definer_view` entries on the `client_*` views (INTENCIONAL),
  three extensions in `public` (HARDENING OPCIONAL), and the leaked-password
  setting (HARDENING OPCIONAL, an Auth setting, not code).
- The agreement starts on **1 July 2026** (corrected on 2026-09-14 from
  14 September, audited as `agreement.start_corrected`): weeks from 6 July.
  The eight weeks up to 30 August are covered by the historical money through
  `settle_history` (`history.settled`); 31 Aug–6 Sep and 7–13 Sep are owed,
  14–20 Sep is in progress and due on Monday 21.
- Sign-in is by **username**: `chosky` (OWNER) and `nina` (CLIENT).
- The CLIENT's history before this installation's first week is recorded as
  six historical payments (July 2026: two month totals by method, 150 € PayPal
  and 150 € cash; August 2026: 75 € PayPal, 75 € cash, 100 € cash, 50 € PayPal,
  each with month precision). `month_summary` returns July 300 € (150/150) and
  August 300 € (125/175); 600 € in total, 275 € PayPal and 325 € cash. No day,
  no allocation and no number of payments was invented.
- `CRON_SECRET` set in Production; the storage cleanup route answers the scheduler.
- Docker is absent on the development machine; everything runs against a local
  PostgreSQL 16 with the local auth and filesystem providers (ADR-014).

## Routes — 47 pages, 8 API routes (`find src/app -name page.tsx`)

**OWNER** — seven places in the navigation, everything else hangs off them:

```
/panel                                  Inicio: current week, coverage, month (debido · cubierto · pendiente · pagado de más), received by method, attention list, recent payments, own money
/semanas                                weeks: status/month filters, "Solo con dinero pendiente", Limpiar filtros
/semanas/[id]                           week detail: owner notes, payments, comments, "Registrar pago" preselected
/semanas/[id]/editar                    block editor: autosave, conflict, recovery, template, gallery, publish
/semanas/[id]/versiones                 version history and diff
/calendario                             coverage calendar, day panel
/pagos                                  payments: filters (todos · pagos · reembolsos · sin asignar · anulados), keyset pagination
/pagos/nuevo                            record a payment the OWNER has already received (?semana= preselects); one action, «Registrar pago»
/pagos/[id]                             detail: weeks + reallocation, refunds, receipts, actions, confirmation, timeline
/pagos/[id]/confirmacion/[id]           the signed confirmation
/finanzas                               balance, accounts, recent movements
/finanzas/cuentas · /nueva              accounts, reconciliation
/finanzas/gastos · /nuevo               movements (filters + pagination) and new expense
/finanzas/movimientos/[id]              movement detail: entries, funding, files, audit, void
/finanzas/transferencias/nueva          transfer
/finanzas/ingresos                      redirect → /finanzas/gastos?tipo=INCOME
/informes                               analytics, health, downloads
/informes/cierre                        monthly close: checklist, figures, close / reopen
/mas                                    notifications (and, on a phone, the rest)
/ajustes                                agreement, people, categories, security, activity, preview
/ajustes/acuerdo                        rate, pauses, week generation
/ajustes/personas                       the two fixed accounts (name, user/email, role, state); nothing to manage
/ajustes/categorias                     expense categories
/ajustes/seguridad                      username and password
/ajustes/archivos                       papelera: deleted files, «Restaurar» during the grace period
/salud                                  operational view: database, copies, files, jobs, pending attention; mode switch
/actividad                              audit trail
/vista-cliente[/semanas/[id]]           what the CLIENT sees, read-only
```

**CLIENT** — five tabs, nothing else:

```
/cliente                                inicio: one headline (al día / debes X de N semanas vencidas), the week in progress and its due date, paid through, latest week, recent payments, last month with weeks + report download, history by month
/cliente/semanas · /[id]                published weeks by month; work, files, comments, reactions
/cliente/calendario                     coverage calendar, simple version
/cliente/pagos · /[id]                  payments with filters and pagination; detail with weeks, receipts, signatures, refunds, timeline
/cliente/pagos/[id]/confirmar           review and sign from inside the app
/cliente/confirmar/[token]              review and sign from the link
/cliente/avisos                         notifications with deep links and «Leído»
/cliente/perfil                         name, password, theme, sign out
```

**Shared:** `/entrar`, `/sin-conexion`, `/configuracion` (served by the proxy
while the environment is incomplete). `/invitacion/[token]` and
`/cliente/pagos/propuestas/[id]` no longer exist (404): invitations and payment
proposals are OUT OF V1 / dormant.

**Machine-facing:** `/api/exportar/{copia,csv,expediente,finanzas,informe-mensual,libro}`,
`/api/archivos/[...path]` (development file serving, path-traversal guarded)
and `/api/cron/storage-cleanup` (Vercel Cron, `CRON_SECRET`).

## Performance (development server, 2026-09-13, `scripts/perf-measure.ts`)

See `docs/FIX_PACK_2026-09-13.md` §6 for the measured table. Numbers are from
the dev server with the local providers; the production build cannot run the
local providers, so they bound the query counts, not the production latency.

## Known risks

- See AUDIT_2026-09-15.md §7. In short: push needs `VAPID_*`; `sharp` and
  `js-yaml` advisories accepted because unreachable at runtime; the Vercel
  deployment must be redeployed from this tree now that 0048–0050 are live.
- One E2E test is flaky on WebKit «movil» only: `permissions.spec.ts:96`
  (a visitor with no session lands on `/entrar`) — `page.goto('/')` occasionally
  hangs with no network event after ~65 tests on the same worker; passes on
  retry and in isolation. Probable cause: WebKit navigation stall in the
  Playwright driver, not the app (Chromium never shows it, the redirect is a
  server `307`). Product risk: none — the same redirect is asserted by the
  `curl` line of SMOKE_TEST.md and by the desktop project.
- TypeScript is pinned to 5.9.3 because `typescript-eslint` cannot load against
  the TS 7 API and linting matters more than compiler speed here (ADR-013).
