# ADR-011 — Critical money operations are PostgreSQL functions

**Status:** accepted · 2026-08-26

## Context
`recordPayment` must write a payment, its allocations, a ledger transaction, an
entry, a funding lot, an audit event and a notification **atomically** (§44).
`supabase-js` issues one HTTP request per statement and cannot span a
transaction, and doing this from the app would leave partial state on failure.

## Decision
Each critical operation is a single PL/pgSQL function called via RPC:
`record_payment`, `record_refund`, `void_payment`, `record_income`,
`record_expense`, `record_transfer`, `reconcile_account`,
`publish_weekly_report`, `withdraw_publication`, `close_month`, `reopen_month`,
`ensure_billing_periods`. Each takes a `p_idempotency_key`, performs its own
permission check, takes the row locks it needs, and raises typed errors mapped
to Spanish messages in the server layer.

Reads stay in TypeScript (views + `queries/`), so the system remains readable —
only the parts that need atomicity live in SQL (§211).

## Consequences
True all-or-nothing semantics, idempotent retries, and identical behaviour
whether called by the app, by `pg_cron` or by a test. Cost: SQL is harder to
refactor than TypeScript, so functions stay small, are versioned in
`supabase/migrations`, and are covered by integration tests.
