# v3 — what was merged, and why

## 2026-09-26 · «Transferir entre cuentas» retirado de la interfaz

- The OWNER asked to remove it: the «Transferir» button in Finanzas, the
  «Transferir entre cuentas» entry of the «Registrar» menu and
  `/finanzas/transferencias/nueva` (now 404) are gone, with `TransferForm`
  and `recordTransferAction`. Production had never recorded a transfer.
  `public.record_transfer` stays in the database (seed, golden dataset,
  history); reconciliation and expenses stay. An E2E holds the removal.

## 2026-09-26 (noche) · Desglose de cada cuota, contador de avisos y semáforo del cliente

- **Breakdown bar** on every card of `/semanas?vista=tarjetas`: paid during
  the installment (green), covered by a payment received before it began
  (blue), paid beyond it, days not charged (hatched) and still missing (grey;
  red once overdue). Hover, focus or tap a segment for the exact amount and
  the days of the payments behind it. The voluntary extra is deliberately
  absent (BR-111). Pure `installmentBreakdown` + tests. Bug caught while
  debugging: a tap arrives after the hover it emulates, so a toggling click
  hid the detail on phones — the tap now always shows it.
- **Unread notices outside the app**: «(n)» in front of the tab title (kept
  across navigations) and the number on the installed app's icon (Badging
  API); push payloads carry the count so the icon updates with the app
  closed.
- **CLIENT status line** under «Hola»: overdue money first, then a payment or
  days to sign, else «Estás al día», with the one link that acts on it. It
  replaces the two scattered lines inside the month card (one of them a
  duplicated dead branch). Pure `clientStatus` + tests.
- Not added, on purpose (they do not fit this app): a Markdown split editor
  (reports use the block editor), a three-step signature, swipe-to-dismiss,
  a glass sticky table header; and what already existed (Web Share, focus
  ring, double-submit guard, empty states, rate history, payment timeline).

## 2026-09-26 (tarde) · Firma háptica, cuotas en tarjetas, contraste AA y 0063

- **Signature pad**: a soft 12 ms vibration when a finger or pencil finishes
  a stroke (`navigator.vibrate`; nothing on a mouse or on Safari/iOS, which
  has no vibration API). Dom tests.
- **`/semanas?vista=tarjetas`**: a card per installment with the report's
  title, first line of text, image and comment counts (published version,
  or the draft before it is published); the compact table stays the default.
  The view is a URL parameter, so filters and the month survive the switch.
  The list query only reads the reports when the cards ask for them.
- **Contrast**: measured, not guessed. In dark mode «Parcial» (6.8:1) and
  «Vencida» (4.9:1) already passed; the failures were «Parcial» in the light
  theme (3.8:1 → 4.7:1, `--warning` 58% → 53%) and the grey of «futura» and
  «anulada» in both themes (4.1–4.3:1 → ≥ 4.6:1, `--faint`). Dark `--danger`
  70% → 72% for margin (5.3:1). `theme-contrast.test.ts` reads `globals.css`
  and holds every badge and caption pair at WCAG AA.
- From an external review (Antigravity), the items that held up once
  checked: archived accounts can be recovered; `AGREEMENT_ENDED` was
  pushable but never pushed, and `AGREEMENT_REOPENED` was not pushable —
  both now reach the phone; the service worker only opens same-origin URLs;
  signing a payment refuses read-only mode before storing the signature;
  `image/jpg`/`image/pjpeg` accepted as JPEG; an attachment name without
  extension gets one. **0063** (`v1.10-2026-09-26`): an extra on a payment of
  a closed month is refused with a message for the CLIENT instead of the
  OWNER's «Reábrelo desde Informes». The rest of that review is triaged in
  `docs/AUDIT_2026-09-26.md`.

## 2026-09-26 · Auditoría: redirección abierta en el login y migración 0062

Full detail in `docs/AUDIT_2026-09-26.md`.

