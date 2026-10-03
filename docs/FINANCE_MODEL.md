# FINANCE_MODEL

How money is represented, moved and traced. Every example uses minor units.

## 1. Two ledgers, one truth

| Lens | Question it answers | Tables |
|---|---|---|
| **Professional (billing)** | What did the CLIENT owe and pay for which week? | `billing_periods`, `payments`, `payment_allocations` |
| **Personal (ledger)** | Where is my money, where did it come from, where did it go? | `finance_transactions`, `finance_entries`, `funding_lots`, `source_allocations` |

A CLIENT payment appears in **both**, linked by `finance_transactions.payment_id`.
Reports always label which lens they use (BR-90), so 300 € never counts twice.

## 2. Money representation

`bigint` minor units. `75,00 € → 7500`. Conversions only through
`shared/money`. The DB never stores `numeric` money. Input parsing accepts
`75`, `75,5`, `75,50`, `1.234,56` (es-ES) and rejects anything else.

## 3. Worked examples

### 3.1 Simple payment (§256)

```
Payment  75,00 €  PayPal  today
```
Transaction:
```
payments             +1 row  amount 7500, method PayPal, dest_account PayPal
payment_allocations  +1 row  ALLOCATION 7500 → week 18–24 Aug   (auto, FIFO)
finance_transactions +1 row  INCOME 7500, source=Trabajo CLIENT, payment_id=…
finance_entries      +1 row  account=PayPal  +7500
funding_lots         +1 lot  PayPal / Trabajo CLIENT / 7500 / lot_date=paid_at
audit_events         payment.created
notifications        PAYMENT_RECORDED → CLIENT
```
Week status → `PAID` (7500 / 7500).

### 3.2 One payment, several weeks (§257)

```
Payment 150,00 €
```
Suggested allocation — *reparto sugerido* — (oldest outstanding first):
```
Week A  7500
Week B  7500
```
Editable before confirming; e.g. `A 7500 / B 5000 / C 2500`.
Ledger side: **one** income of 15000 and **one** lot of 15000 (allocation to
periods is a billing concept, funding lots are an account concept).

### 3.3 Partial payment (§258)

```
Week due   7500
Payment    5000  → allocation 5000  → PARTIAL (5000/7500, outstanding 2500)
Payment    2500  → allocation 2500  → PAID
```

### 3.4 Unallocated remainder

```
Payment 10000, only one outstanding week of 7500
→ allocation 7500, unallocated 2500 shown as "crédito sin asignar"
```
Auto-allocation never creates `OVERPAID` (BR-44); the remainder is allocated
later, manually or when the next week is generated.

### 3.5 Refund (§259)

Original payment 15000 allocated `A 7500 / B 7500`. Refund of 7500:

```
payments             +1 row  kind=REFUND, parent=original, amount 7500
payment_allocations  +1 row  REVERSAL 7500 reverses allocation(B)
finance_transactions +1 row  REFUND −7500 (entry account=PayPal −7500)
source_allocations   consumes lot(s) of the original income for 7500,
                     or reverses unconsumed lot capacity — see §5.3
audit_events         payment.refunded
```
Original payment row is preserved intact. Week B returns to `PENDING`.

### 3.6 Void a payment (§48)

Reverses every allocation, reverses the ledger transaction, releases/reverses
lot capacity, sets `status = VOIDED`, keeps the row and full audit trail.

### 3.7 Twitch income (§260) — historical example; the flow is retired (0038)

The mechanics below are how any external income *was* recorded and still
explain the rows that exist from before 0038. There is no income form,
expectation or rule in the interface any more (BUSINESS_RULES BR-80).

```
184,36 €  → 18436, account PayPal, source Twitch
finance_transactions INCOME gross 18436 fee 0 net 18436
finance_entries      PayPal +18436
funding_lots         PayPal / Twitch / 18436
income_expectations  status CONFIRMED, confirmed_transaction_id set
```
With fees: `gross 20000, fee 1200, net 18800` → entry and lot use **18800**.

### 3.8 Expense with FIFO funding (§261)

```
Expense 20,00 € Alimentación PayPal
```
Available lots in PayPal (FIFO by `lot_date`):
```
lot#1  Trabajo CLIENT   remaining 1500
lot#2  Twitch           remaining 9000
```
Result:
```
finance_transactions EXPENSE 2000, category=Alimentación
finance_entries      PayPal −2000
source_allocations   lot#1 → 1500 ; lot#2 → 500
```
The UI shows *"Financiado con: 15,00 € Trabajo CLIENT · 5,00 € Twitch"* and
allows switching to manual before saving (§93).

### 3.9 Transfer preserving origin (§262/§96)

