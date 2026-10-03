# Production iteration — what was found, and what was done

The V3 codebase, hardened. No rework, no rearchitecture: one migration, a new
section for the CLIENT, and the bugs that were actually there.

Every defect below was reproduced before it was fixed, and each has a test that
fails without the fix. The reproductions live in
`tests/integration/reproduction.test.ts` and `tests/rls/columns.test.ts`.

## Bugs, as reproduced

### An expired confirmation request blocked every future one, for ever

`payment_confirmation_requests_one_open` is a unique index on `payment_id`
`where revoked_at is null`, and `request_payment_confirmation` guarded on the
same condition. Neither looked at `expires_at`. A request that nobody answered
within its fortnight therefore kept owning the payment: the CLIENT could not
confirm it (the link was expired) and the OWNER could not issue another
(`request_already_open`). The payment became permanently unconfirmable.

`now()` cannot appear in an index predicate, so the index cannot say "at most
one *live* request" by itself. It keeps saying the checkable thing, and
`app.close_expired_confirmation_requests` revokes the dead one inside the same
transaction that opens the new one. At most one answerable request per payment,
still enforced by the database.

### Revoking a signed confirmation was refused, so a correction was impossible

Found while writing the test for the above. `revoke_payment_confirmation` raised
`already_confirmed` as soon as a signature existed. Combined with the unique
index, that meant a payment which was signed and then corrected could never be
re-confirmed by anybody, ever. The refusal sounded protective and did the
opposite.

Revoking now works on a signed request. The signature is not withdrawn — it is
immutable, it stays, and it keeps saying what it said. What is withdrawn is its
standing as the confirmation of the payment *as it is now*.

### The signed statement said nothing about what happened

One sentence for every payment: *"Confirmo que he revisado la información
mostrada…"*. A signature could not later be read as "I handed over the cash",
which is the only thing a cash receipt is for.

`app.confirmation_statement_v2` builds the sentence from the payment — amount,
method, date, weeks, and the OWNER's name:

> Confirmo que he entregado a Álex 75,00 € en efectivo el 08/09/2026,
> correspondiente a la semana del 07/09 al 13/09/2026, y que los datos de este
> pago son correctos.

> Confirmo que he realizado a Álex un pago de 75,00 € mediante PayPal el
> 15/09/2026, correspondiente a la semana del 14/09 al 20/09/2026, y que los
> datos de este pago son correctos.

The text is copied into the request row and again into the confirmation row, as
it already was. Changing the function never changes what an old signature says
it agreed to; the CLIENT's screen quotes the stored text rather than rebuilding
it.

### Method and account were unrelated fields

`payment_method_id` and `destination_account_id` were two dropdowns with two
independent defaults. "Efectivo" into the PayPal account was one careless click,
and looked identical afterwards.

`payment_methods.account_type` names the *kind* of account a method belongs in —
never a specific account, and null for methods that fit anywhere, so nothing
recorded before this migration is retroactively invalid. The form derives the
account from the method during render, and `record_payment` refuses a mismatch.
The escape hatch is "Cambiar cuenta", and the `Otro` method has no declared kind
by design.

### The allocation preview believed whichever answer arrived last

Typing `75` and correcting it to `150` fired two requests with nothing to say
which answer belonged to which question. If the first reply arrived second — a
matter of network luck — the split for 75 € appeared under an amount of 150 €,
with no sign that anything was wrong.

`createLatestOnly` issues a ticket per call and drops any result whose ticket is
no longer the newest. Seven unit tests, including the exact sequence from the
report. The same scan found no other component with the pattern:
`file-uploader.tsx` awaits inside an event handler, not a render effect.

### The 31st of February was a valid date

`isDateOnly` ended in `!Number.isNaN(Date.parse(...))`, and JavaScript rolls an
overflowing day forward rather than refusing it, so `2026-02-31` parsed happily
into the 3rd of March. `zDateOnly` was weaker still — a bare regex.

Both now share one definition, which compares the day against the month it
claims to be in. The two export routes had a third copy each, also regex-only,
and also silent about a range that runs backwards; they use `parseDateRange`
and answer 400 rather than falling back to a range nobody asked for.

### A row of one's own is not a column of one's own

`grant select, insert, update, delete on all tables … to authenticated` gave the
CLIENT UPDATE on every column, and RLS only ever asked *which row*. Posting
directly to PostgREST with their own token, the CLIENT could:

| Table | Column | Effect |
|---|---|---|
| `notifications` | `payload` | rewrite what a notice says |
| `notifications` | `type` | change what kind of notice it is |
| `notifications` | `deep_link` | point it anywhere |
| `notifications` | `actor_user_id` | invent who caused it |
| `notifications` | `created_at` | backdate it |
| `comments` | `created_at` | backdate their own comment |
| `profiles` | `created_at` | backdate their own account |