- **Security — open redirect after signing in.** `next` was accepted when it
  started with `/` and not `//`; `/\evil.example`, `/%5Cevil.example` and
  `/\t/evil.example` pass that test and the browser lands on another host
  (reproduced with Playwright before the fix). One definition,
  `isInternalPath` (`src/shared/validation/internal-path.ts`), now guards the
  six places that followed a path they did not write: the login action and
  page, `signInPath`, `zReturnPath`, notification deep links and push
  payloads. Unit tests plus an E2E per vector.
- **0062** (`v1.9-2026-09-26`): ending an agreement withdraws the unsigned
  days-not-charged tickets on the installments it voids (they stayed
  «pendiente» and unsignable for 14 days); `agreement_settlement` lists them
  (`withdraw`) and the end dialog shows the count. `resolve_payment_notice`
  is idempotent for the same payment. A partial unique index enforces one
  open payment notice per amount and day.
- Dead code and hardcoded values: ten unused `@radix-ui/*` dependencies
  removed; four unused exports removed; the read-only message and the
  14-day ticket expiry come from one constant each; `STORAGE_POLICY.md` no
  longer promises an orphan removal the daily job never did.
- 0061 applied to production the same day.

## 2026-09-25 · «Cuota» in the database's own messages (migration 0061) — in production since 2026-09-26

- Finding B1 of `AUDIT_2026-09-24.md`: 13 errors raised by PostgreSQL and
  shown verbatim in toasts still said «semana» (`period_has_payments`,
  `period_voided`, `empty_report`, `too_many_blocks`…), as did the audit
  summaries «Semana dd/mm – dd/mm anulada/publicada» and «Histórico aplicado a
  las semanas». They now say «cuota» (or «informe» where the thing is the
  report). Same signatures, same `code|` prefixes and `AP###` errcodes, so
  nothing that recognises these errors changes; `create or replace` keeps the
  grants. Ten functions; schema version `v1.8-2026-09-25`.
- Proven locally as SCHEMA.md §5 asks: schema@v1.7 + 0061 vs `supabase/schema`
  → `db:compare` 0 differences, golden snapshot byte-identical; locks
  regenerated (the inventory diff is exactly those ten bodies plus
  `app.schema_version`).
- Docs (finding B3): `AUTOMATIONS.md` described functions and schedules that
  no longer exist; it now matches `11_operations.sql` and `vercel.json`.
  `BUSINESS_RULES.md` IDs are unique again (reports → BR-130…137, the second
  payments BR-55 → BR-59), and the references in code and tests follow.
- Tooling: `eslint` and `tsc` ignore `.claude/` — a Claude worktree there is a
  full copy of the repo and made `pnpm lint` (and so `pnpm check`) fail.

## 2026-09-19 · Fase 2: the shareable receipt and the CLIENT's overdue notice (migration 0058)

- A read-only receipt link opens one payment without a session: 256-bit token
  stored as sha256, 30-day expiry, one live link per payment (regenerating
  revokes the previous one), OWNER shares it with Web Share or copies it, the
  CLIENT sees the same receipt from their own session. `app.receipt_payload`
  is an explicit whitelist (amount, base, extra, method, date, installments,
  signed yes/no); no internal ids, no signature image or hash, no
  attachments. `receipt_by_token` is granted to `service_role` only, so the
  public page exists while nothing becomes callable by `anon`.
- `run_notification_jobs()` (pg_cron, 07:00) now also writes one
  `INSTALLMENT_OVERDUE` notice per overdue installment for the CLIENT
  (deduplicated for ever by `notifications_dedupe`; seven-day tolerance
  window), deep-linking to the installment when published and to that
  month's coverage otherwise. `notifications.pushed_at` +
  `claim_notifications_to_push` (`for update skip locked`) and the
  `/api/cron/avisos` route (CRON_SECRET, 07:10) carry the push out
  idempotently; push copy stays free of amounts and dates.
- Schema version `v1.5-2026-09-19`; `payment_receipt_links` excluded from the
  backup on purpose.

## 2026-09-19 · Fase 1: the interface that already existed, fixed (migration 0057)

