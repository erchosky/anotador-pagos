# Fase 1 · Arreglar lo que ya existe

Entrega de la fase acordada: nada de funcionalidad nueva, solo la interfaz, el
vocabulario y un error real del modelo. Lo que sigue responde, en orden, a los
diez puntos que pediste.

---

## 1 · Resumen de cambios

**Semántica de las cuotas (antes de tocar nada).** `docs/CUOTAS_SEMANTICA.md`
documenta qué significa cada estado en 0054 y en los ayudantes de TypeScript. La
conclusión que ha guiado todo lo demás: el estado de una cuota es **dinero**
(PENDING/PARTIAL/PAID/OVERPAID), y el eje temporal es **otra cosa** (pasada,
actual, futura). Una cuota futura existe, forma parte de la obligación del mes y
**no es exigible**. Vencida = ya terminó y no está pagada. La cuota en curso se
paga el día siguiente a su fin. El modelo no ha cambiado.

**El bug del acuerdo mensual (P0-3).** `month_summary` cogía la tarifa del
acuerdo más antiguo del workspace, así que con dos acuerdos la pantalla de
inicio mostraba 90 € en vez de 300 €. Arreglado en `0057`.

**Vocabulario.** «Semana» ha desaparecido de todo lo que lee una persona:
pantallas, navegación, avisos, notificaciones push, exportaciones PDF y XLSX,
estados vacíos, errores y mensajes de éxito.

**Componente común de cuotas.** `InstallmentTimeline` (las cuatro del mes) e
`InstallmentRow` (una cuota como fila), con un único estado calculado a partir
de dinero × tiempo. Se usan en el panel OWNER, el panel CLIENT, el listado de
cuotas, el calendario y la aplicación de un pago.

**Panel CLIENT.** Reescrito: primero lo que espera su firma, después el mes
(acuerdo, pagado, pendiente, barra), después la cuota actual con su fecha de
pago, después las cuatro cuotas, y por último el historial. «Estás al día» es
secundario y significa lo que dice: ninguna cuota vencida.

**Panel OWNER.** Tres bloques: ESTE MES (obligación y cuotas), AHORA (dinero
recibido, desglose por método, extras, último pago y su confirmación) y NECESITA
TU ATENCIÓN (solo cuando hay algo que hacer). «Tu dinero» y «Últimos
movimientos» se han ido a Finanzas, donde ya vivían.

**Registrar pago.** Atajos calculados con los datos reales («Cuota actual · 75
€», «Pendiente del mes · 150 €»), botón con el importe encima y barra de acción
fija sobre la barra de pestañas. Al guardar, «Pago registrado» con la acción
«Pedir confirmación».

**Confirmación del CLIENTE.** Texto nuevo del extra, casilla grande, chips que
caben en una pantalla de 320 px, botón fijo con el total y pantalla de éxito con
el importe, la fecha y dos salidas.

**Detalle de pago (OWNER).** Jerarquía: total recibido → datos → aplicación del
pago → confirmación → comprobantes → historial → zona de acciones, separada y al
final. Las cifras a cero ya no se imprimen.

**Kit.** Escala tipográfica en tokens, `Select` con chevron, `Chip`/`ChipRow`
únicos, `Checkbox` de 24 px, `StickyActionBar`, `ActionZone`, iconos distintos
para pago/reembolso/extra, `--faint` con contraste ≥ 4,5:1 y esqueletos de
carga por forma.

## 2 · Capturas antes y después

`docs/screenshots/fase1/antes/` y `docs/screenshots/fase1/despues/`, 22 imágenes
cada una: panel OWNER, calendario, cuotas, pagos, registrar pago, detalle de
pago, extras, panel CLIENT, cuotas del cliente, pagos del cliente y pantalla de
confirmación, a 390×844 y a 1280×900.

Se regeneran con `pnpm tsx scripts/screenshots.ts <carpeta>`.

## 3 · Componentes nuevos

