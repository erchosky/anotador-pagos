# DATA_MODEL

Status: **implemented** — the canonical schema is `supabase/schema/` (11 files by domain, supabase/SCHEMA.md);
`supabase/migrations/` holds only forward migrations (`0055`, `0056`); production's fifty-four earlier
migrations are archived under the git tag `legacy-sql-0001-0054`.
This document describes the schema those files build; where it and the
SQL disagree, the SQL wins and this file is wrong. The last additions:
`0035` financial integrity (refund ids on reversals, `payments.historical`,
month-open checks), `0036` CLIENT isolation per agreement, `0037` files on
payments and movements + `weekly_reports.owner_notes`, `0038` debt per week
and reallocation ↔ confirmations, `0039` no RPC callable by `anon`/PUBLIC,
`0040` "cubierto" capped per week, `0041` `payments.date_precision` and
`month_total`, `0042` private receipts stay private, `0043` closing audit
(no `app.*` helper callable by PUBLIC/anon, a month total cannot be refunded,
precision can only be completed — never MONTH→DAY, never total→payment).

Conventions:

- All ids are `uuid` `DEFAULT gen_random_uuid()`.
- All money is `bigint` minor units, always paired with a `currency` column
  constrained to `'EUR'` in V1.
- Dates that describe *periods* are `date`; things that *happen* are
  `timestamptz`.
- Every business table carries `workspace_id` (data ownership + RLS anchor).
- Enums are PostgreSQL `enum` types (stable vocabulary) or `text` + `CHECK`
  where the vocabulary is expected to grow.
- No `ON DELETE CASCADE` on money-bearing relations; see §Cascades.

---

## 1. ERD

```mermaid
erDiagram
    workspaces ||--o{ memberships : has
    workspaces ||--o{ invitations : issues
    workspaces ||--|| app_settings : configures
    profiles   ||--o{ memberships : is

    workspaces   ||--o{ agreements : owns
    agreements   ||--o{ agreement_rates : "versioned price"
    agreements   ||--o{ agreement_pauses : suspends
    agreements   ||--o{ billing_periods : generates
    agreement_rates ||--o{ billing_periods : "froze amount from"

    billing_periods ||--o| weekly_reports : "has draft"
    weekly_reports  ||--o{ weekly_report_blocks : "draft content"
    weekly_reports  ||--o{ weekly_report_versions : "publications"
    weekly_report_versions ||--o{ weekly_report_version_blocks : "frozen content"

    attachments ||--o{ attachment_versions : versions
    attachments ||--o{ attachment_links : "linked to entities"
    attachment_versions ||--o{ weekly_report_version_blocks : "frozen reference"

    workspaces ||--o{ payment_methods : defines
    workspaces ||--o{ payments : receives
    payments   ||--o{ payment_allocations : "covers periods"
    payments   ||--o{ payments : "refund of"
    billing_periods ||--o{ payment_allocations : "covered by"
    payment_allocations ||--o{ payment_allocations : "reversed by"

    payments ||--o| finance_transactions : "mirrors as income"

    payments ||--o{ payment_confirmation_requests : "asked to confirm"
    payment_confirmation_requests ||--o{ payment_confirmation_request_lines : "frozen weeks"
    payment_confirmation_requests ||--o| payment_confirmations : "signed once"
    billing_periods ||--o{ payment_confirmation_request_lines : "snapshotted in"

    workspaces ||--o{ accounts : holds
    workspaces ||--o{ income_sources : classifies
    workspaces ||--o{ expense_categories : classifies
    workspaces ||--o{ finance_transactions : ledger
    finance_transactions ||--|{ finance_entries : "ledger lines"
    accounts ||--o{ finance_entries : "moves balance of"
    finance_entries ||--o| funding_lots : "inflow creates lot"
    income_sources  ||--o{ funding_lots : "money origin"
    funding_lots ||--o{ source_allocations : "consumed by"
    finance_entries ||--o{ source_allocations : "outflow funded by"
    funding_lots ||--o{ funding_lots : "transfer lineage"
    expense_categories ||--o{ finance_transactions : categorizes

    workspaces ||--o{ recurring_income_rules : schedules
    recurring_income_rules ||--o{ income_expectations : produces
    income_expectations ||--o| finance_transactions : "confirmed as"

    workspaces ||--o{ monthly_closures : snapshots
    monthly_closures ||--o{ monthly_closure_events : "close/reopen log"

    workspaces ||--o{ comments : hosts
    workspaces ||--o{ reactions : hosts
    workspaces ||--o{ notifications : delivers
    workspaces ||--o{ audit_events : records
    workspaces ||--o{ exports : produces
    workspaces ||--o{ idempotency_keys : guards
```

