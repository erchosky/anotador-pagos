# ADR-009 — Refunds and reversals instead of edits or deletes

**Status:** accepted · 2026-08-26

## Context
Money history must be preserved (§46–§48, §145, §146) while still allowing the
OWNER to correct mistakes and record returned money.

## Decision
Three distinct semantics, never conflated:

| Case | Mechanism |
|---|---|
| Money was returned to the CLIENT | `payments` row `kind = REFUND` referencing the original + `REVERSAL` allocations + a `REFUND` ledger transaction |
| The record itself was wrong | `status = VOIDED` on the original + full reversal of allocations, ledger entries and lot consumption |
| A ledger effect must be undone | `REVERSAL` transaction referencing `reverses_transaction_id`, mirroring the original entries |

Nothing is deleted, no amount is edited in place, and no negative allocation is
ever written. `Σ refunds ≤ original amount` is enforced under a row lock.

## Consequences
Every figure remains reconstructable, the audit trail is complete, and
"corrección" versus "devolución" stays visible to the OWNER instead of being
flattened into an edit.