| Componente | Dónde vive | Qué hace |
| --- | --- | --- |
| `InstallmentTimeline` | `src/modules/coverage/components/installment-timeline.tsx` | Las cuotas del mes en una fila que cabe en 320 px |
| `InstallmentRow` | idem | Una cuota como fila, con icono, palabra, color e importe |
| `InstallmentStateBadge` | idem | La etiqueta de estado de una cuota |
| `InstallmentLegend` | idem | La leyenda que comparten calendario y timeline |
| `ConfirmationSuccess` | `src/modules/confirmations/components/confirmation-success.tsx` | La pantalla de «Pago confirmado» |
| `Chip`, `ChipRow` | `src/shared/ui/chip.tsx` | El filtro y la elección, en todas las pantallas |
| `Checkbox` | `src/shared/ui/field.tsx` | Casilla de 24 px con el color de acento |
| `StickyActionBar` | `src/shared/ui/sticky-bar.tsx` | La acción principal al alcance del pulgar |
| `ActionZone`, `ActionRow` | `src/shared/ui/action-zone.tsx` | Las acciones con consecuencias, apartadas |
| `PaymentKindIcon` | `src/shared/ui/icons.tsx` | Un icono por tipo de movimiento |
| `SkeletonDashboard/List/Detail/Form` | `src/shared/ui/skeleton.tsx` | Las cuatro formas de carga |

Además: `installmentState`, `STATE_LABEL` y `missingOf` en
`src/modules/coverage/coverage.ts`, once `loading.tsx` en las rutas principales,
y `inInstallmentWords` en `src/shared/errors/errors.ts`.

## 4 · Dónde sigue apareciendo «semana», y por qué

Ninguna persona lee ya esa palabra. Lo que queda es interno:

- **Rutas**: `/semanas`, `/cliente/semanas`, `/vista-cliente/semanas`,
  `?semana=<id>` y `?vista=semanas` del CSV. Renombrarlas rompería enlaces ya
  enviados (avisos, notificaciones push, enlaces de confirmación) sin que nadie
  gane nada.
- **Base de datos**: tablas, vistas y funciones (`billing_periods`,
  `weekly_reports`, `publish_week`…) y los mensajes que lanzan. Cambiarlos
  significaría reescribir el esquema entero por una palabra.
- **Código**: variables, tipos y props (`week`, `WeekListItem`, `weekBasePath`).
- **`inInstallmentWords`**: la función que traduce la palabra de los mensajes
  SQL antes de que lleguen a la pantalla. `errors.test.ts` recorre
  `supabase/schema/*.sql` y falla si algún mensaje se le escapa.
- **Datos de prueba**: los títulos «Semana de prueba E2E» y «Semana con galería»
  que escriben los tests.

## 5 · El bug de la tarifa

**Causa.** `month_summary` buscaba la tarifa así:

```sql
select r.amount_minor from public.agreement_rates r
 where r.agreement_id = (select id from public.agreements
                          where workspace_id = p_workspace
                          order by starts_on limit 1)   -- el más antiguo
```

Con más de un acuerdo en el workspace (uno pausado de 90 €, el activo de 300 €),
la pantalla de inicio enseñaba la tarifa del pausado. Las cuotas, los cobros y
los saldos eran correctos: el error era solo de esa cifra.

**Definición correcta.** La tarifa del mes es la del acuerdo que generó las
cuotas de ese mes; si el mes todavía no tiene cuotas, la del acuerdo vigente
(ACTIVE o PAUSED) más reciente.

**Arreglo.** `supabase/migrations/0057_month_rate_of_the_month.sql`, un
`create or replace` de `month_summary` y nada más. Mismo cuerpo salvo esa
búsqueda. `app.schema_version()` pasa a `v1.4-2026-09-18`.

**Prueba de regresión.** `tests/integration/monthly-installments.test.ts`,
bloque «the rate the home screen shows (0057)»: inserta un segundo acuerdo
pausado con tarifa distinta y comprueba que septiembre informa 300 € de tarifa y
300 € generados, y que diciembre informa la tarifa vigente con 0 € generados.

**Sin efecto en las cifras financieras.** Comparación objeto a objeto de la
cadena heredada + 0055 + 0056 + 0057 contra `supabase/schema`: 0 diferencias. El
dataset dorado (`golden.lock.json`) no se movió ni un céntimo.

**0057 NO está aplicada a producción.** Está preparada, probada y verificada en
local. Aplicarla es una decisión tuya; se aplica igual que 0055 y 0056.

## 6 · Resultados de las pruebas

