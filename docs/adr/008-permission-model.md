# ADR-008 — Membership-based permissions, enforced in SQL first

**Status:** accepted · 2026-08-26

## Context
Two roles, one private workspace, and a hard requirement that the CLIENT cannot
reach private data through *any* layer (§7, §142, §220). Also: the spec prefers
username login (§131) but forbids anything that enables account enumeration.

## Decision
- `memberships(workspace_id, user_id, role, status)` is the sole authority;
  RLS policies are expressed through `is_owner()/is_client()/is_member()`
  helpers and are default-deny.
- RLS is **enabled, not forced**. `FORCE` applies policies to the table owner
  too, which would break the `client_*` security-barrier views that define the
  CLIENT projection — they run as their owner precisely so the projection, not
  a policy, is the boundary. Nothing at runtime connects as the owner, so the
  practical exposure is nil; the trade-off is recorded here rather than left
  implicit.
- The CLIENT reads only `client_*` security-barrier views, which are
  role-independent projections — the same views back the OWNER's
  "Ver como CLIENT" preview, so the preview cannot drift from reality.
- Server actions re-check permissions independently of RLS.
- **Login is email + password.** `profiles.username` is display-only and no
  endpoint resolves a username to an email; auth errors are generic and rate
  limited.
- `workspaces` + `memberships` exist from day one even though there is one
  workspace, so multi-agreement or a second client later is a data change, not a
  migration of every table.

## Consequences
Every new table must declare policies in the same migration (CI enforces it).
The CLIENT UI is limited by construction rather than by discipline.
