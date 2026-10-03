# PRODUCT_SPEC

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


Status: authoritative. Supersedes the original master prompt as the working
specification. Changes to product scope are made here, not in chat history.

## 1. What this product is

A **private, two-person web application** that tracks:

1. the professional work delivered week by week under a paid agreement,
2. the money the CLIENT owes and pays for those weeks,
3. the OWNER's private personal finances (accounts, income, expenses, funding
   traceability),
4. the history, reports and exports derived from 1–3.

It is **not** a SaaS, not a marketplace, not a project manager, not a Notion
clone, not an accounting/tax product. Task management stays in Notion.

## 2. Users

| Actor | Who | Scope |
|---|---|---|
| `OWNER` | the person doing the work | everything |
| `CLIENT` | the person paying | published professional information only |

Two fixed accounts: OWNER + CLIENT. There is no public sign-up and no
invitation flow: both accounts are created from the server with
`pnpm account:create`, one for each role. `Ajustes → Personas` shows them —
name, user/email, role, state — and manages nothing, because there are only
ever two. `/invitacion/[token]` does not exist (404). The invitation tables
and functions (`invitations`, `create_invitation`, `redeem_invitation`,
`list_invitations`, `inspect_invitation`) remain in the schema as
**OUT OF V1 / dormant** — no interface and no route reaches them.

Payments are recorded by the OWNER after external receipt: the CLIENT pays
outside the app, the OWNER sees the money arrive and records it, and the
payment and its ledger entries exist immediately. A signed confirmation may
be requested afterwards; it is optional evidence and changes nothing about
the money. Payment proposals (0046: a payment that only counts once the
CLIENT signs it) are **OUT OF V1 / dormant**: `payment_proposals` and its
functions stay in the schema, nothing in the interface creates or shows one,
and `/cliente/pagos/propuestas/[id]` does not exist (404).

## 2b. This app never moves money

It records money that has already moved. PayPal, cash and bank transfer are
labels the OWNER picks when writing down a payment they have received; the app
has no payment provider, no checkout, no card handling, no webhooks and no
"pay now" button, and it must never grow one. A payment is a row:

```
75,00 €  ·  PayPal  ·  26/08/2026  ·  recibido
```

What the app does with it is the valuable part: allocate it across weeks, mirror
it into the personal ledger, and keep the trail.

Payment confirmation (§2c) does not change this. It asks the CLIENT to
acknowledge a payment the OWNER already wrote down; no money moves either way.

## 2c. Confirmation of a payment

The OWNER may ask the CLIENT to confirm, in writing, that a recorded payment is
correct. The OWNER creates a single-use link from the payment; the CLIENT opens
it while logged in, reads a frozen summary of the payment and the weeks it
covers, signs with their finger, ticks the statement and confirms.

It is an **acknowledgement, not a transaction**: the ledger, the allocations and
every balance are exactly the same before and after. A week that was `PARTIAL`
stays `PARTIAL`. Nothing is charged, sent or settled.

It is also not a legal instrument. It is not a qualified electronic signature,
not a notarised contract, not a certificate, and the app never presents it as
one. It is a private record between two people who already know each other.

## 3. Product pillars

1. **Correctness of money.** Integer minor units, an append-only ledger,
   allocations instead of overwrites, refunds instead of deletions.
2. **Real security.** Every OWNER/CLIENT boundary is enforced in PostgreSQL RLS
   *and* in the server layer. Hiding a button is not security.
3. **History is preserved.** Nothing financial is destroyed: void, refund,
   reverse, archive, supersede — never hard delete.
4. **Simplicity on the surface.** Mobile-first. Every routine operation is a few
   taps. No data administration requires editing code.

## 4. Core domain objects (product language)

