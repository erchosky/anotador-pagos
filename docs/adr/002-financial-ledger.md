# ADR-002 — Double-entry ledger with derived balances and funding lots

**Status:** accepted · 2026-08-26

## Context
The spec requires: balances derived from the ledger (§75), an opening balance
for pre-existing money (§74), transfers that are neither income nor expense but
preserve the origin of the money (§95/§96), and the ability to answer *"of this
75 € income, how much is left?"* (§90).

A single flat `finance_transactions` table with an `account_id` cannot express a
transfer as one balancing movement, and an `accounts.opening_balance` column
contradicts derived balances and cannot be consumed by FIFO funding.

## Decision
Three layers:

1. **`finance_transactions`** — the business header (type, date, description,
   category/source, links, gross/fee/net).
2. **`finance_entries`** — signed ledger lines per account. Income = 1 line,
   expense = 1 line, transfer = 2 lines summing to zero. `account_balance` is
   `Σ entries` of active transactions — the only source of truth.
3. **`funding_lots` + `source_allocations`** — an inventory of money parcels per
   (account, source) and their consumption. Inflows create lots; outflows
   consume them (FIFO by default, manual override). Transfers consume origin
   lots and create destination lots that inherit the source and lineage.

The opening balance is an `OPENING` transaction attributed to the system source
*Saldo inicial / desconocido*, so historical money is spendable and auditable
like any other.

## Consequences
More tables and stricter invariants, enforced by deferred constraint triggers
and row locks. In exchange: transfers, refunds and reconciliation all fall out
of the same primitives, and "where did this money come from" is a query, not a
guess. A materialized balance cache can be added later behind the existing view.