- Installments are called «cuotas» everywhere the UI used to say «semana»;
  OWNER and CLIENT dashboards, timeline, Registrar pago, confirmation and
  payment detail read the same monthly figures; «Cobertura» is named as the
  navigation names it; responsive sweep at 320/375/390/430/768/1280.
- `0057_month_rate_of_the_month`: `month_summary.rate_minor` is the rate of
  the agreement whose installments the month holds (a paused earlier
  agreement used to lend its rate). No DML. Version `v1.4-2026-09-18`.
  Details in `docs/FASE1_ENTREGA.md`.

## 2026-09-18 · One canonical schema and read-only views (migrations 0055, 0056)

- `supabase/schema/` (11 files) replaces the 54-step chain and the baseline
  (archived under the tag `legacy-sql-0001-0054`); forward-only migrations
  from 0055. 0055 revokes the write privileges Supabase's default ACLs had
  given sessions on seven views; 0056 folds the consolidation (two FK indexes,
  a redundant index and two dead functions removed, faster `monthly_series` /
  `agreement_health`). Version `v1.3-2026-09-18`. `docs/SQL_CONSOLIDATION_2026-09-18.md`.

## 2026-09-18 · The agreement is monthly, in four installments; the CLIENT's extra (migration 0054)

- The rate is an amount per calendar month (300 €). Every month owes exactly
  its rate, split into four installments — days 1–7, 8–14, 15–21 and 22 to
  the last day — with a deterministic cent split (`app.installment_amount`);
  `billing_periods` rows are installments and a trigger refuses anything
  else. A started month has its four rows at once; unstarted months are a
  formula (`app.installment_of`, TS `installmentOf`). `monthly_obligations`
  is the derived monthly view (due / paid / pending). Rates change from the
  first of a month not started; Ajustes → Acuerdo speaks in months.
- The CLIENT may add a voluntary **extra** while signing: opt-in, «Sin extra»
  by default, booked with the signature in one transaction as its own ledger
  income (`EXTRA` source, `mirror_part`), never against the debt, never in
  FIFO. Refunds name base and extra apart; voids reverse both. OWNER: Finanzas
  → Extras (history, filters, metrics), dashboard line, payment detail with
  base / extra / total. CLIENT: sees base, extra and total on the payment and
  on each signature. Statement `v3` names installments («la cuota del…»).
- `supabase/maintenance/2026-09-17_monthly_history.sql`: July and August 2026
  become paid months (300 € / 300 €) through `settle_history` on real
  payments, September owes 300 € in four installments; the previous anchor
  reset is archived.

## 2026-09-17 · Periods on an anchor, rate from a period, September reset (migration 0053)

- A billing period is `agreements.starts_on + 7·n` for ever (no Monday, no
  end date): `app.period_index/period_start/period_bounds/is_period_start`,
  the generator walks the grid, a trigger refuses off-grid rows, `week_start`
  is gone; `month_key` = month of `starts_on` (kept by trigger). Same
  arithmetic in `src/shared/dates` (`periodOf`, `periodsBetween`), proven
  equal to SQL over six years. Cron for periods runs daily.
- `set_agreement_rate` accepts only a future period start; re-prices unstarted
  empty periods it covers; audits the previous amount. Ajustes → Acuerdo:
  «Tarifa actual … vigente desde», «Cambiar tarifa» → importe + periodo (por
  defecto el siguiente no iniciado) → confirmación con la frase exacta.
- Registrar pago: notice «Este pago supera actualmente el importe pendiente en
  X €» (the surplus stays as credit). Payment cards show the day only, never
  the technical 12:00 (`paid_at` is a date the OWNER chose).
- `supabase/maintenance/2026-09-17_reset_to_september.sql`: the trial data
  removed, July 300 € / August 300 € kept as historical money, the grid
  anchored on 2026-09-01; checked before and after, idempotent, rehearsed
  locally on a copy of production's path and covered by
  `anchored-periods.test.ts`.

## 2026-09-17 · SQL rework: canonical baseline (migration 0052)

