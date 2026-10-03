# SMOKE_TEST

The first hour on a real deployment. Fifteen minutes, done by hand with the two
real accounts, because the point is to prove the deployment — Supabase Auth,
private Storage, RLS, the pooler, the cron — and not the code, which the suites
already cover locally.

Nothing here is automated against production on purpose: every step writes a
real payment, a real expense and a real signature into the OWNER's own books.

Run `pnpm preflight` first. If it is not clean, stop.

## A · OWNER

| # | Do | Expect |
|---|---|---|
| 1 | Open the site, sign in as OWNER | `/panel`, "Hola, …", the current week and the month's figures |
| 2 | `Semanas` → the current week → `Escribir informe` | the block editor opens |
| 3 | Add a text block, `Guardar` | "Cambios sin guardar" disappears |
| 4 | `Vista previa como cliente` | the CLIENT's view of the same content |
| 5 | `Publicar` | the button becomes `Retirar publicación` |
| 6 | `Pagos` → `+ Pago` → 75 €, method **PayPal**, today | the allocation preview names the week before saving |
| 7 | `Registrar pago` | the payment detail opens, the week turns `PAGADA` |
| 8 | In the payment, `Solicitar confirmación` | a link appears **once**, with a copy button |
| 9 | Copy it, reload the page | "Pendiente de confirmar · Caduca el …"; the link is gone for good |

## B · CLIENT

Use a second browser, or a private window. Do **not** reuse the OWNER session.

| # | Do | Expect |
|---|---|---|
| 10 | Paste the link while signed out | `/entrar?next=…`, not the home page |
| 11 | Sign in as CLIENT | lands back on the confirmation, not on `/cliente` |
| 12 | Read the summary | 75,00 €, PayPal, the date, and the week it covers |
| 13 | Try `Confirmar` before signing | disabled, with "Firma para poder confirmar." |
| 14 | Sign with a finger or the mouse, tick the box | `Confirmar` becomes enabled |
| 15 | `Confirmar` | "Pago confirmado" |
| 16 | Reload the same link | the outcome again — never the form |
| 17 | `Semanas` → the week published in step 5 | the content, no drafts, no figures that are not theirs |

## C · OWNER again

| # | Do | Expect |
|---|---|---|
| 18 | Reload the payment | "Confirmado por …" with the date |
| 19 | `Ver` | the frozen summary, the accepted statement, and the signature image |
| 20 | `Finanzas` → `+ Gasto` → 20 € from PayPal | "De dónde sale el dinero" names the CLIENT payment as the source |
| 21 | `Registrar gasto` | the balance drops by exactly 20 € |
| 22 | `Panel` | generated / collected / outstanding unchanged by the confirmation — only the expense moved money |

Step 22 is the one that matters most: confirming is an acknowledgement. If any
figure changed between steps 18 and 19, something is wrong.

## D · What must be refused

| Check | How | Expect |
|---|---|---|
| CLIENT → private finance | as CLIENT, open `/finanzas` | redirected, no data in the HTML |
| CLIENT → categories and movements | as CLIENT, open `/finanzas/gastos` and `/ajustes/categorias` | redirected |
| CLIENT → private exports | `curl -b <client cookie> -i https://<host>/api/exportar/finanzas` | `403` |
| anonymous → the confirmation | open the link in a private window | `/entrar?next=…`, never the summary |
| anonymous → anything | `curl -i https://<host>/panel` | `307` to `/entrar` |
| someone else → the confirmation | sign in as OWNER, open the CLIENT's link | sent to `/panel`; the OWNER can never sign it |
| the invitation route | open `https://<host>/invitacion/cualquier-cosa` | `404` — the route does not exist; there is no flag |
| the proposal route | open `https://<host>/cliente/pagos/propuestas/cualquier-cosa` | `404` — the route does not exist |
| the dormant RPCs | as OWNER or CLIENT, `select public.propose_payment(...)` / `create_invitation(...)` from a database client | `permission denied` (0050 revoked `authenticated`) |
| a refund after a request | record a payment, ask for a confirmation, record a refund, open the CLIENT's link | «Esta solicitud ya no está activa» / «Este pago ha cambiado…»; no form; `confirm_payment_request` answers `request_revoked` or `payment_changed` |

The confirmation rows are the ones a stolen link would try. Both are enforced in
PostgreSQL, not in the interface: `confirm_payment_request` compares the session
against the CLIENT named in the request, and no table involved grants `INSERT`
to anybody.

## E · The scheduled work

| Check | How | Expect |
|---|---|---|
| `pg_cron` | `select jobname, schedule from cron.job;` | four jobs |
| Vercel Cron | `curl -H "authorization: Bearer $CRON_SECRET" https://<host>/api/cron/storage-cleanup` | `{"due":0,"removed":0,"failed":0}` |
| without the secret | the same URL with no header | `401` |

## What already runs locally

Every step above except the deployment itself is asserted by the suites, so a
failure here points at configuration rather than at code:

| Steps | Test |
|---|---|
| 1–9, 18–19 | `tests/e2e/owner.spec.ts`, `tests/e2e/confirmations.spec.ts` |
| 10–17 | `tests/e2e/confirmations.spec.ts`, `tests/e2e/client.spec.ts` |
| 20–22 | `tests/e2e/owner.spec.ts`, `tests/integration/confirmations.test.ts` ("changes no money at all") |
| D | `tests/e2e/permissions.spec.ts`, `tests/rls/confirmations.test.ts` |
| E | exercised in development against the filesystem provider |
