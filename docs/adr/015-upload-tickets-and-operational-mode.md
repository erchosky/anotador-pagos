# ADR-015 · Upload tickets, per-link sharing, operational mode

Date: 2026-09-15 · Status: accepted

## Context

The anon key is public and every signed-in user can call any granted RPC
through PostgREST. Four functions took a storage path, a mime type, a size and
a hash from their caller and wrote them as the record of a signature or a
file. Receipt visibility was a flag on the file while a file can hang off
several payments. There was no way to hold the installation still during a
backup or an incident. AUDIT_2026-09-15.md has the evidence.

## Decision

1. **Upload tickets.** The server — the only party that saw the bytes —
   writes `storage_uploads` after validating and storing them. Financial RPCs
   take the ticket id and consume it `FOR UPDATE` in their own transaction,
   checking user, workspace, purpose, expiry, consumption and path prefix (and
   PNG ≤ 512 KB for a signature). The old overloads are dropped, not kept
   restricted: an overload that can be reached is an overload that will be.
   Compensation (removing the object) is allowed only while the consuming
   transaction has not committed.
2. **Sharing on the link.** `attachment_links.shared_with_client`; the file's
   `visibility` keeps meaning "in a live publication".
3. **Operational mode** as a singleton row enforced by statement triggers on
   every table with money, evidence or content, exempting transactions with
   no JWT (service role, pg_cron, restore) and read receipts. The friendly
   refusal in `formAction` is a courtesy; the database is the rule.
4. **Job history** (`job_runs`) written by the cron, `pnpm backup` and
   `pnpm restore`, read by `/salud`.

## Alternatives rejected

- Verifying the object's existence from SQL (no Storage API in PostgreSQL
  locally; in Supabase `storage.objects` exists but a row there is not proof
  the bytes match what the caller claims).
- Signing the metadata with a server secret and verifying the signature in
  SQL: works, but a ticket is simpler, revocable, expirable and auditable.
- A global `visibility` plus a per-link override: two sources of truth.
- Enforcing read-only in middleware only: a direct RPC would bypass it.

## Consequences

- Every test that registers a file or signs writes a ticket first
  (`tests/helpers/storage.ts`); the seed writes real bytes.
- The RPC signatures changed; `rpc-contract.test.ts` keeps TypeScript and SQL
  paired.
