# Auditoría de producto, UX y UI · Anotador Pagos · 2026-09-18

Solo análisis: no se ha tocado código. Recorrido completo de OWNER y CLIENT
en el navegador (login → panel → cuotas → registrar pago → detalle →
confirmación → finanzas → extras → informes → ajustes; y login → panel →
cuotas → pagos → detalle → confirmación con extra y firma → histórico) a
320, 390 y 1280 px, con los datos de la semilla de desarrollo, más la lectura
de todas las rutas de `src/app`, los componentes de `src/modules/*` y el kit
de `src/shared/ui`. Las cifras de rendimiento salen del `next build` y del
código, no de suposiciones.

---

## 1 · Estado actual

**Lo que ya está bien (y hay que conservar).**

- Un sistema de tokens serio: un solo acento, dos elevaciones, numerales
  tabulares para el dinero, tema claro/oscuro con `oklch`, `focus-visible`
  global, `prefers-reduced-motion`, safe areas para PWA. Fuente del sistema
  (sin webfont): carga instantánea.
- Un kit pequeño y coherente (`PageContainer`, `PageHeader`, `Section`,
  `Card`, `List`/`Row`, `Metric`, `StatusBadge` con icono + palabra,
  `ConfirmDialog` como hoja inferior en móvil, `MoneyInput` que entiende
  `75,5`).
- Navegación estable: barra inferior de 5 en móvil, sidebar en escritorio,
  misma jerarquía en ambos roles.
- El flujo **Registrar pago** ya explica el FIFO sin nombrarlo: «Este pago
  cubrirá · 15–21 sept 75 € · 22–30 sept 25 € · Saldo restante 0 €», y avisa
  de duplicados y sobrepagos con un diálogo que nombra importes.
- La **confirmación del CLIENT** ya tiene la forma pedida: pago recibido,
  presets `+5 / +10 / +20 / Otro importe / Sin extra`, tabla Pago/Extra/Total,
  firma en canvas, casilla con la frase exacta y botón «Firmar y confirmar
  150,00 €».
- Los diálogos peligrosos ya nombran el importe («Anular el pago de 85,00 €»)
  y explican consecuencias; no hay ningún «¿Estás seguro?».
- Los errores de SQL se traducen a frases en castellano (`shared/errors`);
  el `error.tsx` de cada grupo dice «Algo ha salido mal… nada se guarda a
  medias» con una referencia. No hay códigos técnicos en pantalla.
- Sin scroll horizontal a 320 px en ninguna pantalla probada; ningún elemento
  desborda.

**Lo que no está bien, en una frase cada cosa.**

1. La aplicación todavía **habla de semanas** en ~80 sitios de la interfaz
   (pestañas «Semanas», «Semanas vencidas sin cobrar», «La semana en curso»,
   «Próxima semana pendiente», «Última semana publicada», «11 / 13 semanas
   cobradas», «4 semanas» en el historial, avisos, PDF y XLSX) cuando el
   modelo es «cuotas de un acuerdo mensual».
2. El **panel del CLIENT contradice el modelo mensual**: arriba «Estás al día
   · Todo cubierto hasta el 14 de septiembre» y abajo «Este mes · Pendiente
   150,00 €». Para el CLIENT «al día» y «debo 150 €» no pueden ser ciertas a
   la vez sin explicación.
3. El **panel del OWNER responde a las nueve preguntas, pero en cuatro
   pantallas de scroll y con datos repetidos** (la cuota actual aparece en la
   tarjeta 1 y en Cobertura; las cifras del mes aparecen en Cobertura y en la
   tarjeta «Septiembre»).
4. **Bug latente**: «Acuerdo mensual: 90,00 €» junto a «Debido 300,00 €». La
   función `month_summary` toma la tarifa del primer acuerdo del espacio
   ordenado por `starts_on` (`order by a.starts_on limit 1`), no del acuerdo
   activo. En producción hay un solo acuerdo y no se ve; con dos (semilla:
   «Acuerdo B» pausado desde mayo) se ve.
5. El **calendario** dice «22 – 30 sept · Sin obligación todavía» para una
   cuota de un mes que, según el modelo, se debe entero desde el día 1.
6. La **cuota** se representa de cuatro maneras distintas (tarjeta del panel,
   filas de la lista, celdas del calendario, filas del panel del CLIENT) sin
   un componente común, y ninguna distingue «actual» ni «futura» con un icono
   (solo con tono).
7. Los **filtros tipo chip tienen tres estilos** (Pagos: relleno gris; CLIENT
   Pagos: borde; extra de la confirmación: borde + relleno acento) y el
   `<select>` nativo no tiene chevron (`appearance-none` sin icono): «Método:
   Efectivo» parece un texto, no un desplegable.
