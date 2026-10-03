# Final V1 audit — 2026-09-17

Scope, by decision: P0/P1 only — security, financial integrity, confirmation
integrity, RLS and permissions, concurrency, backup/restore, production
blockers. Not features, not UX. Performed on commit `f20f377` against the
canonical baseline and against the legacy chain at 0052 (identical
catalogue: `pnpm db:compare` → 0 differences), and against production
`fzijqtlsgtraeloinwzq` after 0051 and 0052 were applied.

| Severity | Count |
|---|---:|
| P0 (money moves wrongly, data loss, anyone reads what they must not) | **0** |
| P1 (an invariant can be broken by a reachable path) | **0** |
| P2 (fixed in this pass or accepted with reason) | 3 fixed, 4 accepted |

## What was checked, and how

### Security

| Check | Result | Evidence |
|---|---|---|
| Every table has RLS and at least one policy | PASS | preflight «row level security» (44 tables local, 43 in production — production keeps its ledger in `supabase_migrations`) |
| Nothing callable by `anon` or PUBLIC in `public`/`app` | PASS | preflight «critical grants»; production query: 0 |
| Every `SECURITY DEFINER` function pins `search_path` | PASS | production query: 0 without it |
| Sessions cannot write the 27 money/evidence/configuration tables | PASS | production: 0 writable; `columns.test.ts`, `permissions.test.ts` (`permission denied`) |
| Dormant surface (proposals, invitations) absent | PASS | production: 0 relations, `does not exist` for OWNER and CLIENT; `v1-lockdown.test.ts` |
| CLIENT reads nothing of the OWNER's finances | PASS | production as CLIENT: `finance_transactions` 0, `account_balances` 0; `client-isolation.test.ts` (13 views, A/B never overlap) |
| Database TLS verified in production | PASS | `DATABASE_SSL_CA` set (Supabase Root 2021 CA, sha256 `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`); the deployed app resolved a username through the pool (login probe → «Usuario o contraseña incorrectos», no `db.ssl`/pool error in the runtime logs) |
| Column-level grants preserved (`notifications.read_at`, comment and profile columns) | PASS | production `information_schema.column_privileges`; the first baseline draft lost them, `columns.test.ts` caught it, the inventory now compares them |
| Extension functions (citext…) still executable after the revoke sweep | PASS | `texticregexeq` executable; `columns.test.ts` username case |
| Secrets in the tree | PASS | scan of the tracked tree and of the ZIP: only placeholders (`.env.example`, `<password>` in docs) |
| `pnpm audit` | 2 high, both accepted | `sharp` via `next` (image optimiser off, `next/image` unused) → not exploitable at runtime; `js-yaml` via `eslint` → dev only |

### Financial integrity

| Check | Result | Evidence |
|---|---|---|
| Legacy@0051, legacy@0052 and baseline produce the same money | PASS | `golden-dataset.ts`: byte-identical snapshot (periods, payments, allocations, balances, transactions, entries, lots, source allocations, monthly summaries, CLIENT summaries, coverage, closures, confirmations) |
| The rewritten `plan_payment_allocation`, `coverage_summary`, `month_summary` return identical results | PASS | 39 months × 5 amounts × coverage compared before/after on the 3-year dataset |
| The rewritten CLIENT views return identical rows | PASS | 13 views, md5 of every row before/after on 159 weeks |
| Ledger invariants under concurrency | PASS | `concurrency-ledger.test.ts`: 10 transfers at once balance to the cent; FIFO never over-consumes; `hardening-0048.test.ts`: refunds never exceed, reallocations end in one valid state, deadlock 0/20 |
| Money is integer minor units everywhere | PASS | every money column is `money_minor` (bigint domain); `create-account` now parses through `parseMoneyInput` |
| Restore of a legacy-format backup onto the baseline | PASS | 3-year backup (46 tables incl. the two retired, 0 rows in them) restored: 2088 rows, identical totals, invariants and hashes verified |

### Confirmation integrity

