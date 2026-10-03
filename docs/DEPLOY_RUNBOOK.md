# Deploy runbook — the instance that exists

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


Todo lo de abajo está ejecutado y comprobado salvo la última sección, que dice
exactamente qué no lo está.

## Supabase — hecho

| | |
|---|---|
| Project | `fzijqtlsgtraeloinwzq` (eu-central-1, PostgreSQL 17.6) |
| API URL | `https://fzijqtlsgtraeloinwzq.supabase.co` |
| Publishable key | `sb_publishable_9s8Up_V8Ost_KI2zw-x7tg_xOw07E8b` |
| Migrations applied | all 31, in order |
| Verified against local | 40 tables · 18 views · 54 `app` functions · 49 policies · **0 tables without RLS** — identical counts |
| `anon` may execute | **0** of this application's 46 functions (see 0031) |

The service role key is in Project Settings → API. It is a secret, it belongs in
Vercel's environment and in `.env.local`, and it must never reach the browser.

## 1 · Las dos cuentas de acceso — hechas

Ambas existen en Authentication → Users, confirmadas:

| Persona | Usuario | Correo | Papel |
|---|---|---|---|
| Chosky | `chosky` | `chosky@gmail.com` | OWNER · ACTIVE |
| Nina | `nina` | `nina@gmail.com` | CLIENT · ACTIVE |

Se entra con el **usuario**, no con el correo. El correo identifica la cuenta en
Supabase Auth y no sale nunca del servidor: `/entrar` pide usuario y
contraseña, resuelve el correo con el service role y llama a Auth con él. Cada
persona cambia su usuario y su contraseña desde su perfil (Ajustes → Seguridad
para el OWNER, Perfil para el CLIENT).

`setup_workspace` creó el espacio, el catálogo (7 categorías de gasto, 4 fuentes
de ingreso, 4 métodos de pago) y el acuerdo: 75,00 € semanales, Europe/Madrid,
desde el lunes **2026-09-14**. Se niega a repetirse: levanta `already_bootstrapped`
en cuanto hay un OWNER activo.

Las contraseñas las puso una persona en el panel de Supabase. Yo no introduzco
credenciales en ningún formulario, ni siquiera con permiso explícito.

### Las cuentas de dinero — hechas

`Efectivo` (CASH) y `PayPal` (PAYPAL), ambas activas. Desde 0030 el método de
pago decide la cuenta de destino, así que un cobro en efectivo necesita una
cuenta de efectivo donde caer; sin ellas `record_payment` levanta
`method_account_mismatch`. Tres de los cuatro métodos tienen `account_type`; el
cuarto es el genérico, que deliberadamente no lo tiene.

## 2 · Storage — hecho

`attachments` y `thumbnails`, ambos **privados**, 10 MB por archivo y MIME
restringido. La aplicación firma cada URL que entrega; un bucket público haría
inútil la firma.

## 3 · Auth — pendiente, de una persona

Authentication → Providers → Email: **desactivar los registros**. No hay alta
pública en esta aplicación y las dos cuentas ya existen.

También conviene activar *Leaked password protection* (Auth → Policies): el
advisor de Supabase la marca desactivada y es un interruptor.

## 4 · Vercel — hecho

**Qué cuenta.** Este Mac tenía dos sesiones del CLI a la vez. La primera
respondía `erchoskyraw-6527`, cuyo ámbito es el equipo `testing-nina` — esa es
la cuenta de la pareja, y ya contiene `anotadorpagoslimpio` y
`anotadordefinitivo` de versiones anteriores. La cuenta de Nina es
`ninainstagramdon-9378`, personal Hobby y sin equipo, que es justamente por lo
que `list_teams` del conector devolvía una lista vacía: no era un fallo del
conector, era la respuesta correcta.

`vercel logout` retiró la primera sesión y descubrió la segunda. Antes de
desplegar desde esta máquina:

```bash
vercel whoami        # tiene que decir ninainstagramdon-9378
```

Proyecto: `anotador-pagos-v3`, en `https://anotador-pagos-v3.vercel.app`.
El `orgId` de `.vercel/project.json` empieza por `team_`; no es el equipo de la
pareja, es el identificador interno del ámbito personal — `vercel project ls` lo
resuelve a `ninainstagramdon-9378`.

```bash
vercel link --yes --project anotador-pagos-v3
vercel --prod --yes
```

El entorno, en **Production** y **Preview**:

```
NEXT_PUBLIC_SUPABASE_URL=https://fzijqtlsgtraeloinwzq.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_…      # publicable, va al navegador
SUPABASE_SERVICE_ROLE_KEY=…                         # secreta, Settings → API
DATABASE_URL=…                                      # Settings → Database → session pooler
CRON_SECRET=…                                       # openssl rand -hex 32 — puesto en Production el 2026-09-12
DATABASE_POOL_MAX=2                                 # recomendado en serverless; el valor por defecto es 4
```

`AUTH_PROVIDER` y `STORAGE_PROVIDER` se quedan sin definir: seleccionan los
sustitutos de desarrollo, y el esquema de entorno los rechaza en producción de
todas formas.

`vercel.json` declara la limpieza diaria de Storage; se autentica con
`CRON_SECRET`, así que sin esa variable la ruta rechaza cada llamada.

## 4b · `DATABASE_URL`, que es donde se atascó

El primer intento de entrar fallaba con «Email o contraseña incorrectos» sin que
la contraseña llegara a comprobarse nunca. La causa real:

```
password authentication failed for user "postgres"
```

`signInAction` llama a `checkRateLimit` **antes** que a Supabase, y el limitador
escribe en PostgreSQL. Con la cadena mal, revienta ahí y el `catch` genérico lo
disfraza de credenciales incorrectas. Se diagnostica sin adivinar: si
`rate_limit_counters` sigue vacía después de un intento, la base no se alcanzó y
la contraseña ni se miró.

El mensaje nombra al usuario `postgres` a secas: eso es la cadena **directa**.
No sirve, por dos motivos — `db.<ref>.supabase.co` no tiene registro A, así que
desde Vercel es inalcanzable, y el pooler exige el usuario cualificado con el
ref del proyecto.

Lo correcto es el **session pooler**, puerto 5432, en Settings → Database →
Connect:

```
postgresql://postgres.fzijqtlsgtraeloinwzq:LA-CONTRASEÑA@aws-N-eu-central-1.pooler.supabase.com:5432/postgres
```

El `aws-N` lo da el panel; hay tanto `aws-0` como `aws-1` en eu-central-1 y no
son intercambiables.

Session (5432) funciona y es lo que hay puesto. Desde la auditoría del
2026-09-12 la aplicación no ejecuta nada fuera de la transacción (el
`reset role` posterior al commit era redundante: `set_config(…, true)` es local a
la transacción), así que el **transaction pooler (6543)** también sirve y es el
más adecuado para serverless: cada función devuelve la conexión al pooler al
terminar la transacción en vez de retenerla mientras vive la instancia. Con el
plan gratuito (15 conexiones de backend), en modo session bastan cuatro
instancias concurrentes con `DATABASE_POOL_MAX=4` para agotarlas; en modo
transaction no. Cambiar el puerto a 6543 y poner `DATABASE_POOL_MAX=2` es un
cambio de dos variables, sin tocar código.

Si la contraseña lleva `@`, `#`, `/` o `:`, hay que codificarla en porcentaje o
parte la URL.

## 4c · Dar de alta un CLIENT

**Invitaciones: OUT OF V1 / dormant (2026-09-16).** La instalación tiene
exactamente dos cuentas fijas, OWNER y CLIENT, y las dos se crean desde el
servidor con `pnpm account:create` (§4b). No hay ruta `/invitacion/[token]`
(devuelve 404), `Ajustes → Personas` solo lista las dos cuentas, y ninguna
pantalla llama a `create_invitation` ni a `redeem_invitation`. Las tablas y
funciones siguen en el esquema como legado inactivo; el texto que había aquí
sobre invitar por enlace ya no describe el producto.