Column-level grants, which the database enforces for every caller and which
`SECURITY DEFINER` functions are unaffected by. Twenty-one tests in
`tests/rls/columns.test.ts` assert both halves: what the CLIENT may change, and
what it may not.

## CLIENT → Pagos

A section of its own, in the navigation on both phone and desktop.

- **`/cliente/pagos`** — the history, with filters (Todos · Por confirmar ·
  Confirmados · Reembolsados) that carry their counts. Every state is derived
  from the payment, its refunds, its void flag and its signature; none is
  stored, so none can disagree with the money.
- **`/cliente/pagos/[id]`** — amount, method, date, the weeks it covered and how
  much of each, the signature quoted verbatim, and any refund that came later.
- **`/cliente/pagos/[id]/confirmar`** — confirming from inside the application.

That last one closes a real gap: the token was the only way in, and the home
page could only say *"abre el enlace que te enviaron"*. The token never
identified anybody — `confirm_payment_request` always checked `auth.uid()` — it
only said *which* request. `confirmation_request_for_payment` and
`confirm_payment_for_payment` find it by payment instead, with the same checks.

Twenty rows a page. Home keeps its summary and gains a **Ver todos**.

### What the CLIENT can now read, and what it still cannot

Four views, all `security_barrier`, all filtered by membership:
`client_payment_history`, `client_payment_weeks`, `client_payment_refunds`,
`client_payment_confirmations`. They expose the payment, its weeks, its refunds
and its signatures.

They expose no account, no ledger entry, no funding lot, no balance, no other
income, no expense, no reconciliation and no audit row. No table was opened up
to build this section.

Voided payments stay visible to the CLIENT, marked as annulled. A payment
somebody signed for cannot simply disappear from their own history.

### The anonymous role could call forty-six RPCs

Found by Supabase's own advisor, on the first real deployment, and invisible to
every local test.

`anon` had EXECUTE on forty-six `SECURITY DEFINER` functions, reachable through
`/rest/v1/rpc/…` with nothing but the publishable key. The migrations were not
careless — 0018 and 0023 revoke `setup_workspace` and `redeem_invitation` from
PUBLIC — but on Supabase the grant is not inherited from PUBLIC. The project
ships with

    alter default privileges in schema public grant execute on functions
      to anon, authenticated, service_role;

so every function is granted to `anon` *directly*, and revoking from PUBLIC
leaves that standing. A plain PostgreSQL has no `anon` role, which is exactly
why nothing local could have caught it.

Most of the forty-six would have refused anyway: `app.require_owner` raises when
`auth.uid()` is null. Three would not have. `purge_notifications`,
`run_notification_jobs` and `create_income_expectations` take no workspace and
check no caller, because they exist for the scheduler — so anyone holding the
publishable key could have deleted read notifications.

`0031` revokes EXECUTE from `anon` on every function this application owns,
changes the schema's default privileges so the next migration cannot
reintroduce it, and pins `search_path` on the fourteen helpers that lacked one.
Afterwards `anon` can execute **0** of the 46; `authenticated` and
`service_role` keep exactly what was granted to them explicitly.

## Migrations

Two: **`0030_production_hardening.sql`** and
**`0031_anon_cannot_call_rpcs.sql`**. Nothing historical was edited.

0030 was applied incrementally to a database already at 0029 with data in it —
9 payments before, 9 after — and separately from empty, by every test run.
0031 was written after 0030 had already been applied to both the development
database and Supabase, which is why it is its own migration rather than an edit.

## What the advisor flags and we are not changing

- **`security_definer_view` on the twelve `client_*` views.** Deliberate. The
  CLIENT has no RLS policy on `payments` or `billing_periods`; the views are the
  read surface, and each filters by `app.is_member(workspace_id)` and exposes
  only CLIENT-safe columns. Making them `security_invoker` would remove the
  CLIENT's access entirely rather than tighten it.
- **`extension_in_public` for `citext`, `unaccent` and `btree_gist`.** Cosmetic;
  moving them is a schema change across every migration that uses them.
- **`rls_enabled_no_policy` on `idempotency_keys` and `rate_limit_counters`.**
  Deliberate and documented in 0020: RLS on, zero policies, so only the service
  role and `SECURITY DEFINER` functions can touch them.

## Deliberate limits

- **`account_type` is advisory, not a constraint.** A method with no declared
  kind fits anywhere. A hard constraint would make a future legitimate method
  impossible to add without a migration.
- **A refund does not invalidate a signature.** The CLIENT confirmed making the
  payment; the refund is a later event. Both are shown, neither is rewritten.