| Comprobación | Resultado |
| --- | --- |
| `pnpm lint` | limpio |
| `pnpm typecheck` | limpio |
| unitarias + componentes | 223 en 37 ficheros |
| integración | 290 en 41 ficheros |
| RLS | 155 en 4 ficheros |
| E2E (Playwright, móvil + escritorio) | 144 pasan, 4 omitidas |
| `pnpm build` | correcto |
| `pnpm check:overflow` | sin scroll horizontal |

Tests nuevos: `src/shared/errors/errors.test.ts` (la traducción de la palabra,
contrastada contra el esquema SQL) y `src/shared/ui/contrast.test.ts` (los
colores de texto contra las dos superficies, en los dos temas).

Tests actualizados por el cambio de vocabulario o de estructura:
`block-editor.test.tsx`, `owner.spec.ts`, `gallery.spec.ts`,
`confirmations.spec.ts`, `client.spec.ts`, `client-payments.spec.ts`.

## 7 · Rutas probadas

`/panel`, `/calendario`, `/semanas`, `/semanas/[id]`, `/pagos`, `/pagos/nuevo`,
`/pagos/[id]`, `/finanzas/extras`, `/finanzas/gastos`, `/informes`,
`/informes/cierre`, `/actividad`, `/cliente`, `/cliente/semanas`,
`/cliente/pagos`, `/cliente/calendario`, `/cliente/pagos/[id]/confirmar`,
`/cliente/confirmar/[token]`, `/vista-cliente`.

## 8 · Resoluciones probadas

320, 375, 390, 430, 768 y 1280 px de ancho. `pnpm check:overflow` recorre las
pantallas principales a cinco de esos anchos y falla si el documento se
desplaza a lo ancho. Resultado: ninguna lo hace.

## 9 · Problemas encontrados por el camino

1. **`month_summary` cogía la tarifa equivocada** (P0-3). Arreglado en 0057.
2. **Un `sr-only` dentro de una fila con scroll horizontal arrastraba la página
   entera** a 569 px de ancho en `/semanas`. La fila de chips es ahora
   `relative`, y el selector de mes ha salido de ella: no es un chip.
3. **Los chips ensanchaban las columnas del formulario de pago** (una celda de
   grid no encoge por debajo de su contenido salvo que se le diga). Resuelto con
   `min-w-0` en las columnas y en la fila de chips.
4. **`text-faint` no llegaba a 4,5:1** en ninguno de los dos temas. Ajustado y
   fijado con un test que lo calcula.
5. **`Cobrada` y `Pagada` eran la misma cosa con dos palabras.** Ahora es
   «Pagada» en todas partes.
6. **El detalle de pago repetía el total** (base = total sin extra) y enseñaba
   «Reembolsado 0 €». Las dos cosas se han ido.

## 10 · Lo que he decidido NO cambiar, y por qué

- **Las rutas `/semanas`.** Hay enlaces ya enviados por aviso y por push que
  apuntan ahí. El beneficio sería cero y el riesgo real.
- **Los nombres internos** (tablas, vistas, funciones, tipos, variables). Es el
  mismo argumento, multiplicado por todo el esquema; la palabra se traduce en el
  único punto por el que sale a pantalla.
- **La lógica de FIFO, el ledger, los extras, los reembolsos y las
  confirmaciones.** No se ha tocado ni una línea: la fase era de interfaz.
- **El panel de reasignación de un pago** no usa `InstallmentRow`. Cada fila de
  ahí es un campo de importe con una cifra que el componente común no muestra
  (lo que otros pagos ya pusieron en esa cuota); forzarlo habría empeorado las
  dos cosas.
- **`StatusBadge` sigue existiendo** junto a `InstallmentStateBadge`. El
  criterio es: estado de dinero sin eje temporal (un informe, un pago) usa
  `StatusBadge`; una cuota, que siempre está en el tiempo, usa el otro. Las
  palabras ya coinciden.
- **El `prefetch` por defecto de las filas se mantiene.** Ahora que cada ruta
  principal tiene su `loading.tsx`, prefetch trae el esqueleto y la navegación
  se siente instantánea. Las listas largas (pagos, cuotas) lo siguen teniendo
  desactivado.
- **Nada de la fase 2**: ni recibo compartible, ni aviso de vencimiento al
  CLIENTE, ni comparativas, ni buscador, ni gráficas nuevas.
