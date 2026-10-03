# BUSINESS_RULES

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


Editable source of truth for business behaviour. Each rule has an ID so code,
tests and ADRs can reference it (`BR-xx`).

IDs are unique. Until 2026-09-25 the report rules reused the payment numbers:
the report rules BR-50…BR-57 are now **BR-130…BR-137**, and the second BR-55
of Payments («a month total…») is now **BR-59**. A `BR-5x` in older commits,
ADRs or audits about reports means `BR-13x`.

## Money

- **BR-01** Currency is `EUR`. V1 rejects any other currency at the DB level
  (`CHECK (currency = 'EUR')`).
- **BR-02** All money is stored as **integer minor units** (`bigint`).
  `75,00 € = 7500`. Floats are never used for money anywhere.
- **BR-03** Formatting/parsing happens only through `shared/money`
  (`formatMoney`, `parseMoneyInput`, `minorToMajor`, `majorToMinor`).

## Agreement and rate

- **BR-10** The agreement is **monthly**: **300,00 €/month** (0054), paid in
  four installments per calendar month (BR-30). A month never owes more or
  less than its rate whatever its length or how many weeks it "looks" like:
  never 375 € for a five-week month, never 299,99 €.
- **BR-11** Rates are versioned in `agreement_rates` with a half-open validity
  range `[effective_from, effective_until)`. Ranges of one agreement never
  overlap and never leave a gap while the agreement is `ACTIVE`.
- **BR-12** Changing the rate **only affects months that have not started**
  (0054): `set_agreement_rate` requires `effective_from` to be the first day
  of a month later than today; a month already running or past is never
  re-priced, nor is a materialised future installment that already holds
  money. The OWNER picks the month in Ajustes → Acuerdo, reads «La tarifa
  mensual cambiará de X a Y a partir de <mes>. Los meses anteriores
  permanecerán sin cambios.», and confirms; the change is audited
  (`rate.changed`, with the previous amount). Past payments, allocations,
  ledger rows, signatures and snapshots are untouched by definition.
- **BR-13** An installment copies its share of the monthly rate into
  `amount_due_minor` at creation time and **freezes** it.
- **BR-14** The applicable rate for a month is the rate effective on its first
  day; every installment of the month uses that rate, split by BR-30.
- **BR-15** Agreement states: `DRAFT`, `ACTIVE`, `PAUSED`, `ENDED`.

## Pauses

- **BR-20** A pause is a closed date range on an agreement. Pauses of the same
  agreement never overlap.
- **BR-21** No billable installment is generated for one that **overlaps** a
  pause at all. Rationale: a partially paused installment is not billed at full rate,
  and V1 does not support prorating.
- **BR-22** Periods that already existed before a pause was created are **not**
  deleted. If they must disappear from billing they are explicitly `VOID`ed by
  the OWNER, which is an audited action.
- **BR-23** Pauses suppress payment reminders for the paused range. Implemented in
  `run_notification_jobs()` since 0059 (it was not before). Because the four
  installments of a month exist from its first day, a pause only ever affects
  months that have not started; days of the current or a past month are not
  charged through BR-120.
- **BR-24** A voided installment is never generated again (0059): a void is
  the OWNER's decision that the installment should not exist, and it sticks
  (the weekly-era rule §13.8 regenerated it, so a void was undone by the next
  scheduler run or, for the current installment, by opening the home screen).

## Billing periods (monthly installments)