- `supabase/baseline/`: the V1 schema in 11 domain files; `supabase/migrations/`
  stays as production's forward-only history. `0052_converge_to_baseline`
  makes a legacy database identical to the baseline (0 catalogue
  differences, identical golden financial snapshot). See
  docs/SQL_REWORK_CHANGELOG.md, docs/SQL_CONSOLIDATION_MAP.md,
  docs/SQL_PERFORMANCE.md, supabase/BASELINE.md.
- Dormant proposal/invitation surface and five dead helpers dropped; three
  redundant indexes dropped; FK indexes named deterministically; `currency`
  explicit; policies once-per-statement; sessions read-only on the money
  tables; `plan_payment_allocation`, `coverage_summary`, `month_summary` and
  the CLIENT views set-based (−76 % to −98 % on a 3-year dataset);
  `close_month` serialised per month; `app.schema_version()`.
- Tooling: `pnpm db:inventory`, `db:compare`, `db:golden`, `db:reset:legacy`;
  CI job «Legacy chain == canonical baseline»; preflight checks schema
  version and critical grants; restore skips retired tables with no rows.
- Production: 0051 and 0052 applied; `DATABASE_SSL_CA` set; deployed.

## 2026-09-16 · Final bug fix pack (migration 0051)

Seven fixes, each reproduced first, each with a regression test:

1. **A confirmation request dies with the money it describes** (0051). A
   refund left a PENDING request signable; now `record_refund` revokes it
   like `reallocate_payment` and `void_payment` do, the request snapshots the
   refunded total, `confirm_payment_request` / `confirm_payment_for_payment`
   refuse a stale snapshot (`payment_changed`) whatever the screen showed,
   the read models report `payment_changed_since` from the same
   `app.confirmation_payment_changed`, and the CLIENT pages never render the
   form for one. `confirmation-after-mutation.test.ts`.
2. **Database TLS is verified.** `src/shared/database/ssl.ts` is the one
   decision for the pool and every script: `DATABASE_SSL_CA` in production,
   refusal without it, `sslmode=no-verify` in the URL stripped, an explicit
   `DATABASE_SSL_INSECURE` outside production only. `ssl.test.ts`,
   `env.test.ts`, preflight «database TLS».
3. **Signing out releases the push subscription** — the browser unsubscribes
   (bounded, best effort) and the server forgets the endpoint before the
   session ends; nothing in it can keep someone signed in.
   `release.test.ts`, `sign-out-button.test.tsx`, hardening §push, E2E.
4. **The signature survives a rotation.** Strokes are kept as vectors in
   fractions of the pad and re-rendered on resize/orientation/DPR change; one
   observer, removed on unmount. `signature-pad.test.tsx`, E2E rotation.
5. **Reactions toggle in one statement** (delete-or-insert with `on conflict
   do nothing`): ten concurrent taps never 23505. `reaction-race.test.ts`.
6. **A closed month shows its snapshot**: `/informes/cierre` renders the
   `month_summary` stored at the close and lists what moved since as «Estado
   actual», labelled. `closure-snapshot-view.test.ts`.
7. **The CLIENT week page reads in parallel** after the week itself: the
   four independent reads and «visto» run at once (sequential depth 6 → 2).
   Local numbers, same dev server, median of 9: DB wall span 29 → 24 ms,
   TTFB 33 → 36 ms (noise on localhost; the saving is per network round
   trip on Vercel ↔ Supabase). Transactions and statements unchanged (6 / 19).

## 2026-09-16 · V1 closing (migration 0050)

- `0050_v1_lockdown_and_locks`: the dormant surface (payment proposals,
  invitations) is revoked from `authenticated`/`anon` at the database, so
  OWNER and CLIENT get `permission denied` even through PostgREST;
  `service_role` keeps it. `mark_viewed` no longer accepts `proposal`.
- Weeks are locked in one deterministic order before allocations are written
  (`app.lock_payment_periods`), from every function that moves allocations.
- Push subscriptions are registered through `register_push_subscription` /
  `remove_push_subscription` instead of a direct upsert.
- Balance views aggregate once per week; equality with `app.period_allocated`
  is tested row by row.
- Storage cleanup runs its three phases in isolation (`runStorageJobs`); a
  failing phase is reported in `phase_errors` and the route answers 500.
