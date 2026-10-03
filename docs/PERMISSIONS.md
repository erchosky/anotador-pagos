# PERMISSIONS

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


## 1. Model

Authority = `memberships (workspace_id, user_id, role, status)`.
Roles: `OWNER`, `CLIENT`. No other role exists in V1; the column is an enum so
adding one later is a migration, not a redesign.

Helper functions (SQL, `STABLE`, `SECURITY DEFINER`, `search_path = ''`):

```
auth_workspace_ids()            -- workspaces where the caller is ACTIVE
is_member(ws uuid)              -- boolean
is_owner(ws uuid)               -- boolean
is_client(ws uuid)              -- boolean
current_agreement_ids()         -- agreements visible to the caller as CLIENT
```

Every RLS policy is written in terms of these, never with inline joins, so the
rule lives in one place and is testable.

## 2. Permission matrix

| Resource | OWNER | CLIENT |
|---|---|---|
| workspaces / app_settings | read + update | none |
| profiles | own CRUD + read counterpart | own CRUD + read counterpart |
| memberships | CRUD | read own row |
| invitations | **OUT OF V1 / dormant** — the functions keep `app.require_owner` and the hardcoded `CLIENT` role, but no interface or route calls them | none |
| agreements, rates, pauses | CRUD | read own agreement (name, dates only) |
| billing_periods | CRUD | read own, via `client_billing_periods` view |
| payment_proposals | **OUT OF V1 / dormant** — functions and RLS remain; no interface creates, lists or answers one | none in V1 (the dormant view would show only their own) |
| weekly_reports (draft) + blocks | CRUD | **none** |
| weekly_report_versions | CRUD | read `PUBLISHED` of own agreement |
| version blocks | CRUD | read blocks of readable versions |
| payments | CRUD | read limited projection (date, amount, method, status) |
| payment_allocations | CRUD | read via period balances only |
| payment_confirmation_requests (+ lines) | CRUD | read only the request naming them |
| payment_confirmations | read | read own; write only via `confirm_payment_request` |
| attachments PRIVATE | CRUD | none |
| attachments SHARED (linked to a published version) | CRUD | read (signed URL) |
| comments | CRUD + moderate | own CRUD on readable subjects |
| reactions | CRUD own | CRUD own |
| notifications | own read/update | own read/update |
| accounts, entries, transactions, lots, source_allocations | CRUD | **none** |
| income_sources, expense_categories | CRUD | **none** |
| recurring rules / expectations (retired from the UI, 0038) | CRUD | **none** |
| monthly_closures | CRUD | **none** |
| audit_events | read | **none** |
| exports (private) | CRUD | none |
| exports (shared professional PDF) | CRUD | read own |

## 3. Enforcement layers

1. **Database RLS** — every table in `public` has `ENABLE ROW LEVEL SECURITY`
   with default-deny policies. `FORCE` is deliberately **not** used: it would
   also apply to the table owner, and the `client_*` projection views run as
   their owner by design (§4). Nothing in the runtime ever connects as the
   owner — the app connects as `authenticated`, and `service_role` bypasses RLS
   anyway — so `FORCE` would buy nothing and break the projection. A test
   asserts that no table is left without RLS or without a policy.
2. **SQL projections** — the CLIENT never selects base financial tables; it
   selects `client_*` security-barrier views that expose only allowed columns.
3. **Server layer** — every server action calls `requireOwner()` /
   `requireMember()` before touching data, independently of RLS (defence in
   depth, §143).
4. **Routing** — `/(owner)` and `/(client)` route groups with server-side guards
   in their layouts; unauthorised access redirects, it does not 404 with data.
5. **Storage** — private buckets; access only through short-lived signed URLs
   issued by a server action that re-checks visibility and linkage.
6. **Exports** — export generation re-applies the same projection functions; a
   CLIENT export is built from `client_*` views only.
7. **UI** — hiding controls is cosmetic and is never counted as security.
8. **Tests** — every row of the matrix has a negative RLS test (TESTING §3).

### Confirmation links are not a permission

A confirmation link carries a random 32-byte token, and the token is only how
the request is *found*. Who may act on it is decided by the session:
`confirm_payment_request` compares `auth.uid()` with the `client_user_id`
recorded in the request and refuses anyone else, the OWNER included. An
anonymous visitor is sent to `/entrar` and comes back to the same link. No table
involved grants `INSERT` to anybody, so a confirmation can only be born inside
the RPC that checks identity.

## 4. CLIENT projection views

Defined once, role-independent, so they return exactly the same rows for a
CLIENT session and for the OWNER's *"Ver como CLIENT"* preview:

```
client_agreements             client_billing_periods
client_weekly_publications    client_publication_blocks
client_payments               client_payment_history
client_shared_attachments     client_monthly_summary
```

Each view filters by: agreement of the caller (or of the previewed agreement for
OWNER), `voided_at IS NULL`, version `status = 'PUBLISHED'`, attachment
`visibility = 'SHARED'`.

## 5. "Ver como CLIENT" (§63)

The OWNER never assumes the CLIENT session and no token is exchanged. The
preview renders the **CLIENT UI components** against the **`client_*` views**,
in a read-only shell (all mutating actions disabled server-side by a
`previewMode` guard that rejects writes). Because the projection is defined in
SQL and is not role-dependent, what the OWNER sees is what the CLIENT gets —
verified by a test that diffs both result sets.

## 6. Deny-by-default checklist for new tables

Any new table must, in the same migration: have `workspace_id`, enable and force
RLS, declare its four policies, be added to this matrix, and get an RLS test.
A CI check fails the build if a table in `public` has no policies.