- **BR-30** A billing period is one of the **four installments of a calendar
  month** (0054): days `1–7`, `8–14`, `15–21` and `22 – last day of the
  month`. The fourth one is 7 to 10 days long on purpose (`22–28 feb`,
  `22–29 feb` in a leap year, `22–30 sep`, `22–31 jul`). No calendar week, no
  Monday, no last month: `app.installment_of` answers for any date in any
  year, and only the installments of months that have started are stored
  (all four of a month at once, because the debt is the month's). The
  amounts are `floor(rate / 4)` each plus one cent for each of the first
  `rate mod 4` installments, so **Σ installments = monthly rate exactly**
  (300,00 € → 75/75/75/75; 300,01 € → 75,01/75/75/75). `31 Aug – 6 Sep`
  cannot exist. The day an installment becomes owed is `ends_on + 1`.
- **BR-31** Installments form a continuous timeline with no gaps and no
  duplicated days; every month has exactly four. "Week N" is not a domain
  entity; the row is still called `billing_periods` for its forty readers.
- **BR-32** An installment belongs to the month that contains it (it never
  crosses a month). The monthly obligation is derived (`monthly_obligations`):
  due = Σ installments, paid = Σ min(allocated, due), pending = due − paid.
- **BR-33** `UNIQUE (agreement_id, starts_on, ends_on)` — generation is
  idempotent; re-running it never duplicates.
- **BR-34** Period status is **derived**, never a stored boolean:
  `net_allocated = Σ allocations − Σ reversals`
  | condition | status |
  |---|---|
  | `voided_at IS NOT NULL` | `VOID` |
  | `net_allocated = 0` | `PENDING` |
  | `0 < net_allocated < amount_due` | `PARTIAL` |
  | `net_allocated = amount_due` | `PAID` |
  | `net_allocated > amount_due` | `OVERPAID` |
- **BR-35** Installments are generated for every month from the agreement's
  start to the current month (inclusive), never for a month that has not
  started, and never before `agreement.starts_on` or after `ends_on` (an
  agreement that starts mid-month owes only the installments from its start).

## Payments

- **BR-40** A payment records money received from the CLIENT: amount, date,
  method, destination account, reference, notes, attachments.
- **BR-41** A payment may cover many periods; a period may receive many
  payments.
- **BR-42** `Σ net allocations of a payment ≤ payment.amount_minor`. The
  remainder stays unallocated and is shown as *crédito sin asignar*.
- **BR-43** Auto-allocation strategy: **oldest unpaid period first**, never
  exceeding each period's outstanding amount. The suggested allocation
  (*reparto sugerido*) is always shown for review before the OWNER records the
  payment and can be edited manually. It is a preview, not a payment proposal.
- **BR-44** Overpayment of a period is possible only through explicit manual
  allocation; auto-allocation never creates `OVERPAID`.
- **BR-45** Recording a payment is atomic: payment + allocations + finance
  income transaction + funding lot + audit event + notification, all or nothing.
- **BR-46** Payments are never deleted. They can be `VOIDED` (mistake) or
  partially/fully `REFUNDED` (money returned).
- **BR-47** A refund is a `payments` row of kind `REFUND` referencing the
  original payment. It creates reversal allocations, a reversing ledger
  transaction, and audit events. `Σ refunds ≤ original payment amount`.
- **BR-48** Voiding a payment reverses **all** of its effects (allocations,
  ledger, funding lots) and keeps the row with `status = VOIDED`.
- **BR-49** `recordPayment`, `recordRefund`, `voidPayment`, `recordExpense`,
  `publishWeek` accept an **idempotency key**; a repeated call with the same key
  returns the original result instead of duplicating. The same key with
  different data is refused (`idempotency_mismatch`), never silently replayed.
- **BR-50** A refund takes the payment's **spare credit first**, then the
  newest allocated weeks. Each reversal carries the refund's id, so voiding
  the refund restores exactly those weeks. Refunded money is never available
  to allocate again (`available = amount − allocated − refunded`).
- **BR-51** Voiding a payment revokes its open confirmation request; a
  voided payment cannot be signed. Voiding a refund restores the weeks it took
  from and voids its ledger mirror.
- **BR-52** The OWNER may **reallocate** a live payment between weeks
  atomically, with before/after/who/when/reason in the audit. A pending
  confirmation request that no longer describes the live distribution is
  revoked by the reallocation; a signed one is kept as history and shown by
  both sides as "an earlier distribution" (`matches_allocations = false`). A
  new signature needs a new request. Nothing signed is ever edited.
- **BR-53** **Historical payments** document money received before this
  installation's first week (`payments.historical`). They are real ledger
  money — account balance, month figures by method — but are never allocated,
  never count as credit and notify nobody. They are imported through
  `import_historical_payment`, idempotent by a stable `reference`.
- **BR-55** **A week is owed once it has ended** (0044). Payment is expected
  at the start of the following week: the week in progress carries a due
  date (`ends_on + 1`, "se paga el lunes 21") and is never counted as a debt;
  `coverage_summary` separates `outstanding_minor` / `weeks_due` /
  `next_pending` (ended, unpaid) from `current_week` / `upcoming_minor`.
  Month figures are month accounting and keep counting every week that ends
  in the month.
- **BR-56** The weeks before this installation are settled from the historical
  money through `settle_history(agreement, through)`, oldest week first,
  under an explicit, audited call (`history.settled`); the trigger that
  forbids allocating a historical payment holds for every other path. The
  fact stated is "the money of those months covered those weeks".
- **BR-57** **Payments are recorded by the OWNER after external receipt.**
  The CLIENT pays outside the application; the OWNER records the payment
  once the money has arrived, and the payment, its allocations and its ledger
  entries exist immediately. A signed confirmation may be requested
  afterwards (BR-100): it is optional evidence, and it creates no payment,
  moves no money and changes no balance. *Proposed payments* (0046 — a
  payment that only counts once the CLIENT signs it) are **OUT OF V1 /
  dormant**: the schema keeps `payment_proposals` and its functions, no
  interface creates or shows one, and no new financial data is created
  through them.
- **BR-58** A week that has **started** exists for its CLIENT (0047), report or
  no report: it is listed, it counts in her figures and it is owed once it
  ends. The draft's content stays hidden until published; future weeks do not
  exist for the CLIENT yet.
- **BR-54** A historical payment says how much of its date is known
  (`date_precision`): `DAY` when the day is real; `MONTH` when only the month
  is, in which case `paid_at` is an anchor inside the month used for sorting
  and month figures and is **never shown as a day** ("Julio de 2026", not
  "31 de julio"). `month_total = true` says the row is the month's total by
  that method and that the number of individual payments is unknown. Neither
  flag may appear on a normal payment.
- **BR-59** A month total is a fact about a month, not a payment: it is never
  allocated, never credit, never confirmed and **never refunded** (0043); an
  import mistake is corrected by voiding it and importing again. Precision
  is only ever completed in the honest direction — `DAY → MONTH`, or
  `month_total` from false to true — never the reverse, which would present
  an anchor as a real day or an aggregate as a known payment.

## Weekly reports and publishing

- **BR-130** Each billing period may have exactly one weekly report (draft).
- **BR-131** The draft is OWNER-only, always. `DRAFT` is never visible to CLIENT.
- **BR-132** Publishing creates an **immutable version** (`weekly_report_versions`
  + `weekly_report_version_blocks`) — a deep snapshot, including the specific
  attachment **versions** referenced.
- **BR-133** After publishing, the OWNER keeps editing the draft. The CLIENT
  keeps seeing the last published version. The OWNER sees "cambios sin publicar"
  when the draft differs from the published version.
- **BR-134** Publishing again creates version N+1; version N becomes
  `SUPERSEDED`. Version status: `PUBLISHED` | `SUPERSEDED` | `WITHDRAWN`.
- **BR-135** Withdrawing does not delete: the version becomes `WITHDRAWN`, the
  CLIENT loses access, and the internal publication history is preserved with
  actor, timestamp and optional reason.
- **BR-136** Draft edits use **optimistic concurrency**: the client sends
  `expected_version`; a mismatch returns a conflict error and never overwrites.
- **BR-137** Historical exports are generated from the published version
  snapshot, never from the current draft.

## Personal finance

- **BR-60** Personal finance is **OWNER-only** in every layer.
- **BR-61** Account balance is **derived from the ledger**. No mutable `balance`
  column is the source of truth.
- **BR-62** An account's opening balance is recorded as an `OPENING` ledger
  transaction attributed to the source *Saldo inicial / desconocido*, so it can
  fund later expenses like any other money.
- **BR-63** Transaction types: `INCOME`, `EXPENSE`, `TRANSFER`, `ADJUSTMENT`,
  `OPENING`, `REFUND`, `REVERSAL`.
- **BR-64** **Transfers are neither income nor expense.** They only move money
  between accounts and must preserve the source composition of the moved money.
  Since 2026-09-26 the interface offers **no way to record a transfer**
  (the OWNER does not move money between accounts here); `record_transfer`
  stays in the database for history, the seed and the golden dataset.
- **BR-65** Income may record `gross`, `fee`, `net` with the invariant
  `net = gross − fee`. The ledger and funding lots use **net**.
- **BR-66** Every outflow (expense, transfer-out) is fully funded by
  `source_allocations` against `funding_lots`:
  `Σ allocations of an outflow = |outflow amount|`.
- **BR-67** Default funding strategy is **FIFO** (oldest available lot first),
  overridable manually per expense.
- **BR-68** A lot can never be consumed beyond its amount; an allocation is
  always `> 0`; reversals are explicit rows, not negative allocations.
- **BR-69** Reconciliation never edits history: it creates an audited
  `ADJUSTMENT` transaction for the difference.
- **BR-70** Archiving an account, category or source never alters history:
  past records keep their name, icon and relations, and reports keep working.
  Entities with history are never hard-deleted. An archived account can be
  **recovered** from `/finanzas/cuentas` (2026-09-26): archiving an account
  that still held money used to hide that money for good.

## Client work income

- **BR-75** A CLIENT payment creates exactly **one** `INCOME` transaction with
  `source = Trabajo CLIENT` and `account = payment.destination_account`. It is
  linked to the payment (`finance_transactions.payment_id`) so analytics never
  double-counts.
- **BR-76** Professional metrics and personal metrics are different lenses over
  the same event and are always labelled distinctly (see BR-90).

## Other income of the OWNER — out of scope (0038)

- **BR-80** The app records the CLIENT's payments (by PayPal, cash, transfer or
  any method the OWNER declares) and the OWNER's private **expenses**. It does
  **not** keep the OWNER's other income (Twitch, sponsorships, anything else)
  up to date: no income form, no expectations, no recurring rules, no
  reminders, no income sources to maintain.