---

## 2. Identity, workspace, settings

### `workspaces`
`id, name, timezone (default 'Europe/Madrid'), currency ('EUR'), week_start (1=Mon), created_at, updated_at`
Purpose: data-ownership anchor. Exactly one row in V1; no multi-workspace UI.
Invariant: every business row belongs to exactly one workspace.

### `profiles`
`id (PK, FK auth.users.id, ON DELETE CASCADE), display_name, username (citext, unique, nullable), avatar_url, locale ('es-ES'), timezone (nullable), created_at, updated_at`
Purpose: application-visible user data. `username` is display/login-hint only;
there is **no public username→email resolution endpoint** (ADR-008, SECURITY).

### `memberships`
`id, workspace_id, user_id (FK profiles), role (OWNER|CLIENT), status (ACTIVE|REVOKED), created_at, revoked_at`
`UNIQUE (workspace_id, user_id)`; partial unique index enforcing **one ACTIVE
OWNER** per workspace.
Purpose: the single authority for permissions. All RLS derives from it.

### `invitations`
`id, workspace_id, role, email (citext), token_hash (bytea, sha256), expires_at, used_at, used_by, revoked_at, created_by, created_at`
`UNIQUE (token_hash)`. Plain tokens are never stored (BR/SECURITY).
Invariants: `used_at` set ⇒ `used_by` set; expired or used or revoked tokens are
unusable; single use.

### `app_settings`
`workspace_id (PK), notification_retention_months (12), storage_max_file_bytes, storage_max_total_bytes, allowed_mime_types text[], export_rate_per_minute, attachment_deletion_grace_days (30), features jsonb, updated_at, updated_by`
Purpose: everything an operator would otherwise hardcode.

### `idempotency_keys`
`id, workspace_id, user_id, scope, key, request_hash, status (IN_PROGRESS|SUCCEEDED|FAILED), result jsonb, created_at, expires_at`
`UNIQUE (workspace_id, scope, key)`.
Purpose: BR-49. A second call with the same key and same `request_hash` returns
the stored result; a different `request_hash` is a conflict error.

---

## 3. Agreement and billing

### `agreements`
`id, workspace_id, client_user_id (nullable FK profiles), name, status (DRAFT|ACTIVE|PAUSED|ENDED), starts_on, ends_on (nullable), currency, week_start, created_at, updated_at`
`CHECK (ends_on IS NULL OR starts_on <= ends_on)`

### `agreement_rates`
`id, agreement_id, amount_minor, currency, effective_from, effective_until (nullable), created_by, created_at`
`CHECK (amount_minor > 0)`,
`CHECK (effective_until IS NULL OR effective_from < effective_until)`,
`EXCLUDE USING gist (agreement_id WITH =, daterange(effective_from, effective_until, '[)') WITH &&)` (requires `btree_gist`).
Invariant: BR-11/BR-12. Rows are never edited destructively — changing a rate
closes the current row (`effective_until`) and inserts a new one.

### `agreement_pauses`
`id, agreement_id, starts_on, ends_on, reason, created_by, created_at`
`CHECK (starts_on <= ends_on)`, non-overlapping `EXCLUDE` per agreement.

### `billing_periods`
`id, workspace_id, agreement_id, starts_on, ends_on, month_key (date, first day of assigned month), amount_due_minor, currency, rate_id (FK agreement_rates), status (cached, see below), voided_at, void_reason, voided_by, created_at, updated_at, created_by`
`UNIQUE (agreement_id, starts_on, ends_on)` (BR-33),
`CHECK (starts_on <= ends_on)`, `CHECK (amount_due_minor > 0)`,
`CHECK (month_key = date_trunc('month', ends_on)::date)` (BR-32).
Indexes: `(workspace_id, month_key)`, `(agreement_id, starts_on DESC)`,
`(workspace_id, status) WHERE voided_at IS NULL`.

**Status handling.** The truth is the view `billing_period_balances`
(derived per BR-34). `billing_periods.status` is a *cache* maintained inside the
same transaction by the allocation functions, used only for indexing/filtering.
A test asserts cache = derived for every row (TESTING).