8. El **detalle de pago del OWNER** mezcla en la misma columna las cifras, el
   reparto, los comprobantes, «Reembolsar» y «Anular», y deja la confirmación
   del cliente y el historial al final del todo en móvil.
9. Los **estados de carga** son un solo esqueleto genérico para todo el grupo
   (`RouteLoading`: título + tarjeta + tres filas) que no se parece a ninguna
   página, y el cambio de pestaña no muestra nada mientras carga.
10. El **histórico por mes del CLIENT no es clicable** (filas `Row` sin
    `href`), y el OWNER no tiene una vista «Julio 2026» que reúna acuerdo,
    pagado, pendiente, extras, métodos, cuotas y pagos.

---

## 2 · Problemas encontrados

Clasificación: **P0** problema UX real · **P1** mejora importante ·
**P2** interesante · **P3** cosmética · **FEATURE** funcionalidad nueva.
Cada uno con problema, solución, impacto, complejidad, riesgo y pantallas.

### P0

**P0-1 · Vocabulario «semana» en un modelo de cuotas**
- Problema: 79 apariciones de «semana/semanas» en `src` fuera de rutas y
  tests; las más visibles: pestaña «Semanas» (OWNER y CLIENT), título
  «Semanas · Tu histórico de semanas», «Semanas vencidas sin cobrar»,
  «La semana en curso», «Próxima semana pendiente», «Última semana
  publicada», «Semanas cobradas 11 / 13», «4 semanas» en «Historial por mes»,
  «Semana pendiente de cobro» en avisos, «Semana 1 – 7 sept» en el resumen de
  un pago del CLIENT, cabeceras «Semana» en PDF y XLSX, «Vas a sobrepagar una
  semana», «No hay semanas pendientes». Las rutas `/semanas` y
  `/cliente/semanas` también.
- Solución: un glosario único (cuota, mes, acuerdo mensual, informe de la
  cuota) aplicado a UI, avisos, push, exports y textos de acciones; las rutas
  pueden quedarse (`/semanas`) o redirigirse a `/cuotas`.
- Impacto: alto, es lo primero que ve cualquiera de los dos. Complejidad:
  media (mucho texto, poco código). Riesgo: bajo; los tests E2E que buscan
  textos habrá que actualizarlos.
- Pantallas: todas las de OWNER y CLIENT, `notification-list`,
  `push/payload.ts`, `exports/pdf.tsx`, `exports/workbook.ts`,
  `exports/dossier-pdf.tsx`.

**P0-2 · El panel del CLIENT no explica el mes**
- Problema: la cabecera es «Estás al día / Todo cubierto hasta el 14 de
  septiembre / La semana en curso (15–21 sept, 75 €) se paga el martes 22» y
  la tarjeta «Este mes» (cuarta pantalla de scroll) dice «Semanas 4 · Pagado
  150 € · Pendiente 150 €». No aparece «acuerdo mensual 300 €», ni el estado
  de la cuota actual como tal, ni las cuatro cuotas.
- Solución: cabecera en este orden: `Acuerdo mensual 300 € · Pagado 150 € ·
  Pendiente 150 €` (barra de progreso), «Cuota actual · 15–21 septiembre ·
  75 € · PENDIENTE · se paga el 22», y debajo las cuatro cuotas del mes como
  timeline (P1-3). «Estás al día» pasa a ser una frase secundaria y solo
  cuando no hay ninguna cuota vencida.
- Impacto: alto. Complejidad: media (la vista `monthly_obligations` y
  `coverage_summary.current_month` ya dan los datos). Riesgo: bajo.
- Pantallas: `client-dashboard.tsx`, `/cliente`, `/vista-cliente`.

**P0-3 · «Acuerdo mensual: 90,00 €» con «Debido 300,00 €»**
- Problema: `month_summary` elige la tarifa con `order by a.starts_on limit 1`
  entre todos los acuerdos del espacio; con un acuerdo pausado más antiguo
  muestra la tarifa equivocada. Solo afecta al texto informativo del panel
  (`monthRateMinor`), no a ningún cálculo.
- Solución: tomar la tarifa del acuerdo activo con cuotas en ese mes (o
  exponer `rate_minor` por acuerdo). Es un cambio de una línea en una
  función SQL; entra en «bug real», no en rework. Se propone hacerlo en una
  migración forward mínima cuando se aborde el panel.
- Impacto: medio (dato incorrecto en pantalla). Complejidad: baja. Riesgo:
  bajo. Pantallas: `/panel`.

### P1