- **BR-81** The structures stay for the ledger and for data recorded before
  0038: `income_sources` (the system source `CLIENT_WORK` receives every
  payment; `INITIAL` receives opening balances), `income_expectations`,
  `recurring_income_rules` (all rules set inactive). Old movements keep their
  source and still count in the personal figures; nothing was deleted.
- **BR-82** PayPal as the CLIENT's payment method is unaffected: a 75 € PayPal
  payment from the CLIENT is a payment like any other and lands in the PayPal
  account.

## Analytics vocabulary

- **BR-90** Five distinct measures, never conflated, every one computed
  **week by week** (0038, 0040) so the excess of one week never covers
  another:
  | Term (es-ES) | Definition |
  |---|---|
  | **Del mes** (was «Generado / Debido») | Σ `amount_due` of non-void periods assigned to the month |
  | **Pagado** (was «Cobrado / Cubierto») | Σ `min(allocated, amount_due)` per period |
  | **Pendiente** | Σ `max(amount_due − allocated, 0)` per period |
  | **Pagado de más** | Σ `max(allocated − amount_due, 0)` per period, reported apart |
  | **Recibido en el mes** | Σ payments − refunds whose `paid_at` falls in the month, in the workspace timezone |

  `Del mes = Pagado + Pendiente` always. Example: week A owes 75 and holds
  150, week B owes 75 and holds 0 → del mes 150, pagado 75, pendiente 75,
  pagado de más 75. Since 2026-09-24 every screen and export says **Del mes /
  Pagado / Pendiente** and the page that paints the installments is the
  **Calendario** (it was «Cobertura»); the database names do not change. The figures come from `month_summary`, `monthly_series`,
  `client_monthly_summary` and `coverage_summary`; no screen recomputes them.