### `payment_methods`
`id, workspace_id, code, name, active, sort_order, archived_at`
Seeded: PayPal, Efectivo, Transferencia bancaria, Otro.

---

## 4. Payments and allocations

### `payments`
`id, workspace_id, agreement_id, kind (PAYMENT|REFUND), parent_payment_id (FK payments, required ⇔ kind=REFUND), amount_minor (>0), currency, paid_at (timestamptz), payment_method_id, destination_account_id (nullable FK accounts), reference, notes, status (RECORDED|VOIDED), voided_at, void_reason, voided_by, historical (bool, 0035), date_precision (DAY|MONTH, 0041), month_total (bool, 0041), created_by, created_at, updated_at`
Invariants:
- `historical` payments are never allocated (constraint trigger) and never
  count as credit (`app.payment_available` = 0). Imported by
  `import_historical_payment`, idempotent on `historical:<workspace>:<reference>`.
- `payments_historical_metadata`: `date_precision = 'MONTH'` and `month_total`
  only on a historical payment; `month_total ⇒ date_precision = 'MONTH'`.
  With `MONTH`, `paid_at` is an anchor inside the month (last day, noon,
  workspace timezone) and is never rendered as a day (BR-54).
  `set_historical_payment_precision` completes the metadata of a row imported
  before 0041, audited as `payment.precision_set`.
- `kind = REFUND ⇒ parent_payment_id IS NOT NULL` and parent is `kind = PAYMENT`.
- `Σ active refunds of a payment ≤ payment.amount_minor` (enforced by the
  refund function under row lock + a constraint trigger).
- `destination_account_id` is required for `RECORDED` payments so the ledger
  mirror (BR-75) can exist; it is the OWNER's private data and is **never**
  exposed to the CLIENT projection.

### `payment_allocations`
`id, workspace_id, payment_id, billing_period_id, kind (ALLOCATION|REVERSAL), reverses_allocation_id (nullable, required ⇔ kind=REVERSAL), refund_id (nullable FK payments, 0035: the refund that took this reversal), amount_minor (>0), created_by, created_at`
Invariants (BR-42, BR-68):
- amounts always positive; reversal is a row, not a negative number;
- `Σ ALLOCATION − Σ REVERSAL` per payment `≤ payment.amount_minor`;
- `Σ REVERSAL ≤ Σ ALLOCATION` per allocation chain;
- currency of payment and period must match;
- allocations may exceed a period's `amount_due` only through explicit manual
  allocation (BR-44) ⇒ `OVERPAID`.
Indexes: `(billing_period_id)`, `(payment_id)`.

### `payment_confirmation_requests`
`id, workspace_id, payment_id, client_user_id, token_hash (bytea, unique), statement_version, statement_text, payment_amount_minor, currency, payment_method_display, payment_paid_at, expires_at, revoked_at, revoked_by, revoke_reason, created_by, created_at`
- Only the **hash** of the token is stored (`sha256`); the plain token exists
  once, in the OWNER's browser, right after creation.
- The snapshot columns and `expires_at` are frozen by a trigger: once a request
  exists, none of them can be edited. Correcting a payment means revoking the
  request and creating a new one.
- Partial unique index `(payment_id) WHERE revoked_at IS NULL` — at most one
  open request per payment (BR-102).
- Status is derived by `app.confirmation_status(revoked_at, confirmed_at,
  expires_at)`; it is never a stored column.

### `payment_confirmation_request_lines`
`id, request_id, billing_period_id, period_starts_on, period_ends_on, period_amount_due_minor, allocated_amount_minor, position`
The weeks as they looked when the request was created, including how much of
the payment reached each one. Immutable; a later refund or reallocation never
rewrites what the CLIENT was shown.

### `payment_confirmations`
`id, workspace_id, request_id (unique), payment_id, client_user_id, statement_version, statement_text, signature_storage_path, signature_mime_type, signature_size_bytes, signature_sha256, confirmed_at`
- `request_id` is unique, which is what makes a double submit a no-op (BR-106).
- Update and delete are blocked by trigger; there is no UI or RPC to edit one.
- No table here has an `INSERT` policy: rows appear only through the
  `SECURITY DEFINER` RPCs, which check identity themselves.

### Derived view `billing_period_balances`
`billing_period_id, workspace_id, month_key, amount_due_minor, allocated_minor, outstanding_minor, status`

