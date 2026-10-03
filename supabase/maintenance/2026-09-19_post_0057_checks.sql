-- ---------------------------------------------------------------------------
-- 2026-09-19 · Aplicar 0057 a producción y comprobarlo
--
-- 0057_month_rate_of_the_month cambia SOLO la búsqueda de `v_rate` dentro de
-- `month_summary` y sube `app.schema_version()` de v1.4-2026-09-18. No
-- contiene ni una sentencia DML: no toca una sola fila de datos.
--
-- Verificado en local el 2026-09-19 antes de existir este fichero: cuerpo
-- byte a byte idéntico a supabase/schema/09_read_models.sql; ensayo sobre una
-- copia pre-0057 donde lo único que se movió fue rate_minor (5000 -> 7500) en
-- julio, agosto y septiembre, con el md5 de las 27 tablas con importes
-- idéntico antes y después; `db:compare` contra una build `db:reset` sin
-- diferencias reales; y un ensayo dentro de una transacción con rollback que
-- demuestra que es transaccional y reversible.
--
-- Cada bloque de abajo se ejecuta por separado. A, C y D con el rol de
-- servicio (como llega por el MCP). B baja a `authenticated` él solo.
-- Todos son de lectura excepto el PASO 2.
-- ---------------------------------------------------------------------------


-- ===========================================================================
-- PASO 0 · Antes de nada: foto de los tres meses, para comparar después.
--          Ejecuta el BLOQUE B de abajo y guarda la salida.
-- ===========================================================================


-- ===========================================================================
-- PASO 1 · Ensayo en seco sobre producción: aplica y deshace en la misma
--          transacción. La migración vuelve en el texto del error, y no
--          queda nada escrito. (Receta de la consolidación 0056.)
-- ===========================================================================
-- do $dry$
-- declare v text;
-- begin
--   execute $m$ ...pegar aquí supabase/migrations/0057_month_rate_of_the_month.sql... $m$;
--   select app.schema_version() into v;
--   raise exception 'ENSAYO EN SECO :: version tras aplicar = %', v;
-- end $dry$;
-- Esperado: falla con «ENSAYO EN SECO :: version tras aplicar = v1.4-2026-09-18».


-- ===========================================================================
-- PASO 2 · Aplicar de verdad: apply_migration con el nombre
--          `0057_month_rate_of_the_month` y el contenido del fichero.
--          Es el único paso que escribe.
-- ===========================================================================


-- ===========================================================================
-- BLOQUE A · Catálogo: ledger, versión, huella y permisos.
--            Huella esperada: 91f2e5f0d2b0e7fbc4b4132f2982b2c7
--            (igual en la build canónica local y en el ensayo tras 0057;
--             la normalización quita los comentarios que el MCP recorta).
-- ===========================================================================
-- BLOQUE A · catálogo. Se ejecuta con el rol de servicio (como llega por el MCP).
select '1 ledger' as comprobacion,
       (select version from public.schema_migrations order by version desc limit 1) as valor,
       '0057_month_rate_of_the_month · el MCP lo guarda sin .sql, el bootstrap local con' as esperado
union all
select '2 version', app.schema_version(), 'v1.4-2026-09-18'
union all
select '3 huella month_summary',
       md5(regexp_replace(regexp_replace(pg_get_functiondef(p.oid), E'\n[ \t]*--[^\n]*', '', 'g'), E'\n[ \t]*\n', E'\n', 'g')),
       'igual que la build canónica local'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'month_summary'
union all
select '5 grants month_summary',
       (select coalesce(string_agg(r, ',' order by r), '(ninguno)')
          from unnest(array['anon','authenticated','service_role']) r
         where has_function_privilege(r, p.oid, 'execute')),
       'authenticated,service_role'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'month_summary';



-- ===========================================================================
-- BLOQUE B · Importes de julio, agosto y septiembre, y de qué acuerdo sale la
--            tarifa de cada mes. Comparar con la foto del PASO 0: TODO debe
--            coincidir salvo `tarifa`, que es justo lo que 0057 arregla.
-- ===========================================================================
-- BLOQUE B · importes por mes. Los ids se guardan en variables de sesión ANTES
-- de bajar a `authenticated`: después, RLS ya oculta `memberships`. Todo lectura.
-- Asume un único espacio de trabajo, que es el caso en producción.
begin;
select set_config('ap.ws', w.id::text, true),
       set_config('ap.uid', (select m.user_id::text from public.memberships m
                              where m.workspace_id = w.id and m.role = 'OWNER'
                                and m.status = 'ACTIVE' limit 1), true)
  from public.workspaces w limit 1;

