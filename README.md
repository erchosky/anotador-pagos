# Anotador Pagos · v3

**Semanas trabajadas, cobros y gastos en un sitio, con todo listo para revisar y firmar.**

![Inicio con lo que necesita atención, el mes y los últimos pagos](docs/capturas/panel.webp)

| Estado | Dónde funciona | Hecho con |
| --- | --- | --- |
| 👌🏼 Hecho y funcionando | Navegador, móvil y escritorio, instalable como app | Next.js, TypeScript, PostgreSQL y Supabase |

Este proyecto está pensado para llevar las cuentas de los trabajos, los pagos y los gastos sin acabar con un montón de notas desperdigadas. Puedes registrar las semanas trabajadas, cuánto se ha pagado y preparar informes para tenerlo todo a mano.

Hay una parte para el propietario y otra para el cliente, que puede consultar los registros y firmar cuando corresponda. La firma deja constancia del registro; la app no mueve dinero ni hace transferencias.

Registro de semanas de trabajo, pagos recibidos y gastos, con dos cuentas de aplicación: propietario y cliente.

El propietario prepara informes y registra los pagos; el cliente consulta el seguimiento y firma cuando se solicita. La firma deja constancia de un registro y no realiza una transferencia de dinero.

[Así se ve](#así-se-ve) · [Por dónde empezaría](#por-dónde-empezaría) · [Cómo arrancarlo](#cómo-arrancarlo) · [Dónde está el contexto](#dónde-está-el-contexto) · [Publicarlo](#publicarlo) · [Guardar una copia y recuperarla](#guardar-una-copia-y-recuperarla) · [Meter los pagos antiguos](#meter-los-pagos-antiguos) · [Comprobar que todo cuadra](#comprobar-que-todo-cuadra)

## Así se ve

**Cuotas**

![Cuotas por mes con su estado de cobro](docs/capturas/semanas.webp)

**Calendario**

![Calendario con los días pagados y vencidos](docs/capturas/calendario.webp)

**Finanzas**

![Saldo en cuentas y movimientos](docs/capturas/finanzas.webp)

**Informes**

![Comparativa de lo generado y lo cobrado](docs/capturas/informes.webp)

**Lo que ve el cliente**

![Vista del cliente con sus cuotas pendientes](docs/capturas/vista-cliente.webp)

**En el móvil**

<img src="docs/capturas/movil.webp" alt="Inicio en un móvil" width="300">

*Capturas en local con personas y movimientos inventados.*

## Por dónde empezaría

Yo lo probaría con una semana inventada. Primero apunto las horas y un gasto, después marco un cobro que ya ha llegado y al final abro la cuenta del cliente para revisar cómo se ve ese mismo registro. Así se entiende por qué horas, pagos y firmas tienen su propio sitio.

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

## Dónde está el contexto

La v3 juntó dos bases de código anteriores: [cambios de la v3](docs/CHANGELOG_V3.md). El esquema está en `supabase/schema/`, dividido en 11 archivos por dominio ([guía del esquema](supabase/SCHEMA.md)). En `supabase/migrations/` están las migraciones que necesita una base existente para llegar a ese estado. Las 54 migraciones históricas de producción se conservan en la etiqueta de Git `legacy-sql-0001-0054`: [reorganización de SQL, apartado F](docs/SQL_REWORK_CHANGELOG.md).

El modelo de seguridad está en [docs/SECURITY.md](docs/SECURITY.md).

**La especificación vive en [`docs/`](docs/)**. Para entender las reglas, empieza por [la especificación de producto](docs/PRODUCT_SPEC.md), [las reglas de negocio](docs/BUSINESS_RULES.md) y [el modelo de datos](docs/DATA_MODEL.md). Las decisiones de arquitectura están en [`docs/adr/`](docs/adr/).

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
