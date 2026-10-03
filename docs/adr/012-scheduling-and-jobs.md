# ADR-012 — pg_cron for SQL jobs, one Vercel Cron route for Storage

**Status:** accepted · 2026-08-26

## Context
Weekly period generation and reminders must run reliably and idempotently
(§31–§34), and Storage cleanup (§199) needs an API that SQL cannot call.

## Decision
- All pure-SQL automations run in `pg_cron` inside Supabase Postgres, calling
  the same idempotent functions the app calls. No HTTP, no secrets, no cold
  starts, no cost.
- `ensure_billing_periods` is *also* invoked on OWNER dashboard load, so the app
  self-heals if the scheduler ever misses a tick. Idempotency makes the double
  invocation harmless.
- Storage/export purging runs as `/api/cron/storage-cleanup`, authenticated by
  `CRON_SECRET`, scheduled by Vercel Cron and manually triggerable from
  Ajustes → Mantenimiento.

## Consequences
Business logic never lives in a scheduler. Moving to another scheduler later is
a configuration change.
