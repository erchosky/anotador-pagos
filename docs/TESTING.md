# TESTING

Tooling: **Vitest** (unit + integration against a real PostgreSQL 16),
**Playwright** (E2E + visual), **node-postgres** for RLS impersonation tests.
No mocked database in integration tests — a real Postgres runs the migrations.

## 0. Environments

- Local: Homebrew `postgresql@16` (Docker is not available on this machine, so
  the local Supabase stack is not used — see INFRASTRUCTURE §Local).
  A bootstrap script creates the Supabase-compatible roles (`anon`,
  `authenticated`, `service_role`), the `auth` schema shim and the extensions,
  then applies the canonical schema (`supabase/schema/*`) and any forward
  migration it does not include yet; CI rebuilds the schema from scratch and
  compares it with `supabase/schema/inventory.lock.json` and
  `golden.lock.json` (supabase/SCHEMA.md).
- CI: the same script against a Postgres 16 service container.
- Cloud: a dedicated Supabase *staging* project for E2E and RLS smoke tests.

RLS tests impersonate a user with:
```sql
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"<user-uuid>","role":"authenticated"}';
```

## 1. Coverage matrix

| Feature | Unit | Integration | RLS | E2E | Visual |
|---|---|---|---|---|---|
| Money helpers (parse/format/round) | ✅ | | | | |
| Week generation, gaps, pauses, rates | ✅ | ✅ | | ✅ | |
| Month assignment (BR-32) | ✅ | ✅ | | | |
| Period status derivation (BR-34) | ✅ | ✅ | | ✅ | |
| Auto-allocation (FIFO, partial, remainder) | ✅ | ✅ | | ✅ | |
| Manual allocation editing | ✅ | ✅ | | ✅ | |
| Payment → ledger mirror | | ✅ | | ✅ | |
| Refunds and reversals | ✅ | ✅ | | ✅ | |
| Void payment | | ✅ | | | |
| Idempotency keys | | ✅ | | ✅ | |
| Rate versioning and freezing | ✅ | ✅ | | ✅ | |
| Opening balance | | ✅ | | | |
| Expenses + source allocations (FIFO/manual) | ✅ | ✅ | | ✅ | |
| Transfers preserving source | ✅ | ✅ | | ✅ | |
| Reconciliation adjustments | ✅ | ✅ | | | |
| Draft edit + optimistic concurrency | ✅ | ✅ | | ✅ | |
| Publish / republish / withdraw | | ✅ | ✅ | ✅ | ✅ |
| Attachment versions frozen in publications | | ✅ | ✅ | | |
| Comments / reactions | | ✅ | ✅ | ✅ | |
| Notifications + dedupe | | ✅ | ✅ | ✅ | |
| Monthly closure + reopen | | ✅ | ✅ | ✅ | |
| Analytics measures (BR-90) | ✅ | ✅ | | | ✅ |
| Exports PDF/XLSX/CSV | ✅ | ✅ | ✅ | ✅ | |
| Storage signed URLs + cleanup | | ✅ | ✅ | | |
| Automations idempotency | | ✅ | | | |
| Payment confirmation by link | ✅ | ✅ | ✅ | ✅ | |
| Permission matrix (every row) | | | ✅ | ✅ | |
| Debt per week: covered · pending · overpaid (A 150/75 + B 0/75) | | ✅ | | ✅ | |
| Reallocation ↔ confirmations (pending revoked, signed kept) | | ✅ | | | |
| Closed months: past only, tz, dated money frozen, coverage not | | ✅ | | ✅ | |
| Historical payments: idempotent import, date precision, month totals | ✅ | ✅ | | | |
| Coverage calendar: paid-through, gaps, cross-month once | ✅ | ✅ | | ✅ | |
| Files on payments/movements, CLIENT A/B, withdraw, unlink | | ✅ | | | |
| Owner notes unreachable by the CLIENT (table, views, RPC) | | ✅ | | | |
| Editor autosave: debounce, states, conflict, recovery, clone | ✅ (dom) | ✅ | | ✅ | |
| Notification markup: link + separate «Leído», deep link per role | ✅ (dom) | | ✅ | | |
| MoneyInput sync, blank money, CSV injection, path traversal, login rules, filters | ✅ | | | | |
| CLIENT A / CLIENT B isolation per agreement | | ✅ | ✅ | ✅ | |

## 2. Invariant property tests

Randomised sequences of operations (payments, refunds, expenses, transfers,
adjustments) must always end with:

- `account_balance = Σ entries`
- `Σ remaining lots per account = account_balance`
- every outflow fully funded, no lot over-consumed
- `Σ net allocations ≤ payment amount`
- cached `billing_periods.status` = derived status for every row

## 3. RLS negative suite (§205, §208)

For each of `finance_transactions, finance_entries, accounts, income_sources,
expense_categories, funding_lots, source_allocations, audit_events,
weekly_reports, weekly_report_blocks, monthly_closures, app_settings,
exports (private), payment_confirmation_requests,
payment_confirmation_request_lines, payment_confirmations`:

- CLIENT `SELECT` → 0 rows
- CLIENT `INSERT/UPDATE/DELETE` → error

The dormant objects (`invitations`, `payment_proposals`,
`client_payment_proposals` and their eight functions) are stricter since 0050:
OWNER, CLIENT and `anon` get `permission denied` before any row or rule is
reached (`tests/rls/v1-lockdown.test.ts`); only `service_role` keeps them.
`tests/integration/confirmation-changes-no-money.test.ts` snapshots every
financial table and derived figure before and after a CLIENT signs and
requires byte-for-byte equality; `period-allocated-equivalence.test.ts`
checks the 0050 balance views against `app.period_allocated` row by row.
- CLIENT reading a `DRAFT` or `WITHDRAWN` version → 0 rows
- CLIENT reading another agreement's data → 0 rows
- anonymous role → 0 rows everywhere

Confirmations get their own file (`tests/rls/confirmations.test.ts`) because the
question there is not "which workspace" but "which person": the named CLIENT can
read and sign, the OWNER can create, revoke and read but **cannot** sign in
their client's name, a third account holding the token sees nothing, an
anonymous visitor is refused, and neither side can edit the frozen snapshot.

Plus HTTP-level tests: CLIENT requesting `/finance`, `/ajustes`, `/actividad`,
private export routes and private signed-URL endpoints → redirect/403, **never**
data in the payload or in server-rendered HTML (§220).

## 4. E2E (Playwright)

`pnpm test:e2e` runs 67 tests per project across two — **movil** (WebKit, iPhone 14)
and **escritorio** (Chromium, 1440×900) — against the development providers and
the local PostgreSQL, so no cloud credentials are needed (ADR-014).

The database is seeded once in `globalSetup`, which also signs each role in
**once** and stores the session. Logging in per test would trip the app's own
rate limit (five attempts per email per quarter of an hour), and weakening a
real protection to suit the tests would be the wrong trade; one test still
exercises the login form itself, from a context with the stored state cleared.

**OWNER (§206)** — `tests/e2e/owner.spec.ts`: dashboard → write a week → preview
as CLIENT → publish → register a 150 € payment and see it split across weeks →
record an expense and see which income funds it → download the monthly PDF and
the workbook → close a month and reopen it → open "Ver como cliente".

**CLIENT (§207)** — `tests/e2e/client.spec.ts`: dashboard figures → open a
published week → comment and react → download its own report → change its name →
sign in through the login screen.

**Permissions (§208)** — `tests/e2e/permissions.spec.ts`: the CLIENT is bounced
from all thirteen private routes, gets 403 on every private export, and no
private figure appears in any page payload; the OWNER is bounced from the CLIENT
routes; a visitor with no session always lands on the login screen — carrying
the page they were trying to reach, so a link sent by message survives the round
trip — and finds neither a sign-up nor an invitation page anywhere.

**Confirmation (§48)** — `tests/e2e/confirmations.spec.ts`: the OWNER records a
payment, asks for a confirmation and copies the link that is shown exactly once;
a separate CLIENT context opens that link, finds the button disabled until both
the signature and the checkbox are done, signs on the canvas and confirms;
reopening the link shows the outcome instead of the form; the OWNER reloads,
sees the confirmed badge and opens the stored signature.

Assertions target the state a page settles into rather than the toast that
flashes past, and every screen is checked for horizontal overflow.

## 5. Visual QA (§201)

Playwright screenshots committed as artefacts for:
`owner-mobile-dashboard`, `client-mobile-dashboard`, `owner-desktop-dashboard`,
`week-mobile`, `finance-mobile`, `dark-mode-owner`, plus overflow detection
(`document.scrollingElement.scrollWidth > innerWidth` must be false) at 375,
768 and 1440 px.

## 6. Build gates (§209)

A phase is not finished until: `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`,
`pnpm test:integration`, `pnpm test:rls`, `pnpm build` all pass. E2E and visual
run at phase boundaries and before deployment.