select set_config('role', 'authenticated', true);
select set_config('request.jwt.claims',
       json_build_object('sub', current_setting('ap.uid'), 'role', 'authenticated')::text, true);

select to_char(g.m, 'YYYY-MM') as mes,
       (public.month_summary(current_setting('ap.ws')::uuid, g.m::date)->>'rate_minor')           as tarifa,
       (public.month_summary(current_setting('ap.ws')::uuid, g.m::date)->>'generated_minor')      as debido,
       (public.month_summary(current_setting('ap.ws')::uuid, g.m::date)->>'collected_minor')      as cubierto,
       (public.month_summary(current_setting('ap.ws')::uuid, g.m::date)->>'total_received_minor') as recibido,
       (select a.name from public.billing_periods bp
          join public.agreements a on a.id = bp.agreement_id
         where bp.workspace_id = current_setting('ap.ws')::uuid
           and bp.month_key = g.m::date and bp.voided_at is null
         order by bp.starts_on limit 1)                                                            as acuerdo_del_mes
  from generate_series(date '2026-07-01', date '2026-09-01', interval '1 month') g(m)
 order by 1;
rollback;



-- ===========================================================================
-- BLOQUE C · Invariantes financieros. Las diez deben dar 0 filas.
--            Generadas desde scripts/invariants.ts el 2026-09-19.
-- ===========================================================================
select 'cached period status equals the derived status' as invariante, count(*) as filas from (select bp.id from public.billing_periods bp
          where bp.status is distinct from
                app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)) x
union all
select 'no payment is allocated beyond its own amount (F-1)' as invariante, count(*) as filas from (select id from public.payments p where app.payment_allocated(p.id) > p.amount_minor) x
union all
select 'no payment is refunded beyond its own amount (F-2)' as invariante, count(*) as filas from (select id from public.payments p
          where p.kind = 'PAYMENT' and app.payment_refunded(p.id) > p.amount_minor) x
union all
select 'every account balance equals its remaining funding lots (F-9)' as invariante, count(*) as filas from (select a.id from public.accounts a
          join lateral (
            select coalesce(sum(e.amount_minor), 0) as balance
            from public.finance_entries e
            join public.finance_transactions t on t.id = e.transaction_id
            where e.account_id = a.id and t.status = 'ACTIVE'
          ) b on true
          join lateral (
            select coalesce(sum(fl.amount_minor - app.lot_consumed(fl.id)), 0) as lots
            from public.funding_lots fl
            where fl.account_id = a.id and fl.status = 'ACTIVE'
          ) l on true
          where b.balance <> l.lots) x
union all
select 'every outflow is fully funded (F-6)' as invariante, count(*) as filas from (select e.id from public.finance_entries e
          join public.finance_transactions t on t.id = e.transaction_id
          where e.amount_minor < 0 and t.status = 'ACTIVE'
            and app.entry_funded(e.id) <> -e.amount_minor) x
union all
select 'no funding lot is over-consumed (F-7)' as invariante, count(*) as filas from (select id from public.funding_lots l where app.lot_consumed(l.id) > l.amount_minor) x
union all
select 'every billing period belongs to exactly one month: the one it starts in (0053)' as invariante, count(*) as filas from (select id from public.billing_periods
          where month_key <> date_trunc('month', starts_on::timestamp)::date) x
union all
select 'at most one live publication per report (ADR-010)' as invariante, count(*) as filas from (select report_id from public.weekly_report_versions
          where status = 'PUBLISHED' group by report_id having count(*) > 1) x
union all
select 'every table has RLS enabled' as invariante, count(*) as filas from (select * from app.tables_without_rls()) x
union all
select 'every table has at least one policy' as invariante, count(*) as filas from (select * from app.tables_without_policies()) x
order by filas desc, invariante;