### Derived view `payment_balances`
`payment_id, amount_minor, allocated_minor, refunded_minor, unallocated_minor`
`unallocated = amount − allocated − refunded` (0035); zero for refunds and historical payments.

### Reallocation and confirmations (0038)
`reallocate_payment(payment, allocations, reason)` reverses every live
allocation and writes the new ones in one transaction, audited with
`before`/`after`/`reason`. A pending `payment_confirmation_request` whose
lines no longer match the live allocations is revoked by it
(`revoke_reason`); a signed one is kept and `app.confirmation_matches_allocations(request)`
tells both sides it describes an earlier distribution.

---

## 5. Weekly reports and publishing

### `weekly_reports`
`id, workspace_id, billing_period_id (UNIQUE), title, draft_version (int, incremented on every draft mutation), draft_content_hash, published_version_id (nullable FK weekly_report_versions), last_published_hash, owner_notes (text ≤ 4000, 0037: the OWNER's private note, no CLIENT policy and no CLIENT view carries it), created_at, updated_at, updated_by`
Derived: `has_unpublished_changes = draft_content_hash IS DISTINCT FROM last_published_hash`.
BR-136: mutations require `expected_version = draft_version`.

### `weekly_report_blocks` (mutable draft content)
`id, workspace_id, report_id, position (int), type (PARAGRAPH|HEADING|BULLET_LIST|NUMBERED_LIST|IMAGE|GALLERY|ATTACHMENT|LINK|SEPARATOR|CALLOUT|QUOTE), content jsonb, attachment_id (nullable), created_at, updated_at`
`UNIQUE (report_id, position) DEFERRABLE INITIALLY DEFERRED` (reordering).

### `weekly_report_versions` (immutable publications)
`id, workspace_id, report_id, version_number (int), status (PUBLISHED|SUPERSEDED|WITHDRAWN), title_snapshot, content_hash, published_at, published_by, superseded_at, withdrawn_at, withdrawn_by, withdraw_reason`
`UNIQUE (report_id, version_number)`; partial unique index: at most one
`PUBLISHED` version per report. No `UPDATE` allowed except the status
transitions `PUBLISHED → SUPERSEDED|WITHDRAWN` (trigger-enforced).

### `weekly_report_version_blocks` (immutable)
`id, version_id, position, type, content jsonb, attachment_version_id (nullable FK attachment_versions)`
BR-132/BR-185: the snapshot points at a **specific attachment version**, so a
later re-upload cannot mutate a published week.

---

## 6. Attachments

### `attachments`
`id, workspace_id, kind (IMAGE|DOCUMENT), visibility (PRIVATE|SHARED, default PRIVATE), current_version_id, created_by, created_at, archived_at, pending_deletion_at, deleted_at`

### `attachment_versions`
`id, workspace_id, attachment_id, version_number, storage_path (uuid-based, unguessable), original_filename, mime_type, size_bytes, sha256 (bytea), width, height, thumbnail_path, created_by, created_at, pending_deletion_at, deleted_at`
`UNIQUE (attachment_id, version_number)`. Replacing a shared file creates a new
version and an audit event (BR/STORAGE_POLICY §versioning); it never overwrites.

### `attachment_links`
`id, workspace_id, attachment_id, entity_type (WEEKLY_REPORT|PAYMENT|FINANCE_TRANSACTION), entity_id, created_at`
`UNIQUE (attachment_id, entity_type, entity_id)`. Polymorphic on purpose: the
alternative (three nullable FKs) is worse for RLS and for growth. Referential
integrity for the polymorphic side is enforced by trigger + covered by tests.
Written by `link_attachment` / `unlink_attachment` (0037): a `PAYMENT` receipt
may be shared with the CLIENT of that payment (`attachments.visibility`,
`set_attachment_shared`, view `client_payment_attachments`); a
`FINANCE_TRANSACTION` file is always private. `readable_attachments` is the
one gate every signed URL passes through (0042).

---

## 7. Personal finance ledger

### `accounts`
`id, workspace_id, name, type (PAYPAL|CASH|BANK|OTHER), currency, icon, notes, sort_order, active, archived_at, created_at, updated_at`
**No `opening_balance_minor` column** — resolved contradiction, see ADR-002:
opening balance is an `OPENING` ledger transaction, so balances stay derived
(BR-61) and initial money can fund expenses (BR-62).