**P1-1 · Panel del OWNER: mismas cifras dos veces y cuatro pantallas de scroll**
- Problema: a 390 px el panel mide unas cuatro pantallas. La cuota actual
  aparece en la tarjeta «Cuota actual» y en «Cobertura»; el mes aparece en
  «Cobertura» («Septiembre: debido 300 · pagado 150 · pendiente 150») y en la
  tarjeta «Septiembre» (Debido/Cubierto/Pendiente + barra). La explicación
  «No es lo mismo que lo cubierto: un pago de hoy puede cubrir cuotas de
  otro mes» ocupa dos líneas en cada visita. «Último pago» no tiene un sitio
  propio: hay que leer la lista.
- Solución: tres bloques. (1) **Este mes**: acuerdo 300 €, pagado, pendiente,
  barra, y las cuatro cuotas como timeline con la actual marcada y la vencida
  en rojo; (2) **Ahora**: recibido este mes (con desglose por método en una
  línea), extras del mes, último pago (importe · fecha · método · «pedir
  confirmación» si procede), confirmaciones pendientes; (3) **Atención**
  (vencidas, sin asignar, informe sin publicar) solo cuando exista. «Tu
  dinero» y «Últimos movimientos» bajan a Finanzas (ya están allí).
- Impacto: alto. Complejidad: media. Riesgo: bajo (mismas consultas).
- Pantallas: `/panel`, `coverage-widget.tsx`.

**P1-2 · Calendario: «Sin obligación todavía» y dos representaciones de lo mismo**
- Problema: la cuota futura del mes en curso se pinta como «future» con el
  texto «Sin obligación todavía», contradiciendo «El mes debe su tarifa
  mensual, repartida en cuatro cuotas» que aparece tres tarjetas más abajo.
  En escritorio, la cuadrícula de días pinta cada día con el tono de su
  cuota y debajo repite las cuatro cuotas como filas: dos veces la misma
  información. Las leyendas ocupan tres líneas.
- Solución: la unidad es la cuota, no el día. Vista principal = timeline de
  cuatro cuotas del mes (P1-3) + resumen del mes + «pagado hasta»; la
  cuadrícula de días queda como vista secundaria opcional en escritorio (o se
  retira). Estados: pagada · parcial · vencida · actual · futura · de más,
  con icono y palabra. «Futura» se etiqueta «Aún no ha empezado · 75 €», no
  «sin obligación».
- Impacto: alto. Complejidad: media. Riesgo: bajo. Pantallas: `/calendario`,
  `/cliente/calendario`, `coverage-calendar.tsx`, `coverage.ts` (TONE_LABEL).

**P1-3 · Un solo componente «Cuota» (timeline)**
- Problema: la cuota se dibuja en cuatro sitios con markup distinto (panel,
  `week-list`, calendario, `client-dashboard`), y ninguno marca «actual» ni
  «futura» más que con tono.
- Solución: `InstallmentTimeline` (4 segmentos: rango, importe, estado con
  icono, «hoy» marcado) y `InstallmentRow`, usados por panel OWNER, panel
  CLIENT, calendario, lista de cuotas y detalle de pago («Aplicación»).
- Impacto: alto (consistencia). Complejidad: media. Riesgo: bajo.

**P1-4 · Detalle de pago del OWNER: jerarquía y acciones**
- Problema: seis métricas en rejilla, dos de ellas casi siempre «0,00 €»
  (Reembolsado, Disponible); «Reembolsar (85 € disponible)» y «Anular pago»
  conviven en una fila con el mismo peso que «Adjuntar»; en móvil la
  confirmación del cliente y el historial quedan al final; el diálogo de
  anular no dice qué cuotas dejarán de estar cubiertas.
- Solución: `TOTAL RECIBIDO 85 €` → `Base 75 € · Extra voluntario 10 €` →
  `Método · Fecha · Cuenta` → **Aplicación** (cuotas como timeline con lo
  aplicado) → **Confirmación** (estado, «pedir», «ver firma») →
  **Comprobantes** → **Historial** → al final, separada por una línea y con
  fondo neutro, **Zona de acciones**: reembolsar (secundario) y anular
  (enlace rojo) con una frase de consecuencias cada uno. El diálogo de anular
  añade «Dejarán de estar cubiertas: 15–21 ago (50 €), 22–31 ago (25 €)».
- Impacto: alto. Complejidad: media. Riesgo: bajo (solo presentación).
- Pantallas: `/pagos/[id]`, `payment-actions.tsx`.

**P1-5 · Registrar pago: velocidad y siguiente paso**
- Problema: el botón «Registrar pago» queda por debajo del pliegue a 390 px;
  el importe se teclea siempre (no hay «75 €», «pendiente del mes 150 €»);
  el texto dice «a qué semanas se aplica»; en el reparto manual los
  campos de importe miden 128 px; tras registrar se aterriza en el detalle
  sin que el siguiente paso («pedir confirmación») esté a la vista en móvil.
