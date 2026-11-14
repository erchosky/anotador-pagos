# Anotador Pagos · v3

Hice este anotador para llevar las semanas de trabajo, los pagos del cliente y mis gastos sin acabar rebuscando entre mensajes y apuntes sueltos. Es una web privada con dos cuentas fijas: **OWNER** y **CLIENT**. La interfaz está en español y el código, en inglés.

Las cuentas se crean desde el servidor: aquí no hay registro ni invitaciones. El OWNER escribe y publica el informe semanal, apunta los pagos **cuando ya ha recibido el dinero** y ve qué semanas están cubiertas, pendientes o pagadas dos veces. También puede pedir al CLIENT que firme un pago registrado, cerrar el mes y llevar sus gastos. La firma deja constancia; no mueve dinero.

El CLIENT ve sus semanas, el calendario de cobertura, los pagos, justificantes y firmas, y firma cuando se lo piden. Los pagos anteriores a la primera semana se guardan con la precisión que se conoce: si solo sabemos el mes, se guarda el mes. Inventarse el día sería echarle imaginación de más, chacho.

Los otros ingresos del OWNER quedan fuera: no hay formulario de ingresos, Twitch, previsiones ni catálogo de fuentes en la interfaz (BUSINESS_RULES BR-80). Los pagos del CLIENT por PayPal se registran como cualquier otro pago.

## Dónde está el contexto

La v3 juntó dos bases de código anteriores: [cambios de la v3](docs/CHANGELOG_V3.md). El esquema está en `supabase/schema/`, dividido en 11 archivos por dominio ([guía del esquema](supabase/SCHEMA.md)). En `supabase/migrations/` están las migraciones que necesita una base existente para llegar a ese estado. Las 54 migraciones históricas de producción se conservan en la etiqueta de Git `legacy-sql-0001-0054`: [reorganización de SQL, apartado F](docs/SQL_REWORK_CHANGELOG.md).

La última revisión de seguridad está en [la auditoría del 15 de septiembre](docs/AUDIT_2026-09-15.md) y el cierre de la V1, en [el estado del proyecto](docs/PROJECT_STATUS.md).

**La especificación vive en [`docs/`](docs/)**. Para entender las reglas, empieza por [la especificación de producto](docs/PRODUCT_SPEC.md), [las reglas de negocio](docs/BUSINESS_RULES.md) y [el modelo de datos](docs/DATA_MODEL.md). Las decisiones de arquitectura están en [`docs/adr/`](docs/adr/).

## Cómo arrancarlo

```bash
pnpm install
cp .env.example .env.local          # rellena los valores o usa los proveedores de desarrollo
pnpm check:env                      # te dice qué falta antes de arrancar
pnpm db:bootstrap                   # aplica las migraciones a DATABASE_URL
pnpm account:create --role owner  --email tu@correo.com     --username chosky --password '…' --name 'Nombre'
pnpm account:create --role client --email cliente@correo.com --username cliente   --password '…' --name 'Cliente'
pnpm dev
```

Si faltan credenciales, la app abre `/configuracion` y te enseña cuáles faltan.

`pnpm db:seed` prepara datos realistas para desarrollo; no se usa en producción. Para arrancar sin credenciales de Supabase, pon `AUTH_PROVIDER=local` y `STORAGE_PROVIDER=filesystem` en `.env.local`: así funciona con un PostgreSQL local. Detalles en [ADR-014](docs/adr/014-direct-postgres-access.md).

## Publicarlo

[La guía de despliegue](docs/DEPLOYMENT.md) explica los pasos y cuáles siguen pendientes de credenciales. [La prueba rápida](docs/SMOKE_TEST.md) cubre los quince minutos de comprobaciones tras un despliegue nuevo. [La guía de recuperación](docs/RECOVERY.md) explica cómo recuperar los datos.

```bash
pnpm preflight                      # comprueba el despliegue contra los servicios reales
```

## Guardar una copia y recuperarla

```bash
pnpm backup ./copia-2026-09-06      # copia todas las filas y archivos, y verifica sus hashes
RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=… pnpm restore ./copia-2026-09-06
```

La restauración exige una base sin filas, vuelve a comprobar las reglas de los datos financieros antes de confirmar y deshace la operación, incluidos los archivos, si algo falla. La integración continua prueba el recorrido completo en cada subida para comprobar que la recuperación sigue funcionando.

## Meter los pagos antiguos

Los pagos anteriores a la primera semana se importan desde un JSON usando la misma función de base de datos que usa la app:

```bash
pnpm tsx scripts/import-history.ts ./imports/historial.json --dry-run
pnpm tsx scripts/import-history.ts ./imports/historial.json
```

El formato está en `scripts/history.example.json`. Cada pago lleva una `reference` estable, importe, método y una `date` o solo un `month`. Si únicamente se conoce el total mensual por método, usa `monthTotal: true`.

Antes de escribir, el script clasifica cada línea como `YA EXISTE`, `EXISTE PARCIAL`, `DISCREPANCIA` o `NO EXISTE`. Se para si encuentra discrepancias y repetirlo no duplica los pagos. Git ignora la carpeta `imports/`.

## Comprobar que todo cuadra

```bash
pnpm check                          # lint · tipos · pruebas unitarias y de DOM · compilación
pnpm test:integration && pnpm test:rls
pnpm test:e2e
```

Las pruebas de integración y RLS usan PostgreSQL 16 real (`TEST_DATABASE_URL`), reconstruido desde las migraciones. Las pruebas de principio a fin cargan datos de desarrollo y usan Chromium en escritorio y WebKit con un perfil de iPhone.

La integración incluye una recuperación con archivos reales: copia → borrado → restauración → comparación byte a byte (`tests/integration/recovery-drill.test.ts`). También prueba operaciones aleatorias de dinero y que el contrato entre RPC y TypeScript siga coincidiendo.

`pnpm package` genera `deliverables/anotador-pagos-v1-final.zip` y se niega a empaquetar si detecta un valor de `.env.local` dentro de los archivos que iba a incluir.

## El dinero se apunta cuando ya ha llegado

La app registra pagos que el OWNER ya ha recibido. PayPal, efectivo y transferencia son etiquetas: no hay pasarela, proceso de cobro ni manejo de tarjetas, y no debe añadirse ninguno.