| Check | Result | Evidence |
|---|---|---|
| A signature changes no money | PASS | `confirmation-changes-no-money.test.ts` (3 shapes, byte-identical financial state); production smoke inside `ROLLBACK`: `financial_state_before == after` = true |
| A refund, a new split or a void kills a pending request; a stale snapshot cannot be signed by any path | PASS | `confirmation-after-mutation.test.ts` (6 cases incl. a request left PENDING by hand → `payment_changed`); production smoke: after a refund → `REVOKED`, `can_confirm=false`, `payment_changed_since=true`, signature `request_revoked` |
| One ticket, two signatures at once → one confirmation | PASS | `concurrency-ledger.test.ts` |
| OWNER cannot sign; anon cannot read the link; signing twice refused | PASS | production smoke (2026-09-16) |

### Concurrency (P2 found and fixed in this pass)

- **`close_month` under concurrent calls wrote N closure events** (one closure
  row, but N `CLOSED` events and the snapshot overwritten by the last
  committer). Fixed: a per-(workspace, month) advisory transaction lock before
  the already-closed check; `concurrency-ledger.test.ts` (5 at once → 1
  closure, 1 event, 4 × `already_closed`). In the baseline and in 0052;
  live in production.

### Backup / restore

- Recovery drill with real bytes: PASS (integration suite, both paths).
- Legacy-format backup → baseline: PASS (above). Retired tables with rows would
  refuse the restore (`retiredInBackup`, unit-tested) — nothing is lost silently.

### Production

| Check | Result |
|---|---|
| Migrations | ledger 56 rows, last `0051_confirmation_dies_with_the_money`, `0052_converge_to_baseline`; `app.schema_version()` = `v1.0-2026-09-16` |
| Data after 0052 | 7 payments / 560 000 minor, 12 allocations, 7 entries, balances 60 000, 21 audit rows — unchanged |
| Deployment | `anotador-pagos-v3` production, commit `f20f377`, Ready; `/` → `/entrar`, private routes 307 to login, dormant routes 404, exports and cron 401 without credentials, CSP nonce / HSTS / `X-Frame-Options: DENY` present |

## P2 — fixed in this pass

1. `close_month` concurrency (above).
2. `create-account --weekly` parsed money with `Math.round(Number(x) * 100)` (NaN on `75,50`) → canonical parser.
3. Payments list month filter was non-sargable → range on `paid_at` (equivalence test).

## P2 — accepted, with reason

1. **Enum values of the retired surface remain** (`PAYMENT_PROPOSED`, `…_REJECTED`, `…_CANCELLED`, `PAYMENT_PROOF`): removing an enum value rewrites the column type; no row uses them; zero cost.
2. **The Supabase root CA was taken from the live TLS chain** of `aws-0-eu-central-1.pooler.supabase.com` (subject `Supabase Root 2021 CA`, valid to 2031-04-26, verifies the pooler chain), because the dashboard download is not reachable from here. Cross-check the fingerprint above against Project Settings → Database → SSL configuration once; if it differs, replace `DATABASE_SSL_CA`.
3. **`payments` list runs three scalar helpers per row** (26 rows a page, ~1.5 ms): a set-based rewrite is not worth its risk in V1.
4. **Supabase advisor warnings**: 13 `security_definer_view` (intentional CLIENT read models), 3 extensions in `public`, leaked-password protection off (an Auth dashboard setting), 57 `authenticated_security_definer_function_executable` (every RPC checks `auth.uid()` and membership itself).

## Known accepted risks (unchanged from PROJECT_STATUS.md)

- Web Push is env-gated: `VAPID_*` are not set in production, so no push is
  sent; nothing else depends on it.
- One E2E test is flaky on WebKit only (`permissions.spec.ts:96`, a
  navigation stall in the driver; passes on retry; the redirect it asserts is
  a server 307 also covered by `curl`).
- Exports are built in memory (EXPORTS.md, FUTURE).

## Production blockers

None. The remaining human steps are not blockers: an OWNER/CLIENT walk
through the deployed UI with the real accounts (no credentials were
available to this session; the same flows were exercised in production at
the RPC level and in the browser on the local build), and the one-time
fingerprint cross-check of the CA.
