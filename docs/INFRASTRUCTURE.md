# INFRASTRUCTURE

## 1. Stack decision (versions verified 2026-08-26 against the npm registry)

| Piece | Version | Note |
|---|---|---|
| Node | 22.23.2 (local) | Vercel runtime pinned to Node 22 |
| pnpm | 11.21.0 | lockfile committed |
| Next.js | 16.3.3 | App Router, Server Actions, `next/image` |
| React | 19.2.8 | |
| TypeScript | 5.9.3 (pinned) | 7.0.2 is `latest` but `typescript-eslint` cannot load against it, which disables linting entirely — see ADR-013 |
| Tailwind CSS | 4.3.3 | CSS-first config, design tokens as CSS variables |
| shadcn/ui | current CLI | components vendored into `shared/ui`, restyled — not used as a default theme |
| Supabase JS | 2.112.4 | |
| `@supabase/ssr` | 0.12.5 | cookie-based sessions |
| Zod | 4.4.3 | schemas shared by forms and server actions |
| Vitest | 4.1.11 | unit + integration |
| Playwright | 1.62.1 | E2E + visual |
| `@react-pdf/renderer` | 4.8.1 | PDF without Chromium (peer supports React 19) |
| `exceljs` | 4.4.0 | XLSX |
| `archiver` | 8.0.0 | backup ZIP |
| PostgreSQL | 16 (Supabase) | `pgcrypto`, `btree_gist`, `pg_cron`, `citext`, `unaccent` |

Deliberately **not** used: Prisma/Drizzle as the primary access path (the
security model lives in SQL/RLS and RPCs; an ORM would fight it), Puppeteer
(cold starts and memory cost), Redis (Postgres covers rate limiting at this
scale), external search engines (Postgres FTS, §276).

## 2. Local development on this machine

Docker is **not installed**, so `supabase start` (the local stack) is not
available. Consequences and mitigations:

- Migrations, unit, integration and RLS tests run against local
  **Homebrew postgresql@16** with a bootstrap script that creates the
  Supabase-compatible roles, an `auth` schema shim and the extensions.
- The application (Auth, Storage, Realtime) runs against a **cloud Supabase
  project** (free tier) for development, and a second project for production.
- If Docker is installed later, `supabase start` works with no code change; the
  bootstrap script becomes optional.

## 3. Environments

| Env | Frontend | Database | Notes |
|---|---|---|---|
| local | `next dev` | local PG 16 + dev Supabase project | seeds allowed |
| preview | Vercel preview | **dev/staging Supabase project only** | never production (§288) |
| production | Vercel production | production Supabase project | seeds forbidden |

Env variables are validated with Zod at boot (`shared/env`), and the production
build fails if a preview deployment is configured with production credentials.

## 4. Cost estimate

**Supabase Free tier** (500 MB DB, 1 GB storage, 50k MAU, 5 GB egress):

| Resource | Expected | Headroom |
|---|---|---|
| Rows/year | ~52 periods + ~60 payments + ~150 allocations + ~1 500 finance rows + ~3 000 lots/allocations + notifications/audit | < 50 MB/year → **years of headroom** |
| Storage | report images ~5 MB/week worst case → ~250 MB/year; receipts ~50 MB/year | 1 GB reached in ~3 years; cleanup job and 10 MB/file cap keep it slow |
| Auth | 2 users | negligible |
| Egress | signed-URL image loads, exports | negligible for two users |
| `pg_cron` | included in Supabase Postgres | free |

**Vercel Hobby:** the app is private and low traffic; server actions and PDF
generation are short-lived Node functions. Watch-outs: Hobby limits cron jobs
(few, daily) — the storage-cleanup route is designed to be daily and manually
triggerable, so a Hobby plan is enough. PDF/XLSX are the only memory-heavy
functions; both are streaming and stay well under 1 GB.

**Expected monthly cost: 0 €.** Upgrade triggers: Supabase DB > 500 MB or
storage > 1 GB (Pro, 25 $/mo); Vercel only if the account needs team features or
more cron. Cheapest mitigations before paying: enforce the storage cap,
lower the attachment size limit, and let the daily Storage cleanup run.

## 5. Backups and recovery (§223, §224)

- Supabase daily backups (free tier: 7 days of PITR-less daily backups; Pro adds
  PITR). Documented restore procedure: create project from backup → point
  `DATABASE_URL` → re-run `supabase db push` for any newer migration.
- Independent safety net: the **backup export** (ZIP with JSON + CSV +
  attachment manifest) can be produced by the OWNER at any time and is
  recommended monthly after the month close. It is plain JSON/CSV — restorable
  without Supabase.
- Storage: attachments are referenced by `sha256` in the manifest, so a partial
  restore can be verified.
- Disaster drill: RECOVERY.md, including the result of the drill actually run
  against the development database.

## 6. Vendor lock-in

The schema is plain PostgreSQL; RLS and RPCs are standard. Supabase-specific
surface is limited to Auth, Storage and the JS client, isolated behind
`shared/database` and `shared/auth` adapters, so replacing them is a bounded
task rather than a rewrite (§225).
