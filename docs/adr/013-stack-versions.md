# ADR-013 — Stack and version choices

**Status:** accepted · 2026-08-26 (revisit before deployment)

## Context
The spec requires checking current stable versions and avoiding abandoned or
obsolete packages (§11). Registry check performed 2026-08-26.

## Decision
Next 16.3.3 / React 19.2.8 / TypeScript 5.9.3 / Tailwind 4.3.3 /
`@supabase/supabase-js` 2.112.4 / `@supabase/ssr` 0.12.5 / Zod 4.4.3 /
Vitest 4.1.11 / Playwright 1.62.1 / `@react-pdf/renderer` 4.8.1 / `exceljs` 4.4.0.

Notable calls:
- **TypeScript is pinned to 5.9.3, not the newer 7.0.2.** TypeScript 7 is the
  current `latest`, and the compiler itself worked, but `typescript-eslint@8`
  (a hard dependency of `eslint-config-next@16`) refuses to load against the
  TS 7 API, so `pnpm lint` could not run at all. Given the choice between a
  faster compiler and type-aware linting on a money-handling codebase, linting
  wins. `typescript-eslint` supports `>=4.8.4 <6.1.0`; revisit when it adds
  TS 7 support (typescript-eslint#10940). The codebase uses no version-specific
  syntax, so the pin is a one-line change either way.
- **No ORM** in the primary path: the security model lives in RLS and RPCs, and
  an ORM would either bypass or duplicate it. Typed access uses generated
  Supabase types plus hand-written query modules.
- **`@react-pdf/renderer` over Puppeteer**: no Chromium download, far lower
  memory and cold-start cost on serverless (§222).
- **No Redis**: rate limiting fits in a Postgres table at two-user scale.
- **shadcn/ui vendored, then restyled** — used as a component starting point,
  not as a visual theme (§150).

## Consequences
Dependencies are re-audited (`pnpm outdated`, `pnpm audit`) before release
(§285), and any pin is justified here.