| Concept | UI (es-ES) | Meaning |
|---|---|---|
| Agreement | Acuerdo | The paid relationship with the CLIENT |
| Rate | Tarifa | Versioned weekly price (currently 75 €/semana) |
| Pause | Pausa | Range where no billable periods are generated |
| Billing period | Semana | Mon–Sun period with a frozen amount due |
| Weekly report | Informe semanal | Block content describing the work done |
| Publication | Publicación | Immutable version of a weekly report |
| Payment | Pago | Money received from the CLIENT |
| Allocation | Asignación | How much of a payment covers which week |
| Account | Cuenta | Where money physically sits (PayPal, Bank, Cash…) |
| Source | Fuente | Where money came from — the system sources `Trabajo del acuerdo` and `Saldo inicial`; no longer maintained by hand (0038) |
| Funding lot | Lote de fondos | A traceable parcel of money of one source in one account |
| Source allocation | Origen del gasto | Which lots funded an expense/transfer |
| Monthly closure | Cierre mensual | Snapshot of a finished month |
| Confirmation | Confirmación de pago | The CLIENT's signed acknowledgement of a recorded payment |

## 5. OWNER capabilities (V1 definition of complete)

Five places in the navigation — **Inicio, Semanas, Pagos, Finanzas, Informes** —
and everything else behind them:

- **Inicio**: the current week, the month (generated / collected / outstanding),
  the balance, and the last movements.
- **Semanas**: the continuous timeline, each week's amount and state, the block
  editor, preview as CLIENT, publish and withdraw.
- **Pagos**: record a payment in seconds with automatic allocation; history;
  ask the CLIENT to confirm a payment; refund and void behind a confirmation.
- **Finanzas**: balance, accounts, the CLIENT's payments as income, expenses
  funded FIFO, transfers, reconciliation. The OWNER's other income is not kept
  here (BR-80).
- **Informes**: how the money is going, agreement health, monthly closure and
  every download.

Advanced things — refunds, reconciliation, manual allocation, the audit trail,
the catalogues — exist but sit behind `Más opciones`, `Avanzado` or a secondary
page. The daily loop stays short.

## 6. CLIENT capabilities (V1)

Login · dashboard (generated / paid / outstanding for the current month) ·
published weeks and their content · shared attachments · professional payment
history · confirming a payment the OWNER asks them to confirm · comments ·
reactions · notifications · profile & password.

The CLIENT can never see: drafts, personal finance, accounts, balances,
sources, categories, private attachments, owner notes, audit, closures,
settings, or any aggregate derived from private data.

## 7. Non-goals (V1)

**Absolutely never**: payment processing of any kind — no Stripe, no PayPal API,
no checkout, no cards, no payment intents, no subscriptions, no gateway
webhooks, no "pay now".

Also out: multi-currency / FX · multi-tenant SaaS UI · realtime collaborative
editing · kanban / sprints / task management · bank or PayPal API integrations ·
public landing page · email marketing · native apps · a user-management panel.

Out of scope around confirmations specifically: contracts and contract
templates · multiple signatories · generic document signing · advanced or
qualified electronic signature · certificates · SMS one-time codes · external
timestamping · blockchain anchoring · third-party e-sign providers.

## 8. Deferred (post-V1, designed for but not built)

Web Push delivery · ICS export · unusual-amount detection · provider adapters
(Twitch / PayPal / Bank) · additional currencies · additional workspaces and
members.

### Offline caching: deliberately not done

The app installs as a PWA and shows a proper offline page, but the service
worker caches **only** static assets — never HTML. Every page here is
personalised (balances, payments, private notes), so caching pages would leave
private figures in a store that outlives the session, on a device that may be
shared, in exchange for a convenience. The trade is not worth it for a
two-person finance app, so §168's "cache the last published week" is
intentionally not implemented. Writes offline were never on the table (§169).

## 9. Language policy

- User interface: **Spanish (es-ES)**.
- Code, database, identifiers, commits, technical docs: **English**.
- No mixing (`createPayment()` and `obtenerGastos()` never coexist).

## 10. Initial configuration

```
Currency         EUR (V1 accepts no other)
Locale           es-ES
Timezone         Europe/Madrid (workspace-level, authoritative)
Week             Monday → Sunday
Weekly rate      75,00 € (7500 minor units)
```