### `income_sources`
`id, workspace_id, code (CLIENT_WORK|TWITCH|OTHER|INITIAL|custom), name, icon, is_system (bool), sort_order, archived_at, created_at`

### `expense_categories`
`id, workspace_id, name, icon, color, sort_order, archived_at, created_at`
Seeded (UI es-ES): Alimentación, Tecnología, Ocio, Transporte, Suscripciones,
Compras, Otros.

### `finance_transactions` (ledger header)
`id, workspace_id, type (INCOME|EXPENSE|TRANSFER|ADJUSTMENT|OPENING|REFUND|REVERSAL), occurred_on (date), occurred_at (timestamptz), description, notes, category_id (nullable, EXPENSE only), source_id (nullable, inflows only), gross_amount_minor, fee_amount_minor, net_amount_minor, currency, payment_id (nullable FK payments, BR-75), income_expectation_id (nullable), transfer_group_id (nullable uuid), reverses_transaction_id (nullable), status (ACTIVE|VOIDED), voided_at, voided_by, created_by, created_at, updated_at`
Invariants:
- `net_amount_minor = gross_amount_minor − fee_amount_minor` (BR-65), all `>= 0`,
  `net > 0` for non-adjustment types;
- `type = EXPENSE ⇒ category_id NOT NULL`; `type IN (INCOME, OPENING) ⇒ source_id NOT NULL`;
- `payment_id` unique per active mirror row (no double counting).

### `finance_entries` (ledger lines — double entry over accounts)
`id, workspace_id, transaction_id, account_id, amount_minor (signed, ≠ 0), occurred_on (denormalized), created_at`
Invariants:
- a `TRANSFER` header has exactly two entries summing to `0`;
- `INCOME`/`OPENING` have one positive entry; `EXPENSE` one negative entry;
- `ADJUSTMENT` one entry of either sign; `REVERSAL`/`REFUND` mirror the entries
  they reverse.
Indexes: `(account_id, occurred_on)`, `(workspace_id, occurred_on)`.

### Derived view `account_balances`
`account_id, balance_minor = Σ finance_entries.amount_minor (ACTIVE transactions)`
(BR-61). A materialized cache may be added later behind the same view name.

---

## 8. Funding traceability (the "de qué ingreso salió este gasto" model)

### `funding_lots`
`id, workspace_id, account_id, source_id, origin_entry_id (FK finance_entries), origin_transaction_id, lot_date (date, FIFO ordering key), amount_minor (>0), parent_lot_id (nullable, transfer lineage), status (ACTIVE|REVERSED), created_at`
Every **inflow** entry creates one or more lots. A transfer creates destination
lots that inherit `source_id`, `lot_date` and `parent_lot_id` from the consumed
origin lots (BR-64/§96 of the spec: traceability survives transfers).

### `source_allocations`
`id, workspace_id, lot_id, consumer_entry_id (FK finance_entries, an outflow), consumer_transaction_id, kind (CONSUMPTION|REVERSAL), reverses_id (nullable), amount_minor (>0), created_at`
Invariants (BR-66/67/68):
- per lot: `Σ CONSUMPTION − Σ REVERSAL ≤ lot.amount_minor` (no double spend —
  enforced with `SELECT … FOR UPDATE` on the lot inside the transaction plus a
  deferred constraint trigger);
- per outflow entry: `Σ net allocations = |entry.amount_minor|` (fully funded),
  checked by a `DEFERRABLE INITIALLY DEFERRED` constraint trigger;
- lot and consumer entry must share `account_id` and currency.

### Derived views
`funding_lot_balances` (lot, remaining), `source_available_funds`
(account × source × remaining), `expense_funding_breakdown`.

---

## 9. Expectations, closures

### `recurring_income_rules`
`id, workspace_id, source_id, account_id (nullable), frequency (MONTHLY), day_of_month, expected_amount_minor (nullable), active, created_at, updated_at`

### `income_expectations`
`id, workspace_id, rule_id, source_id, expected_on (date), expected_amount_minor (nullable), status (PENDING|CONFIRMED|SKIPPED), confirmed_transaction_id, resolved_at, created_at`
`UNIQUE (rule_id, expected_on)` — idempotent generation.