## 5 · Los trabajos programados — verificados

`pg_cron` está instalado y los cuatro trabajos activos:

| Trabajo | Cuándo |
|---|---|
| `create_income_expectations` | `10 0 * * *` |
| `run_notification_jobs` | `0 7 * * *` |
| `ensure_billing_periods` | `5 23 * * 0` |
| `purge_notifications` | `30 3 * * 0` |

Corren como el propietario de la tabla, así que el `revoke … from authenticated`
de 0031 no les afecta.

## 6 · Por qué no hay semanas todavía

`billing_periods` está a cero, y es lo correcto: el acuerdo empieza el lunes
**14/09** y `ensure_billing_periods` no genera nunca más allá de la semana en
curso (BR-35). La primera semana aparecerá sola el lunes, o antes si el OWNER
entra al panel, que la llama.

Si se prefiere que la primera semana sea la actual, es una línea — pero es una
decisión de dinero, no de código, porque crea una deuda de 75,00 €:

```sql
update public.agreements set starts_on = date_trunc('week', current_date)::date;
select public.ensure_billing_periods(id) from public.workspaces;
```

## 7 · El estado de la seguridad, leído del advisor

- `anon` puede ejecutar **0** de las 46 funciones (migración 0031).
- Las 40 funciones de `public` que `authenticated` sí puede llamar son el
  diseño: toda la lógica de negocio son RPC `SECURITY DEFINER` que llaman a
  `app.require_owner` por dentro. El advisor las marca porque no puede saber
  eso. `setup_workspace` dejó de estar entre ellas (0033).
- Las funciones internas de `app.*` (`add_entry`, `create_lot`, `log_audit`,
  `claim_idempotency`…) no las puede ejecutar nadie salvo `service_role` y los
  RPC que las envuelven (0033). Antes, `anon` y `authenticated` podían.
- Las 12 vistas `client_*` son `SECURITY DEFINER` a propósito: filtran por el
  usuario en su propio `WHERE` para que el CLIENT lea una proyección sin tener
  permiso sobre las tablas. Comprobado en vivo: como CLIENT se ven sus pagos y
  sus semanas, y **cero** filas de `finance_transactions`.
- `idempotency_keys` y `rate_limit_counters` tienen una política explícita que
  niega todo a `authenticated` (0033). Solo las escriben las funciones
  definidoras.
- `btree_gist`, `citext` y `unaccent` viven en `public`. Moverlas rompería
  migraciones ya aplicadas y el aviso es informativo.

## Lo que sigue sin verificarse

- Una subida real de archivo y su URL firmada, extremo a extremo.
- Una sesión de navegador contra la URL desplegada. Requiere escribir una
  contraseña, y eso lo hace una persona.
- ~~`CRON_SECRET` sin poner~~ — puesto el 2026-09-12 y comprobado: la ruta
  devuelve `401` sin él y `{"due":0,"removed":0,"failed":0}` con él.

## 8 · 2026-09-13 · migraciones 0035–0042 y el histórico de la CLIENT

Aplicadas en orden con el MCP de Supabase (`apply_migration`), leyendo el
advisor después de cada una; la base de producción llevaba 34 y queda en
**42**. Ninguna destruye nada: columnas con valor por defecto, funciones
reemplazadas, vistas recreadas, un índice parcial nuevo.