```
PayPal → Bank, 100,00 €
```
Origin lots consumed FIFO: `Twitch 6000`, `Trabajo CLIENT 4000`.
```
finance_transactions TRANSFER 10000, transfer_group_id=G
finance_entries      PayPal −10000 ; Bank +10000
source_allocations   consumes PayPal lots: Twitch 6000, CLIENT 4000
funding_lots         Bank / Twitch / 6000 (parent = origin lot)
                     Bank / CLIENT / 4000 (parent = origin lot)
```
A transfer is **not** income and **not** expense; it never appears in monthly
income/expense totals, only in balances (BR-64).

### 3.10 Opening balance (§74)

Creating account *PayPal* with 200,00 € initial:
```
finance_transactions OPENING 20000, source=Saldo inicial / desconocido
finance_entries      PayPal +20000
funding_lots         PayPal / Saldo inicial / 20000, lot_date = account start
audit_events         account.created (with opening balance)
```
No mutable `opening_balance` column exists (ADR-002).

### 3.11 Reconciliation (§97)

Real PayPal balance 187,50 €, app says 190,00 €:
```
finance_transactions ADJUSTMENT −250, description "Conciliación PayPal"
finance_entries      PayPal −250
source_allocations   consumes lots FIFO for the negative adjustment
audit_events         account.adjusted (actor, previous, new, reason)
```
A positive adjustment creates a lot with source *Saldo inicial / desconocido*.
Balances are never edited silently.

## 4. Invariants (all enforced in the database)

| # | Invariant |
|---|---|
| F-1 | `Σ net allocations(payment) ≤ payment.amount_minor` |
| F-2 | `Σ refunds(payment) ≤ payment.amount_minor` |
| F-3 | period status = derived from net allocations (BR-34) |
| F-4 | `net = gross − fee`, all ≥ 0 |
| F-5 | `TRANSFER` header has exactly 2 entries summing to 0 |
| F-6 | every outflow entry is fully funded: `Σ net source_allocations = |amount|` |
| F-7 | no lot is consumed beyond its amount |
| F-8 | lot and consumer entry share the same account and currency |
| F-9 | `account_balance = Σ entries` of ACTIVE transactions (no cached truth) |
| F-10 | one active ledger mirror per payment (`UNIQUE payment_id WHERE ACTIVE`) |

F-1, F-6 and F-7 use `DEFERRABLE INITIALLY DEFERRED` constraint triggers so
multi-row operations can be built up inside one transaction and validated at
commit.

## 5. Transaction boundaries (§212)

Each of these is **one** PostgreSQL function (RPC), one transaction, all-or-nothing:

| Operation | Writes |
|---|---|
| `record_payment` | payment, allocations, income transaction + entry + lot, audit, notification, idempotency |
| `record_refund` | refund payment, reversal allocations, refund transaction + entry, lot adjustments, audit, notification |
| `void_payment` | reversal allocations, reversing transaction, lot release, audit |
| `record_expense` | transaction, entry, source allocations (FIFO or manual), audit |
| `record_income` | transaction, entry, lot, optional expectation resolution, audit |
| `record_transfer` | transaction, 2 entries, source allocations, destination lots, audit |
| `reconcile_account` | adjustment transaction, entry, lots/allocations, audit |
| `publish_weekly_report` | version, version blocks (deep copy), supersede previous, report pointers, audit, notification |
| `withdraw_publication` | version status, report pointer, audit, notification |
| `close_month` / `reopen_month` | closure row, snapshot, closure event, audit |
| `ensure_billing_periods` | periods (idempotent), audit |

### 5.1 Concurrency

Funding consumption locks candidate lots with `SELECT … FOR UPDATE ORDER BY
lot_date, id` before writing allocations, which serialises concurrent expenses
on the same lots and makes double-spend impossible (§213). Payment functions
lock the payment row; publishing locks the report row.

### 5.2 Idempotency

Critical functions take `p_idempotency_key`. The key is inserted first
(`UNIQUE` violation ⇒ return the stored result). Double taps and retries are safe.

### 5.3 Reversal of funded money

If a refunded/voided income's lot was already partially consumed, the lot cannot
simply vanish. Rule: reversal consumes remaining lot capacity first; any part
already spent is compensated by a `REVERSAL` transaction that creates a negative
adjustment attributed to the same source, so `Σ lots = Σ balance` stays true and
the discrepancy is visible instead of silently corrupting the FIFO chain.

## 6. What the CLIENT can see of all this

Only: `billing_periods` (due), net allocations (paid/outstanding) and payment
dates/methods for their own agreement. Never accounts, entries, lots, sources,
categories, fees or balances. Enforced by the `client_*` security-barrier views
(PERMISSIONS §4).