### `monthly_closures`
`id, workspace_id, month (date, first day), status (CLOSED|REOPENED), closed_at, closed_by, reopened_at, reopened_by, snapshot jsonb, generated_minor, collected_minor, outstanding_minor, income_minor, expenses_minor, net_minor, created_at`
`UNIQUE (workspace_id, month)`. `snapshot` holds the full figures per account,
source, category and period so history cannot drift (BR-95).

### `monthly_closure_events`
`id, closure_id, event (CLOSED|REOPENED), actor_user_id, reason, created_at`

---

## 10. Interaction, notifications, audit, exports

### `comments`
`id, workspace_id, subject_type (WEEKLY_REPORT_VERSION), subject_id, parent_comment_id (nullable, one level), author_id, body, created_at, edited_at, deleted_at, deleted_by`
CLIENT may only comment on subjects it can read (published, non-withdrawn).

### `reactions`
`id, workspace_id, subject_type, subject_id, user_id, emoji, created_at`
`UNIQUE (subject_type, subject_id, user_id, emoji)`; emoji restricted to
`👍 ❤️ 🔥 😂 👏 ✅`.

### `notifications`
`id, workspace_id, user_id, type, actor_user_id (nullable), actor_type (USER|SYSTEM), entity_type, entity_id, payload jsonb, deep_link, channel (IN_APP|WEB_PUSH), read_at, created_at, dedupe_key`
`UNIQUE (workspace_id, user_id, dedupe_key)` where `dedupe_key IS NOT NULL`
(e.g. `MONTH_CLOSE_READY:2026-08`) — automation idempotency (BR/AUTOMATIONS).
Index: `(user_id, created_at DESC) WHERE read_at IS NULL`.

### `audit_events`
`id, workspace_id, actor_user_id (nullable), actor_type (USER|SYSTEM), event_type, entity_type, entity_id, summary, data jsonb, created_at`
Append-only (no UPDATE/DELETE policy for anyone; retained long-term, BR-99).
Powers the OWNER activity timeline.

### `exports`
`id, workspace_id, kind (PDF|XLSX|CSV|ICS|BACKUP), scope jsonb, params_hash, status (PENDING|READY|FAILED), storage_path, size_bytes, requested_by, created_at, completed_at, expires_at`
Enables reuse of an identical recent export and double-click protection (§116).

### `rate_limit_counters`
`bucket_key (PK), window_started_at, count, updated_at` — server-side limiter
for login, invites, exports, uploads, comments.

---

## 11. Cascades and deletion policy

| Relation | Policy | Why |
|---|---|---|
| `auth.users → profiles` | `CASCADE` | identity only |
| `workspaces → *` | `RESTRICT` | a workspace is never deleted |
| `agreements → billing_periods` | `RESTRICT` | money history |
| `payments → payment_allocations` | `RESTRICT` (void instead) | BR-46 |
| `finance_transactions → finance_entries` | `CASCADE` | entries are parts of the header, only removable while the header is being created; voiding uses reversals |
| `funding_lots → source_allocations` | `RESTRICT` | double-spend safety |
| `attachments → attachment_versions` | `RESTRICT` + lifecycle | storage cleanup is a job, never a cascade (§280) |
| `weekly_reports → versions` | `RESTRICT` | publications are immutable |

## 12. Indexing plan (driven by real queries)

- `billing_periods (workspace_id, month_key)`, `(agreement_id, starts_on DESC)`
- `payment_allocations (billing_period_id)`, `(payment_id)`
- `payments (workspace_id, paid_at DESC)`
- `finance_entries (account_id, occurred_on DESC)`, `(workspace_id, occurred_on DESC)`
- `finance_transactions (workspace_id, occurred_on DESC)`, `(workspace_id, type, occurred_on DESC)`, unique `(payment_id) WHERE status='ACTIVE'`
- `funding_lots (account_id, source_id, lot_date)` — FIFO scan
- `source_allocations (lot_id)`, `(consumer_entry_id)`
- `notifications (user_id, created_at DESC) WHERE read_at IS NULL`
- `audit_events (workspace_id, created_at DESC)`, `(entity_type, entity_id)`
- `comments (subject_type, subject_id, created_at)`
- full-text: `billing_periods`/`weekly_report_blocks`/`finance_transactions`
  search via `tsvector` generated columns + GIN (Postgres only, §276).

## 13. Extensions required

`pgcrypto` (uuid/sha), `btree_gist` (range exclusion constraints),
`pg_cron` (scheduling), `citext` (email/username), `unaccent` (Spanish search).