- **BR-91** Status is never communicated by colour alone (icon + text + colour).

## Monthly closure

- **BR-95** Closing a month stores a snapshot sufficient to reproduce the
  reported figures later. Only a **past** month can be closed, judged in the
  workspace timezone; the checklist (`month_close_checklist`) names blockers
  and warnings first.
- **BR-95b** A closure freezes **dated money**: nothing can be recorded,
  refunded, voided or reconciled with a date inside a closed month. It does
  not freeze coverage: a later payment may still be applied to a week of a
  closed month, and the live figures show it; the stored snapshot does not
  change.
- **BR-96** Reopening is OWNER-only, audited (actor, timestamp, optional
  reason), and never deletes the previous closure record.
- **BR-97** The annual summary is derived from the ledger and history; it needs
  no irreversible annual close.

## Payment confirmations

- **BR-100** Payment confirmations are acknowledgements. They create no
  payment and change no debt. The one thing a signature may add is the
  CLIENT's **voluntary extra** (BR-110), booked with the signature in the same
  transaction so the amount signed is always the amount recorded.
- **BR-101** A confirmation request freezes a **snapshot** of the payment at the
  moment it is created: amount, currency, method, `paid_at` and the list of
  weeks it was applied to. Later edits to the payment never change what the
  CLIENT was shown; the OWNER revokes and asks again instead.
