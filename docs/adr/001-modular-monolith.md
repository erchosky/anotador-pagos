# ADR-001 — Modular monolith

**Status:** accepted · 2026-08-26

## Context
Two users, one product, one team of one. The domain is small but the rules are
strict. Microservices would add deployment, transactional and observability cost
with no benefit; a flat Next.js app would dissolve the domain into `utils.ts`.

## Decision
A **modular monolith** deployed as a single Next.js application:

```
src/app/                  routing + layouts only
src/modules/<domain>/     domain/ services/ repositories/ queries/ actions/
                          schemas/ types/ components/ tests/
src/shared/               database auth permissions validation errors logging
                          money dates ui
```
Rules: a module never imports another module's `repositories/`; cross-module
access goes through `services/` or `queries/`. No file over ~300 lines of
business logic; no `utils.ts` dumping ground. Folders are created only when a
module actually needs them.

## Consequences
Single transaction boundary, single deploy, trivial local development. If a part
ever needs to scale independently, module boundaries are already the seams.