- Solución: presets de importe (cuota actual, pendiente del mes, último
  importe), barra inferior fija con «Registrar pago 100 €» que repite el
  total, preview «Se aplicará» como timeline reducida, y tras guardar un
  toast con acción «Pedir confirmación» además de la navegación al detalle.
- Impacto: alto (es el flujo más frecuente). Complejidad: baja-media.
  Riesgo: bajo. Pantallas: `/pagos/nuevo`, `payment-form.tsx`.

**P1-6 · Confirmación del CLIENT: pulido de lo que ya funciona**
- Problema: la ayuda del extra dice «Este importe se añadirá al pago actual.
  No cubre ninguna cuota» (lenguaje contable para el CLIENT); la casilla
  mide 16×16 (la etiqueta es clicable, pero el objetivo visual es pequeño);
  el botón y el total quedan fuera del pliegue mientras se firma; al firmar
  se vuelve al pago con un toast (no hay pantalla de «hecho»); a 320 px la
  fecha «18 de septiembre de 2026» parte en dos líneas y desalinea Método/Fecha.
- Solución: «Si quieres, añade un extra. Es opcional y es aparte del pago.»;
  casilla de 24 px con área de toque de 44 px; barra inferior fija con
  «Firmar y confirmar 160 €»; pantalla de éxito «Confirmado · 160 € ·
  firmado el 18 de septiembre» con «Ver el pago» y «Volver al inicio»;
  fecha en formato corto en la rejilla.
- Impacto: alto (es la pantalla que mejor tiene que sentirse). Complejidad:
  baja. Riesgo: bajo. Pantallas: `/cliente/pagos/[id]/confirmar`,
  `/cliente/confirmar/[token]`, `confirmation-form.tsx`.

**P1-7 · Select sin chevron y chips con tres estilos**
- Problema: `Select` tiene `appearance-none` y ningún icono: «Efectivo»
  parece texto. Chips de filtro con tres estilos distintos (Pagos OWNER,
  Pagos CLIENT, extra de la confirmación). `Badge` y `StatusBadge` mezclan
  «Publicada» (Badge positive) con «Cobrada» (StatusBadge) en la misma fila
  con formas iguales pero semántica distinta.
- Solución: `Select` con chevron; un solo `Chip` (`selected` / `count`); un
  criterio: `StatusBadge` para dinero, `Badge` sin icono para publicación y
  metadatos.
- Impacto: medio. Complejidad: baja. Riesgo: nulo. Pantallas: todas las
  listas y formularios.

**P1-8 · Esqueletos y transiciones**
- Problema: `loading.tsx` de cada grupo es un esqueleto único (título +
  tarjeta + tres filas) para 25 rutas; las páginas con `Suspense` usan
  `SkeletonList`; ninguna barra de pestañas indica que se está navegando
  (`useLinkStatus` no se usa; 3 `prefetch` explícitos).
- Solución: esqueletos por tipo de página (panel, lista, detalle, formulario)
  que repitan la forma real; indicador de pendiente en la pestaña activa;
  `prefetch` en las cinco pestañas y en las filas de las listas.
- Impacto: medio (sensación de velocidad). Complejidad: baja. Riesgo: nulo.

### P2

**P2-1 · Estados vacíos pobres** — «Todavía no hay pagos registrados.»
(panel CLIENT), «Sin eventos registrados.», «No hay cuotas en este mes.»,
«Ningún archivo todavía.», «No hay semanas con este filtro.». Solución:
frase + contexto + acción cuando la hay («Todavía no hay pagos en
septiembre. [Registrar primer pago]»; CLIENT: «Todavía no tienes pagos
registrados este mes. Cuando Nina anote uno lo verás aquí.»). Complejidad
baja, riesgo nulo.

**P2-2 · Extras** — filas que repiten «Extra 10,00 €» en título y subtítulo
y se truncan a 390 px («Efectivo · 1 –», «Total» cortado); falta «media por
extra». Solución: fila = importe del extra · fecha · método · «con el pago de
75 €», tabla de cuatro cifras (mes, año, total, media) y nº; sin gráfico
(dos extras no justifican uno). Complejidad baja.

**P2-3 · Avisos** — «Leído» como texto en cada fila, cinco avisos iguales
seguidos, sin agrupar por día. Solución: agrupar por día, quitar «Leído» (el
punto ya lo dice), fusionar avisos idénticos del mismo pago.