- **BR-102** A payment has at most **one open request** at a time. Revoked and
  expired requests stay in history.
- **BR-103** A request expires after 14 days by default. `PENDING`, `CONFIRMED`,
  `REVOKED` and `EXPIRED` are derived from `confirmed_at`, `revoked_at` and
  `expires_at`, never stored as a separate flag.
- **BR-104** Only the CLIENT named in the request may confirm it, and only from
  their own session. Holding the link is not enough.
- **BR-105** Confirming requires both the accepted statement (a versioned text,
  currently `v3`; `v3+extra` when an extra was added) and a hand-drawn
  signature. Neither alone confirms. The confirmation stores
  `base_amount_minor`, `extra_minor` and `total_minor` (derived) for ever.
- **BR-106** A confirmation is immutable and unique per request: it can never be
  edited, deleted or repeated, and a second submit is a no-op.
- **BR-107** This is a private acknowledgement between two people. It is not a
  qualified electronic signature, a notarised contract or a legal certificate.

## Extras (0054)

- **BR-110** An **extra** is a voluntary amount the CLIENT adds while signing
  a confirmation (`+5 €`, `+10 €`, `+20 €` or another amount up to
  `app_settings.max_extra_minor`, 500 € by default). Nothing is preselected;
  «Sin extra» is the default. Never called a tip or a donation anywhere.
- **BR-111** The extra is **not debt**: it does not reduce any `amount_due`,
  does not allocate to any installment, does not enter FIFO, is not credit
  for later installments and changes no installment's status.
  `base 75 + extra 10 = total received 85; applied to debt 75; extra 10`.
- **BR-112** It lives on the payment (`payments.extra_minor`) and in the ledger
  as its **own income row** under the system source `EXTRA`
  (`finance_transactions.mirror_part = 'EXTRA'`), dated the day of the payment
  it tops up, in the same account. If that month is already closed the extra
  is refused (`extra_month_closed`, 0063) with a message that tells the CLIENT
  they can sign without it; nothing is written into a closed month. Money received = base + extra, always with
  the breakdown; "debt collected" never includes an extra.
- **BR-113** It is booked **at signature time**, atomically with the
  confirmation (`confirm_payment_request(token, signature, extra)`), because
  in this app the money is recorded by the OWNER before the signature and the
  signature is the payer's declaration; before the signature the extra does
  not exist anywhere. `payment_changed` treats any extra on the payment other
  than the signed one as a change.
- **BR-114** A refund names its **base part and its extra part explicitly**
  (`record_refund(…, p_extra_minor)`): the base comes out of credit and then
  of the most recent installments, the extra out of the extra's own lot. A
  void reverses both rows. Nothing is guessed.
- **BR-115** An overpayment is **not** an extra: 100 € recorded against 75 €
  owed is 75 € allocated + 25 € credit, `extra_minor = 0`. Only what the
  CLIENT selected as an extra is an extra.
- **BR-116** The OWNER never edits a signed extra; the OWNER's history
  (`payment_extras`, Finanzas → Extras) and metrics (`extras_summary`) read
  it. Historical payments carry `extra_minor = 0`.

## Days not charged (0059)