- The dossier PDF embeds at most 6 signature images and says how many were
  omitted and why.
- `noonInWorkspace` builds the paid/refunded timestamps in the workspace
  timezone (DST tests for Europe/Madrid).
- New tests: `tests/rls/v1-lockdown.test.ts`,
  `tests/integration/confirmation-changes-no-money.test.ts`,
  `tests/integration/period-allocated-equivalence.test.ts`,
  `src/modules/exports/dossier.test.ts`.

## 2026-09-16 · V1 surface: two fixed accounts, record first, confirm after

- Two fixed accounts: OWNER + CLIENT. Invitations: OUT OF V1 / dormant —
  `/invitacion/[token]` removed (404), `Ajustes → Personas` lists the two
  accounts only, the invitation actions, components and rate-limit rules are
  gone; `invitations`, `create_invitation`, `redeem_invitation`,
  `list_invitations` and `inspect_invitation` stay dormant in the schema.
- Payments are recorded by OWNER after external receipt: `/pagos/nuevo` has one
  primary action, «Registrar pago», and lands on the payment where «Solicitar
  confirmación» lives.
- Payment proposals: OUT OF V1 / dormant — no proposal button, no proposal
  lists on `/pagos`, `/panel`, `/cliente` or `/cliente/pagos`,
  `/cliente/pagos/propuestas/[id]` removed (404), no proposal notifications or
  pushes, no proof-of-payment upload (it only existed on the proposal path).
  `payment_proposals`, `propose_payment`, `accept_payment_proposal`,
  `reject_payment_proposal`, `cancel_payment_proposal` and
  `client_payment_proposals` stay dormant; their integration tests remain so
  the migrations stay coherent.
- Payment confirmations are optional evidence after payment registration:
  unchanged (token, in-app, link, signature, snapshot, expiry, revocation,
  RLS, private storage, audit, tests).


## 2026-09-15 · Final hardening (migrations 0048–0049)

See `AUDIT_2026-09-15.md`. Upload tickets replace caller-supplied signature
and file metadata; receipt sharing moves to the link; report blocks and
comment replies are checked in SQL; `delete_comment` (deletion never worked);
operational mode; `/salud`; `job_runs`; recovery drill with real bytes;
papelera with restore; «visto»; expired-link request; payment proof on
proposals; payment dossier PDF; rate simulator; Web Push (env-gated);
proposal identity; schema ceilings; `uuid` override; image optimiser off.


v3 is one codebase built from two. Neither was a draft: both had passing gates
and both claimed the same feature list. They disagreed about how to get there,
so the merge is a series of decisions, not a union of files.

## The two inputs

| | **A** — `anotadorpagoslimpio` | **B** — `PAGOS ASTRA` |
|---|---|---|
| Size | 15.8k lines of `src`, 5.8k of SQL, 3.6k of tests | 6.4k lines, 0.5k of SQL, 1.5k of tests |
| Shape | modular monolith, `src/modules/*`, 16 modules | flat `app/ components/ lib/` |
| Schema | 29 migrations, 41 tables | 13 migrations, 29 tables |
| Money | integer minor units | `NUMERIC(14,2)` |
| Database | direct PostgreSQL under RLS (ADR-014) | Supabase RPC commands and queries |
| Gates run | 54 unit · 105 integration · 105 RLS · 86 E2E | 47 unit · 29 SQL · 9 live · 15 E2E |

## The decision

**A is the base.** It is not merely larger: it has a separate CLIENT portal, an
invitation backend, workspaces and memberships, a PWA with an offline shell, a
scheduled storage cleanup, a deployment preflight, fourteen ADRs and roughly
three times the assertions. Rebuilding that on B's flat structure would have
been a rewrite pretending to be a merge.

Integer minor units decided the schema question on their own. `NUMERIC(14,2)`
arrives in JavaScript as a string or as a float, and the second one is a bug
waiting for a number that does not divide by three.

**What B did better, and what came across.**