**P2-4 · Contraste de `text-faint`** — `oklch(64%)` sobre blanco para textos
de 12 px (fechas, pies): en torno a 4:1, por debajo de 4.5:1. Solución:
`faint` a 58–60 % o usar `muted` en texto de 12 px.

**P2-5 · Navegación** — «Cobertura» (calendario) solo en el sidebar del
OWNER; Informes solo bajo «Más» en móvil; CLIENT tiene «Semanas» y
«Calendario» como dos conceptos. Solución: renombrar «Semanas» → «Cuotas»;
para el CLIENT, «Cuotas» absorbe el calendario (P1-2); para el OWNER, «Más»
pasa a llamarse «Avisos» con acceso a Informes y Ajustes (ya lo hace).

**P2-6 · Lista de pagos del OWNER** — a 390 px cada fila mezcla hasta tres
badges («Reembolsado en parte», «Confirmado», «Sin asignar») y el importe
libre a la derecha. Solución: un badge principal por fila (estado de
confirmación) y el resto como texto en el subtítulo.

**P2-7 · Detalle de cuota (`/semanas/[id]`)** — «Publicación» con historial
de versiones y «Anular» al final compiten con «Registrar pago». Solución:
acción primaria según estado (pendiente → «Registrar pago»; cobrada sin
informe → «Escribir informe»), y «Anular cuota» en zona de acciones.

**P2-8 · Formularios** — inputs de fecha nativos (`type=date`) sin
indicación de «Hoy»; `Textarea` sin contador cuando hay `maxLength` de 500;
el formulario de gasto pide categoría con un select sin buscador (7
categorías: aceptable). Solución: botón «Hoy» junto a la fecha, contador
discreto solo a partir del 80 %.

### P3

**P3-1** · Tamaños de texto en píxeles sueltos (`text-[12.5px]`,
`text-[12px]`, `text-[13px]`, `text-[17px]`, `text-[19px]`, `text-[22px]`,
`text-[24px]`, `text-[26px]`, `text-[34px]`, `text-[40px]`): definir una
escala tipográfica de 7 pasos como tokens.
**P3-2** · Iconos de fila `[$]` iguales para pago, reembolso y movimiento:
diferenciar reembolso (flecha de vuelta) y extra (regalo).
**P3-3** · Título «Hola, Nina» sin fecha ni contexto: añadir «jueves, 18 de
septiembre».
**P3-4** · La pantalla de entrar no ofrece «mostrar contraseña».
**P3-5** · Firma: la línea base del canvas podría llevar una guía suave y la
tinta ser del color del texto en modo oscuro (hoy fondo blanco y tinta
negra fijos; correcto para la evidencia, frío en oscuro).

### Accesibilidad (auditoría transversal)

- Bien: `focus-visible` global, `aria-current` en pestañas, `role=grid` y
  `aria-label` por día en el calendario, `role=progressbar`, `role=radiogroup`
  en presets y tema, `aria-live` en la firma, `role=alert` en errores,
  estados nunca solo por color (icono + palabra en `StatusBadge`).
- Mejorar: casilla de 16 px en la confirmación (P1-6); `text-faint` (P2-4);
  las celdas del calendario de 48 px están bien, los chips de 34 px de alto
  se quedan cortos como objetivo táctil (44 px recomendados; P1-7); el canvas
  de firma no tiene alternativa por teclado (inherente; documentar que el
  CLIENT puede firmar con ratón o pedir el enlace en otro dispositivo); en
  modo oscuro el placeholder del canvas es `#9aa1ad` fijo sobre blanco,
  correcto.

### Rendimiento percibido (medido en código y en el `next build`)

- Todas las rutas son dinámicas (`ƒ`), como corresponde a datos por sesión.
- La sesión se lee una vez por petición (`getSession` con `cache()`), aunque
  layout y página la piden por separado.
- El panel del OWNER es dos sentencias SQL y una `Suspense`; el detalle de
  pago usa `Promise.all`; el panel del CLIENT es una consulta. No hay
  cascadas evidentes en servidor.
- Los gráficos son SVG en línea (`shared/ui/charts.tsx`), sin librería.
- Fuente del sistema, sin webfonts; imágenes de adjuntos por URL firmada con
  `<img>` sin `sizes` (miniaturas ya generadas por el servidor).
- Lo que sí se nota: sin `prefetch` en las pestañas, esqueleto genérico, y
  ningún estado «pendiente» al tocar una pestaña (P1-8). El resto de la
  velocidad percibida depende de la latencia servidor → Supabase, que ya se
  optimizó en la consolidación SQL.

---

## 3 · Rutas y componentes afectados (mapa)