- **BR-120** The OWNER may decide not to charge some days (illness, a trip…):
  a **ticket of days not charged** (`day_cancellations`) names the days, the
  reason (required, shown to the CLIENT) and, per installment the days touch,
  the amount taken off (`day_cancellation_lines`). The database suggests the
  proportional part — `round(installment × days / days of the installment)` —
  and the OWNER may write any other amount up to what the installment still
  owes. Only days of months that have started (their installments exist).
- **BR-121** Nothing changes until the CLIENT **signs** the ticket, the same
  gesture as a payment confirmation (statement + hand-drawn signature,
  `confirm_day_cancellation`). Then, in one transaction, each installment
  lowers `amount_due_minor` and records it in `cancelled_minor`; one cancelled
  in full owes 0 € and reads `CANCELLED`. Month figures (due, pending) follow
  by themselves.
- **BR-122** Money an installment held beyond its new amount moves to the
  oldest installment still owing (newest payment first); with none, it stays as
  credit on its payment. A pending payment confirmation whose split changed is
  revoked. Money settled from the history (`settle_history`) is never moved:
  only what it left unpaid can be cancelled.
- **BR-123** While a ticket waits for its signature no overdue notice is sent
  for its installments, to either side; if it is withdrawn, expires (14 days)
  or is annulled, the CLIENT's seven-day notice window counts from then.
- **BR-124** Tickets are never edited or deleted. Before the signature the
  OWNER may **withdraw** one; after it, **annul** it with a reason the CLIENT
  is notified of — the installments owe again what it took off, and money that
  moved when it was signed stays where it went. Live tickets (pending or
  signed) of one agreement never overlap.
- **BR-125** Both sides keep the record: the ticket (days, amount, reason,
  installments, who and when), the installment pages, the calendar (signed
  days painted as cancelled) and the payment receipt of those installments,
  which lists the days and amount but never the reason.

## Notices, reminders and the end of the agreement (0060)

- **BR-126** «Ya te he pagado»: the CLIENT tells the OWNER of a payment —
  amount, day (never in the future), optional method, note and one image or
  PDF as proof (`submit_payment_notice`, upload ticket `PAYMENT_PROOF`). It is
  a message, **not money**: nothing is allocated until the OWNER records the
  payment. The same amount and day may not be open twice (a unique index
  since 0062, so two taps at once cannot both pass). The OWNER either
  records it (the payment form arrives filled in, and `record_payment` +
  `resolve_payment_notice` run in one transaction) or dismisses it with a
  reason the CLIENT is notified of. Resolving again with the same payment is
  a no-op (a retried «Registrar pago»). Notices are never edited or deleted.
- **BR-127** The day an installment ends, if it still owes and is neither
  paused nor waiting for a days-not-charged signature, the CLIENT gets one
  «vence mañana» notice (`INSTALLMENT_DUE_SOON`, once per installment).
- **BR-138** The payment day is the day after an installment ends. That
  day, if it still owes, both the CLIENT and the OWNER get one «¡Hoy es día de
  pago!» notice with what is left to pay (`PAYMENT_DAY`, 0064). From the next
  day the CLIENT gets one overdue notice and the OWNER a weekly «cuota sin
  cobrar» in the inbox, of which only the first reaches the phone. No payment
  reminder goes out, to either side, while a «ya te he pagado» waits for the
  OWNER (BR-126).
- **BR-128** The OWNER may **end** an agreement on the last day of an
  installment (7, 14, 21 or end of month) after seeing the settlement
  (`agreement_settlement`: what is still owed up to that day, what is left as
  credit, which later installments disappear). Ending voids the later
  installments (reason «Acuerdo finalizado») and stops generating new ones; it
  is refused while any of them holds money. Unsigned days-not-charged tickets
  that touch those installments are withdrawn with the same reason (0062) —
  they could never be signed — and the settlement lists them first. The
  CLIENT is notified. It can be
  **reopened**, which restores those installments and clears the end date.
  What was owed up to the end is still owed.

## Retention

- **BR-98** Read notifications older than 12 months may be purged (configurable).
- **BR-99** Audit events are retained long-term and are never auto-purged in V1.