| From B | Why |
|---|---|
| `/configuracion` | A's `publicEnv` threw at module load, so a machine with no `.env.local` got a stack trace on every route. It is now validated on first access, and the middleware serves a page that says what is missing. |
| `pnpm check:env` | B's `check-environment` answered "can this machine run the app?" without touching a service. A only had `preflight`, which needs a live deployment. Both now exist, and `check:env` shares its source of truth with `/configuracion`. |
| `pnpm backup` / `pnpm restore` | A's RECOVERY.md described a restore in prose and shipped no script. B had one. |
| `pnpm package` | Builds the deliverable ZIP and refuses if a value from `.env.local` turns up in a file. A `.gitignore` protects a repository; this protects an attachment. |
| `.github/workflows/ci.yml` | A had no CI at all. |
| `--accounts-only` | B's `SEED_ACCOUNTS_ONLY`, which a restore needs: the identities first, the workspace from the backup. |

**What was left in B.** Its 1238-line hand-written stylesheet, against A's
150-line Tailwind v4 token system; its RPC command/query layer, which A's module
boundaries already provide; its PGlite harness, which cannot host `pg_cron` and
was not worth splitting the test setup for.

## What v3 adds that neither had

**Four flows that existed in SQL and nowhere else.** A shipped
`void_billing_period`, `void_finance_transaction`, `delete_attachment` and the
whole invitation backend, each tested, each reachable from a database client and
from no screen. v3 puts them on screens:

- **Anular semana** — on the week, and only while nothing is allocated to it.
- **Anular movimiento** — on Ingresos and Gastos, never on a movement that
  belongs to a payment and never in the dashboard's summary.
- **Borrar archivo** — removing an attachment from a draft now deletes it,
  unless another block still uses it or it reached a publication. Before this,
  the nightly cleanup job had nothing it could ever collect.
- **Invitaciones** — Ajustes → Personas can issue and revoke one, and shows the
  link exactly once, when `FEATURE_INVITATIONS=true`.

Six integration tests cover the two `void_*` paths, which had none.

**A login that told everyone their password was wrong.** `.env.example` ships
`AUTH_PROVIDER=""` and `STORAGE_PROVIDER=""` for the reader to fill in. dotenv
passes those through as `''`, the environment schema's enums rejected them, and
the throw happened inside the first database call — which `signInAction` catches
and reports as *"Email o contraseña incorrectos"*, the deliberately generic
message that exists so the form cannot be used to discover accounts. Anyone who
copied the example file verbatim could not log in and was told the password was
wrong. A blank variable is now an absent variable, and `src/shared/env/env.test.ts`
is that bug written down.

It was found by running the end-to-end suite, which failed in its global setup.
It would not have been found by reading the code.

**A production bug in A's manifest.** `pg`, `exceljs`, `archiver` and
`@react-pdf/renderer` were `devDependencies` and imported at runtime. Any
install that omits dev dependencies would have built an application whose
database pool and every export were missing.

**A backup that contains the evidence.** A's in-app export carried the paths and
hashes of the attachments and signatures, not the bytes. `pnpm backup` writes
both, checks each file against the `sha256` the database recorded, and names it
by that hash. `pnpm restore` puts it back in one transaction, re-checking the
invariants before it commits.

## What the drill found

The restore was not written and declared done; it was run. In order, it hit:

1. Importing the format tag from `backup.ts` executed that script's `main()`.
2. An invariant that does not hold in this schema — A's ledger is not
   double-entry per transaction — which was mine, and was removed.
3. `profiles` references `auth.users`, which belongs to Supabase and cannot be
   carried between projects. Identities are now matched by email and every
   reference rewritten, so a backup restores into a *different* project.
4. `billing_periods.month_key` is generated; `overriding system value` does not
   cover generated columns. The column list is now read from the catalogue.
5. `finance_transactions` and `income_expectations` reference each other, so no
   insertion order can satisfy every foreign key. The keys are dropped and
   re-added inside the transaction, which validates the restored rows as a side
   effect.

Source and restore then agreed exactly: 5 payments · 37500 · 7 allocations ·
17 entries · ledger 121697 · balances 121697 · 6 versions · 26 audit events.