| Pantalla | Ruta | Componentes | Hallazgos |
|---|---|---|---|
| Entrar | `/entrar` | `auth/login-form` | P3-4 |
| Panel OWNER | `/panel` | `panel/page.tsx`, `coverage-widget`, `quick-actions` | P0-1, P0-3, P1-1, P1-3, P1-8, P3-3 |
| Cuotas OWNER | `/semanas`, `/semanas/[id]` | `week-list`, `month-picker`, `publish-controls`, `void-week-button` | P0-1, P1-3, P2-7 |
| Calendario | `/calendario`, `/cliente/calendario` | `coverage-calendar`, `coverage.ts` | P1-2, P1-3 |
| Registrar pago | `/pagos/nuevo` | `payment-form` | P0-1, P1-5, P1-7 |
| Pagos OWNER | `/pagos` | `pagos/page.tsx` | P1-7, P2-6 |
| Detalle de pago | `/pagos/[id]` | `payment-actions`, `reallocate-panel`, `confirmation-block`, `attachment-panel` | P1-4, P1-7 |
| Finanzas | `/finanzas/*` | `finance/*` | P2-8 |
| Extras | `/finanzas/extras` | `extras/page.tsx` | P2-2 |
| Informes | `/informes`, `/informes/cierre` | `charts.tsx`, `closures/*` | P0-1 («Semanas cobradas») |
| Avisos | `/mas`, `/cliente/avisos` | `notification-list` | P0-1, P2-3 |
| Ajustes | `/ajustes/*` | — | correcto |
| Panel CLIENT | `/cliente`, `/vista-cliente` | `client-dashboard` | P0-1, P0-2, P1-3, P2-1 |
| Cuotas CLIENT | `/cliente/semanas`, `/cliente/semanas/[id]` | `client-week`, `block-renderer` | P0-1, P2-5 |
| Pagos CLIENT | `/cliente/pagos`, `/cliente/pagos/[id]` | `payment-list`, `payment-detail` | P0-1, P1-7 |
| Confirmación CLIENT | `/cliente/pagos/[id]/confirmar`, `/cliente/confirmar/[token]` | `confirmation-form`, `confirmation-summary`, `signature-pad` | P1-6 |
| Kit | `src/shared/ui/*` | `field` (Select), `status-badge`, `skeleton`, `route-error` | P1-7, P1-8, P3-1 |

Capturas tomadas durante la auditoría (no se guardan en el repositorio):
panel OWNER 390 px ×4, calendario 390 px ×2, registrar pago 390 px ×2, lista
de pagos, detalle de pago 390 px ×2, extras, informes ×2, cuotas, avisos,
finanzas, ajustes; panel CLIENT 390 px ×3 y 1280 px, pagos CLIENT,
confirmación 390 px ×3 y 320 px, panel CLIENT 320 px.

---

## 4 · Diez mejoras UX

1. Vocabulario de cuotas en toda la interfaz, avisos y exports (P0-1).
2. Panel del CLIENT en tres líneas: acuerdo mensual, pagado, pendiente; cuota
   actual con estado; cuatro cuotas visibles (P0-2).
3. Panel del OWNER en tres bloques, sin datos repetidos, con «último pago» y
   «pedir confirmación» a un toque (P1-1).
4. Timeline de cuotas como representación única de un mes (P1-2, P1-3).
5. Registrar pago: presets de importe, botón fijo con el total, siguiente
   paso tras guardar (P1-5).
6. Detalle de pago con jerarquía y zona de acciones al final (P1-4).
7. Confirmación del CLIENT: copy sin contabilidad, casilla grande, botón fijo,
   pantalla de éxito (P1-6).
8. Estados vacíos con contexto y acción (P2-1).
9. Avisos agrupados por día y sin repeticiones (P2-3).
10. Detalle de cuota con acción primaria según estado (P2-7).

## 5 · Diez mejoras UI

1. `Select` con chevron y un solo componente `Chip` (P1-7).
2. Un criterio para badges: `StatusBadge` para dinero, `Badge` para metadatos.
3. Escala tipográfica de 7 tokens en lugar de píxeles sueltos (P3-1).
4. `text-faint` con contraste ≥ 4.5:1 en texto de 12 px (P2-4).
5. Esqueletos por tipo de página y estado pendiente en la pestaña (P1-8).
6. Barra inferior fija de acción en formularios largos (registrar pago,
   confirmación, reembolso) sobre la barra de pestañas.
7. Objetivos táctiles de 44 px en chips, casillas y botones `sm` en móvil.
8. Iconografía diferenciada: pago, reembolso, extra, movimiento (P3-2).
9. Zona de acciones peligrosas con fondo neutro, separador y frase de
   consecuencias, siempre al final de la página.