| Migración | Qué cambia en producción |
|---|---|
| `0035_financial_integrity` | `payment_allocations.refund_id`, `payments.historical`, `payment_balances` con reembolsos, `assert_month_open`, `record_refund`/`void_payment`/`reallocate_payment` nuevos, `month_summary` por zona horaria, `close_month` solo meses pasados, `month_close_checklist` |
| `0036_client_isolation_and_billing` | índice parcial `billing_periods_live_unique`, `ensure_billing_periods` salta pausas, tarifa acotada, `invitations.agreement_id`, vistas `client_*` filtradas por acuerdo, `withdraw_publication` devuelve los archivos a privado, deep links por rol |
| `0037_attachments_and_notes` | `weekly_reports.owner_notes`, `link_attachment` / `set_attachment_shared` / `unlink_attachment`, vista `client_payment_attachments` |
| `0038_debt_per_period_and_reallocation_confirmations` | pendiente por semana, `overpaid_minor`, reasignación revoca solicitudes pendientes, reglas de ingreso externo inactivas, `create_income_expectations` devuelve 0 |
| `0039_public_cannot_call_rpcs` | revoca el `EXECUTE` implícito de PUBLIC en las 55 funciones de `public`: el advisor pasa de 9 funciones ejecutables por `anon` a **0** |
| `0040_covered_is_capped_per_week` | `collected_minor` = Σ min(asignado, debido); `monthly_series` gana `overpaid_minor` |
| `0041_historical_date_precision` | `payments.date_precision` y `month_total`; `import_historical_payment` de 9 argumentos; `set_historical_payment_precision`; vistas `client_payments` y `client_payment_history` con las dos columnas |
| `0042_private_receipts_stay_private` | `readable_attachments` exigía `SHARED` solo en la rama de publicaciones por un paréntesis que faltaba; ahora en las dos |

**Histórico de la CLIENT.** Importado el 2026-09-13 como el OWNER, a través
de `import_historical_payment` (misma función que usa el importador), seis
pagos con referencia estable `HIST-2026-07-PAYPAL`, `HIST-2026-07-CASH`,
`HIST-2026-08-PAYPAL-75`, `HIST-2026-08-CASH-75`, `HIST-2026-08-CASH-100`,
`HIST-2026-08-PAYPAL-50`. Al aplicar 0041 se completó su metadato con
`set_historical_payment_precision` tras reconciliar referencia, importe,
método, cuenta y mes: los dos de julio son **totales del mes** por método
(`month_total = true`), los cuatro de agosto son pagos individuales con
**precisión de mes**; ninguno lleva día. Seis eventos `payment.imported` y
seis `payment.precision_set` en `audit_events`. Comprobado con
`month_summary`: julio 300,00 € (PayPal 150 · Efectivo 150), agosto 300,00 €
(PayPal 125 · Efectivo 175); saldos PayPal 275,00 € y Efectivo 325,00 €; cero
asignaciones, cero crédito, cero avisos a la CLIENT. Una segunda ejecución
con la misma referencia devolvió la misma fila y no creó ninguna.

**Advisor después de 0042:** `anon` ejecuta 0 de 55 funciones; quedan las 13
vistas `client_*` `SECURITY DEFINER` (a propósito, §7), las tres extensiones
en `public` y el aviso de contraseñas filtradas (ajuste de Auth, no de código).

## 9 · 2026-09-13 · `0043_qa_closure` (auditoría de aceptación)

Aplicada con el MCP. Tres cosas: (a) revoca el `EXECUTE` implícito de PUBLIC
y `anon` en las funciones de `app` creadas desde 0033 (`can_read_agreement`,
`period_visible_to_client`, `payment_available`, `month_label`,
`confirmation_matches_allocations`, `historical_description`) y fija el
privilegio por defecto del esquema; (b) trigger `payments_no_refund_of_month_total`:
un total histórico del mes no se reembolsa por ninguna vía; (c)
`set_historical_payment_precision` rechaza `MONTH → DAY` y `total → pago`.
La revocación sobre la propia función del trigger se ejecutó a mano justo
después (`revoke all on function app.refuse_refund_of_month_total() from
public, anon, authenticated`), porque el privilegio por defecto no la alcanzó;
el archivo de la migración la incluye. Comprobado después: **0** funciones de
`public` o `app` ejecutables por `anon`/PUBLIC, **0** `SECURITY DEFINER` sin
`search_path`, 47 filas en el ledger (43 migraciones, 0030 en cinco piezas).
Las seis filas del histórico siguen intactas: 2 totales de julio, 4 pagos de
agosto, todas `MONTH`, todas `RECORDED`.

