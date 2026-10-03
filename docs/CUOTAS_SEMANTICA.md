# Semántica de las cuotas (0054) · conclusión previa a la Fase 1

Leído en `supabase/schema/03_billing.sql`, `05_payments.sql`, `09_read_models.sql`
(`coverage_summary`, `month_summary`, `monthly_obligations`,
`client_billing_periods`) y en `src/modules/coverage/coverage.ts`.

## Qué existe en la base de datos

- Una **cuota** es una fila de `billing_periods`: días 1–7, 8–14, 15–21 o
  22–fin de mes (`app.installment_of`; un trigger rechaza cualquier otro
  rango). Su importe es `app.installment_amount(tarifa, índice)`: la tarifa
  mensual entre cuatro, con los céntimos sobrantes en las primeras. Las
  cuatro suman exactamente la tarifa (300 € → 75 · 75 · 75 · 75).
- `ensure_billing_periods` materializa **las cuatro cuotas de cada mes que
  ya ha empezado**, del inicio del acuerdo hasta el mes de hoy. Un mes que
  no ha empezado no tiene filas (es una fórmula). Por tanto en el mes en
  curso existen cuotas pasadas, la actual y las futuras del mes.
- `status` (PENDING · PARTIAL · PAID · OVERPAID · VOID) depende **solo del
  dinero asignado**, nunca de la fecha: lo mantiene un trigger a partir de
  `app.period_allocated`.

## Los dos ejes: dinero y tiempo

| Eje | Valor | Definición exacta |
|---|---|---|
| dinero | PENDIENTE | asignado = 0 |
| dinero | PARCIAL | 0 < asignado < importe |
| dinero | PAGADA | asignado = importe |
| dinero | DE MÁS | asignado > importe (`OVERPAID`) |
| tiempo | PASADA | `ends_on < hoy` (hoy en la zona horaria del espacio) |
| tiempo | ACTUAL | `starts_on ≤ hoy ≤ ends_on` |
| tiempo | FUTURA | `starts_on > hoy` (existe como fila si su mes ya empezó) |

**VENCIDA** = pasada **y** no pagada del todo (`ends_on < hoy` y
`asignado < importe`). Es la única combinación que el modelo trata como
deuda exigible: `coverage_summary.weeks_due`, `next_pending`,
`outstanding_minor`, `pending_periods` del panel del OWNER y
`paidThrough().outstandingMinor` cuentan exactamente eso.

## La cuota actual y la futura no están vencidas

- La cuota **actual** «se paga el día siguiente a su fin» (`due_on =
  ends_on + 1`, 0044). Hasta entonces su dinero es `upcoming_minor`, no
  deuda. El texto «Se paga el martes 22 de septiembre, cuando termine la
  cuota» es fiel.
- Una cuota **futura** del mes en curso existe, tiene importe y **forma
  parte de la obligación del mes** (`month_summary.generated_minor` y
  `monthly_obligations.amount_due_minor` suman las cuatro), pero **no es
  exigible** hasta que termine. Se puede pagar por adelantado: el reparto
  automático (`plan_payment_allocation`) recorre todas las cuotas con dinero
  pendiente por fecha, futuras incluidas, y `set_agreement_rate` solo
  cambia el precio de meses que no han empezado.

## Consecuencia para la interfaz

- «**Pendiente este mes**» (`monthly_obligations.outstanding_minor`) = lo
  que queda por pagar de las cuatro cuotas del mes, esté vencido o no.
- «**Vencido**» (`coverage_summary.outstanding_minor`) = solo cuotas pasadas
  sin cubrir.
- «**Estás al día**» significa exactamente «no hay ninguna cuota vencida»
  (`weeks_due = 0`), y puede convivir con «pendiente este mes 150 €»
  siempre que la pantalla diga las dos cosas con esos nombres.
- La cuota futura se etiqueta «**Aún no ha empezado**» (con su importe), no
  «sin obligación»: es obligación del mes, pero todavía no vencida.
- La cuota actual se etiqueta «**Actual**» + su estado de dinero (normalmente
  pendiente) + «se paga el <día siguiente al fin>».

Nada de lo anterior se cambia en la Fase 1; la UI se limita a representarlo.