10. Calendario: leyenda en una línea, cuota «actual» con marca de hoy,
    «futura» sin texto negativo.

## 6 · Diez funcionalidades (evaluadas por utilidad real para dos personas)

1. **Vista mensual expandible** (OWNER y CLIENT): «Julio 2026 · acuerdo
   300 € · pagado 300 € · pendiente 0 € · extras 10 € · PayPal 150 / Efectivo
   150 · 4 cuotas · 3 pagos», que se despliega en cuotas y pagos. Hoy el
   CLIENT tiene la lista pero no es clicable; el OWNER solo tiene el cierre.
2. **Último pago a un toque en el panel** con «pedir confirmación» /
   «ver firma» según estado.
3. **Aviso al CLIENT cuando vence una cuota sin pagar** (hoy solo lo recibe
   el OWNER: `PAYMENT_OVERDUE`). Amable, una vez por cuota, con el importe.
4. **Recibo del pago para el CLIENT** en una pantalla limpia (importe, base,
   extra, método, fecha, cuotas, firma) con «compartir» nativo del móvil; el
   «expediente» PDF existente es para el OWNER y es exhaustivo, no un recibo.
5. **Resumen anual** en Informes con rango «Este año» (ya existe el rango):
   acuerdo anual, pagado, extras del año, meses al día / con retraso.
6. **Pedir confirmación desde el toast de «Pago registrado»** y desde la fila
   del pago en la lista (acción rápida), sin entrar al detalle.
7. **Notas del pago visibles en la lista** (icono) y editables desde el
   detalle sin abrir «Añadir referencia o notas».
8. **Copiar importe / referencia** con un toque en el detalle (para pegar en
   PayPal o en un mensaje).
9. **Filtros rápidos por mes en Pagos** (chips de los últimos seis meses)
   además del filtro por estado; hoy el mes solo entra por URL.
10. **Comparativa mes actual vs anterior** en el panel del OWNER, en una
    línea («Septiembre: 150 € cobrados · agosto a estas alturas: 225 €»);
    sin gráfico.

## 7 · TOP 10 global (lo que transformaría la aplicación)

1. Vocabulario de cuotas en toda la app, avisos y exports (P0-1).
2. Panel del CLIENT reescrito alrededor del mes y de la cuota actual (P0-2).
3. Timeline de cuotas como componente único, usado en panel, calendario,
   lista de cuotas y aplicación de un pago (P1-2, P1-3).
4. Panel del OWNER en tres bloques sin duplicados, con último pago y
   confirmaciones pendientes (P1-1) y la tarifa correcta (P0-3).
5. Detalle de pago con jerarquía Total → Base/Extra → Aplicación →
   Confirmación → Historial → Zona de acciones (P1-4).
6. Registrar pago: presets, botón fijo con total, siguiente paso (P1-5).
7. Confirmación del CLIENT: copy humano, casilla grande, botón fijo, éxito
   (P1-6) + recibo compartible (F-4).
8. Vista mensual expandible para ambos roles (F-1).
9. Sistema visual unificado: Select, Chip, badges, tipografía, contraste,
   objetivos táctiles, zona de acciones (P1-7, P2-4, P3-1).
10. Sensación de velocidad: esqueletos por página, pestaña pendiente,
    prefetch, estados vacíos y avisos limpios (P1-8, P2-1, P2-3).

## 8 · Quick wins (un día o menos cada uno, sin tocar SQL)

- Glosario «cuota» en textos de UI (no en rutas) y en `notification-list`.
- `Select` con chevron; `Chip` único; casilla de 24 px en la confirmación.
- `text-faint` más oscuro.
- Barra inferior fija en registrar pago y en la confirmación.
- Estados vacíos con acción en panel CLIENT, extras, historial del pago.
- Avisos sin la palabra «Leído».
- Historial por mes del CLIENT clicable (a `/cliente/semanas?mes=`).
- Toast «Pago registrado» con acción «Pedir confirmación».
- `prefetch` en las pestañas y `useLinkStatus` en la barra.
- Quitar «Reembolsado 0,00 €» y «Disponible 0,00 €» del detalle cuando son cero.

## 9 · Cambios grandes (varios días, con diseño previo)

- Timeline de cuotas y su adopción en cinco pantallas.
- Panel del OWNER y panel del CLIENT rediseñados.
- Calendario reconstruido alrededor de la cuota (cuadrícula de días opcional).
- Vista mensual expandible (nueva consulta de lectura, sin migración: las
  vistas `monthly_obligations`, `payment_extras` y `month_summary` ya dan los
  datos).