## 9 · 2026-09-14 · primer día de uso real

Tres cosas que salieron al usarla y lo que se hizo con cada una.

**La app no cargaba / tardaba.** Dos causas. (1) Vercel servía el código de
hace un día contra una base ya migrada hasta 0043: `vercel --prod` con el
código actual. Regla: base y código van a la par; cada vez que se aplica una
migración se despliega. (2) Las funciones corrían en `iad1` (Washington) con
la base en `eu-central-1`: cada consulta cruzaba el Atlántico (~90 ms × 7–15
consultas por página). `vercel.json` fija `"regions": ["fra1"]`. Además, al
caducar el token de acceso (una hora) el refresco intentaba escribir cookies
desde un Server Component → 500 en `/entrar`; el `proxy` refresca la sesión
en cada petición y escribe las cookies en la respuesta (commit `323cc22`).

**El acuerdo empezó el 1 de julio, no el 14 de septiembre.** Corregido en la
base (`agreements.starts_on`, `agreement_rates.effective_from`, auditado como
`agreement.start_corrected`, actor SYSTEM). `ensure_billing_periods` generó
las 11 semanas del 6/07 al 14/09. El dinero histórico (600 €) se aplicó a las
8 semanas hasta el 30/08 con `settle_history` (0044, auditado
`history.settled`, idempotente): pagado hasta el 30 de agosto; 31 ago–6 sep y
7–13 sep vencidas (150 €); 14–20 sep en curso, se paga el lunes 21 (0044:
una semana se debe cuando termina). Desde 0047 la CLIENT ve las semanas
empezadas aunque no tengan informe publicado: ve los 150 € que debe.

**Pago propuesto (0045–0046) — OUT OF V1 / dormant desde 2026-09-16.** El
flujo por defecto es el contrario: Chosky ve llegar el dinero, lo registra
(pago y libro al instante) y, si quiere, pide después a Nina que lo confirme
con su firma; la firma es evidencia y no mueve dinero. Las tablas y funciones
de propuestas siguen en el esquema sin superficie activa; no se crea ningún
dato financiero nuevo a través de ellas.

Migraciones aplicadas hoy con el MCP, en orden: `0044`, `0045`, `0046`,
`0047`. Advisor tras 0047: `anon` ejecuta 0 de las funciones de `public`.

**2026-09-16 — cierre V1.** Aplicadas con el MCP, en orden y cada una con
`{"success":true}`: `0048_upload_tickets_and_link_sharing`,
`0049_web_push_subscriptions`, `0050_v1_lockdown_and_locks`. El ledger
`supabase_migrations.schema_migrations` tiene 54 filas (50 migraciones
lógicas; `0030` en cinco piezas). Comprobado después: 0 tablas sin RLS o sin
política, 0 funciones ejecutables por `anon`/PUBLIC, 0 `SECURITY DEFINER`
sin `search_path`, buckets `attachments` y `thumbnails` privados, cuatro
trabajos de pg_cron activos, modo `NORMAL`. Con las claims de la OWNER y de
la CLIENT, las ocho funciones y las tres tablas durmientes responden
`permission denied`. Prueba de humo de la opción B ejecutada en producción
dentro de una transacción con `ROLLBACK` (registrar → solicitar → firmar):
el estado financiero antes y después de la firma es idéntico, solo aparecen
la confirmación, su línea de auditoría y el aviso; la OWNER no puede firmar
(`not_your_confirmation`), `anon` no puede leer el enlace, firmar dos veces
falla (`already_confirmed`). Nada quedó escrito.
