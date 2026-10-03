# ADR-007 — Integer minor units everywhere

**Status:** accepted · 2026-08-26

## Context
Floating point money is a correctness bug waiting to happen, and mixing
`numeric` and integers across tables makes aggregation inconsistent (§18).

## Decision
All monetary values are `bigint` minor units (cents), always beside a `currency`
column constrained to `'EUR'` in V1. Conversion and formatting exist only in
`shared/money` (`formatMoney`, `parseMoneyInput`, `minorToMajor`,
`majorToMinor`). Percentages/fees are computed on integers with explicit
rounding, and every split (e.g. allocation proposals) is checked to sum exactly
to the original amount. A lint rule forbids arithmetic on money outside the
module.

## Consequences
No rounding drift, exact equality checks in tests, and XLSX exports that write
real numbers in major units at the presentation boundary only.