- Recibo del pago para el CLIENT y pantalla de éxito tras firmar.
- Aviso al CLIENT por cuota vencida (requiere un tipo de aviso nuevo: es la
  única propuesta que tocaría SQL, y sería una migración forward mínima).

## 10 · Lo que NO merece la pena añadir

- **Buscador**: dos personas, unas decenas de pagos al año; los filtros por
  estado y mes bastan.
- **Centro de actividad nuevo**: `/actividad` ya existe y es el registro de
  auditoría; no hace falta otro.
- **Más gráficos**: los cuatro de Informes responden a preguntas concretas;
  un gráfico de extras con dos puntos no comunica nada.
- **PDF de confirmación aparte**: el expediente del pago ya incluye la firma
  y el texto; lo que falta es un recibo ligero (F-4), no otro PDF.
- **Comparación mensual como sección**: una línea en el panel (F-10) es
  suficiente; una pantalla sería ruido.
- **Recordatorios configurables** (horas, frecuencias): un solo aviso por
  cuota vencida al CLIENT (F-3) y nada más.
- **Onboarding, tour, ayudas contextuales**: los dos usuarios ya conocen la
  aplicación; el copy claro sustituye al tour.
- **Modo compacto / densidad**: no hay tablas grandes que lo justifiquen.
- **Animaciones**: solo transiciones de 150 ms en botones y hojas; nada
  decorativo.

## 11 · Experiencia OWNER ideal

Entra y, sin scroll, ve **Septiembre**: «Acuerdo 300 € · Pagado 150 € ·
Pendiente 150 €» con la barra; debajo, las cuatro cuotas en una línea con la
actual (15–21) marcada «hoy» y en estado pendiente, y las dos anteriores
cobradas. A la derecha (o debajo en móvil), **Ahora**: «Recibido este mes
520 € · Efectivo 450 · PayPal 70», «Extras 20 €», «Último pago: 85 € el 18
de septiembre, efectivo, confirmado». Si hay algo que hacer, un bloque
**Atención** con una fila por asunto («1 pago con 25 € sin asignar»,
«2 confirmaciones sin respuesta»). El botón «Registrar» abre la hoja de tres
opciones; «Registrar pago» ofrece «75 € (cuota actual)» y «150 € (pendiente
del mes)» como atajos, muestra «Se aplicará: 15–21 sept 75 €, 22–30 sept
25 €, crédito 0 €», y el botón fijo dice «Registrar pago 100 €». Al guardar:
«Pago registrado · Pedir confirmación». El detalle abre con «TOTAL RECIBIDO
85 € · Base 75 € · Extra 10 €», la aplicación como timeline, la confirmación
con «Firmada por Álex el 18 de septiembre · Ver», los comprobantes, el
historial, y al final una zona gris con «Reembolsar» y «Anular pago», cada
uno con su frase de consecuencia. Informes conserva sus cuatro preguntas;
«Meses» permite entrar en julio, agosto, septiembre y ver acuerdo, pagado,
pendiente, extras, métodos, cuotas y pagos en una tarjeta plegable. Nada
dice «semana».

## 12 · Experiencia CLIENT ideal

Entra y lee, en el orden en que se pregunta las cosas: «**Septiembre** ·
Acuerdo mensual 300 € · Pagado 150 € · Pendiente 150 €», la barra, y debajo
«**Cuota actual** · 15 – 21 de septiembre · 75 € · **Pendiente** · se paga el
martes 22». Debajo, las cuatro cuotas en una línea: 1–7 ✓, 8–14 ✓, 15–21
(hoy) pendiente, 22–30 aún no ha empezado. Si tiene algo que firmar, una
tarjeta destacada «Tienes un pago por confirmar · 150 € · Confirmar» encima
de todo. Después, «Última cuota publicada · Ver el trabajo» y los últimos
pagos. Al confirmar: «Pago recibido 150 €», método y fecha, «Aplicado a:
1–7 ago 50 € · 8–14 ago 75 € · 15–21 ago 25 €», «¿Quieres añadir un extra?
+5 · +10 · +20 · Otro · Sin extra», «Extra 10 € · Total 160 €», la firma, la
frase que firma en letra normal, y un botón fijo «Firmar y confirmar 160 €».
Al terminar: «Confirmado · 160 € · 18 de septiembre», con «Ver el recibo» y
«Compartir». En «Meses» puede abrir julio o agosto y ver en dos líneas lo
que pagó, cuándo, con qué y qué cuotas cubrió. Nunca ve «FIFO», «asignado»,
«ledger», «saldo a favor sin asignar» ni «semana».

---

*Siguiente paso, cuando lo revisemos juntos: elegir el orden del TOP 10 y
empezar por los quick wins de §8, que no tocan ni SQL ni el modelo
financiero.*
