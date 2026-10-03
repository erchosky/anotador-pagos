# IMPLEMENTATION_PLAN

Each phase ends with the build gates in TESTING §6 green and PROJECT_STATUS.md
updated. Phases 0–2 are complete before the mandatory checkpoint; nothing after
it starts until the data model is approved.

## Phase 0 — Reconnaissance ✅
Empty working directory, no prior code to preserve; git initialised; toolchain
verified (Node 22.23.2, pnpm 11.21.0, PostgreSQL 16 local, **no Docker**, no
Supabase CLI installed); dependency versions checked against the registry.

## Phase 1 — Product documentation ✅
This `docs/` tree + ADRs; contradictions resolved in OPEN_QUESTIONS.md.

## Phase 2 — Data model & ERD ✅ → **CHECKPOINT (approval required)**

## Phases 3–19 — all delivered

Every phase below shipped and is covered by the gates in PROJECT_STATUS.md.
They are kept as a record of what was built, not as a to-do list.

| Phase | What landed |
|---|---|
| 3 Foundation | Next 16, TS strict, Tailwind 4 tokens, module structure, `shared/` |
| 4 Database | 29 migrations, 41 tables, views, RPCs, RLS, seeds |
| 5 Auth | Supabase and development providers, guards, rate limiting, account script |
| 6 Billing | agreements, versioned rates, pauses, idempotent period generation |
| 7 Weekly reports | block editor, optimistic concurrency, publish / withdraw, versions |
| 8 Payments | allocation preview, partial, multi-week, refunds, voids, idempotency |
| 9 Finance | accounts, FIFO funding, income with fees, transfers, reconciliation |
| 10 Dashboards | OWNER and CLIENT |
| 11 Comments & reactions | on published weeks |
| 12 Notifications | inbox, read / read-all, dedupe |
| 13 Analytics | monthly series, breakdowns, agreement health |
| 14 Reports & exports | PDF ×2, XLSX, CSV, backup ZIP |
| 15 PWA | manifest, icons, offline page, shell service worker |
| 16 Hardening | CSP nonce, headers, rate limits, env validation |
| 17 QA | 53 unit, 105 integration, 105 RLS, 84 E2E |
| 18 Deployment | **not done** — needs Supabase credentials |
| 19 Final review | done as the audit and the simplification pass |

## Phase 20 — Simplification pass (done)

The app had grown to nine navigation entries and thirty-seven routes because
the specification allowed it, not because two people needed it. This pass cut
it back:

- Navigation: nine desktop entries down to five, with a quiet secondary group.
- `/analiticas` folded into `/informes`; three report destinations became one.
- `/finanzas/categorias` and `/finanzas/fuentes` were orphans reachable only by
  typing the URL; merged into `/ajustes/categorias-y-fuentes`.
- The invitation manager left the interface; accounts are created with
  `pnpm account:create`.
- `Ajustes → Personas` became two rows: name, email, role, state.
- The dashboard went from seven sections to five and lost its accounting
  vocabulary.
- Payment and expense forms open on the account and method last used.

## What is left before production

1. A Supabase project: URL, anon key, service role key, database URL.
2. `pnpm db:push` (or apply `supabase/migrations` in order) against it.
3. `pnpm account:create --role owner …` then `--role client …`.
4. Storage buckets `attachments`, `thumbnails`, `exports`, all private.
5. `pg_cron` enabled so `0022_cron.sql` schedules the automations.
6. Vercel: environment variables, and a cron entry for the storage cleanup route.
7. Re-run the gates against the deployed environment.

---

# Original phase detail

## Phase 3 — Foundation
Next 16 + TS strict + Tailwind 4 + design tokens; module structure; `shared/`
(env, money, dates, errors, logging, validation, permissions, ui); Supabase
clients (browser/server/service); base layouts; theming; PWA shell.

## Phase 4 — Database
Migrations (extensions, enums, tables, constraints, indexes), views, RPC
functions, RLS policies, seeds (dev only), local bootstrap script, RLS test
harness.

## Phase 5 — Auth & permissions
Owner bootstrap script, login, invitation flow, route guards, session
management, optional TOTP, rate limiting, `requireOwner/requireMember`.

## Phase 6 — Billing
Agreements, versioned rates, pauses, period generation (`ensure_billing_periods`
+ `pg_cron`), timeline UI, derived statuses.

## Phase 7 — Weekly reports
Block editor, autosave with optimistic concurrency, attachments, preview as
CLIENT, publish / republish / withdraw, version history.

## Phase 8 — Payments
Payment form, auto-allocation preview, manual allocation editor, partial and
multi-week, refunds, voids, idempotency, receipts.

## Phase 9 — Finance
Accounts + opening balances, sources, categories, income (incl. Twitch
expectations), expenses with FIFO/manual funding, transfers with lineage,
reconciliation, ledger views.

## Phase 10 — Dashboards
OWNER (professional + personal + sources + activity) and CLIENT (generated /
paid / outstanding + latest week).

## Phase 11 — Comments & reactions

## Phase 12 — Notifications (in-app centre, dedupe, badges)

## Phase 13 — Analytics (monthly, annual, agreement health, charts that answer a question)

## Phase 14 — Reports & exports (PDF, XLSX, CSV, backup ZIP; ICS if time allows)

## Phase 15 — PWA (manifest, icons, install, offline shell, CLIENT read cache)

## Phase 16 — Hardening (CSP/headers, storage lifecycle, rate limits, dependency audit)

## Phase 17 — QA (unit, integration, RLS, E2E, visual, screen checklist)

## Phase 18 — Deployment (Supabase prod, Vercel envs, migrations, cron, storage, secrets)

## Phase 19 — Final review (security, correctness, UX, mobile, performance, cost, backups, docs)
