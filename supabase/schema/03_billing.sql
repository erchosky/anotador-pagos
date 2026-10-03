-- 03_billing
-- Billing: the agreement, its versioned monthly rate, pauses, the payment
-- methods and the installments (`billing_periods`). The agreement owes an
-- amount per calendar month, split into four installments (days 1–7, 8–14,
-- 15–21, 22–end) that always add up to the rate; a month is owed as soon as
-- it starts. Status is derived from allocations by triggers defined with the
-- payments (05_payments). Days the OWNER decides not to charge are a ticket
-- the CLIENT signs (`day_cancellations`, 0059); a signed one lowers the
-- installments it names.

set check_function_bodies = off;

create function app.billing_status(p_due bigint, p_allocated bigint, p_voided_at timestamp with time zone) returns billing_period_status
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_voided_at is not null then 'VOID'
    -- Nothing owed and nothing received: every day of it was cancelled (0059).
    when p_due <= 0 and p_allocated <= 0 then 'CANCELLED'
    when p_allocated <= 0 then 'PENDING'
    when p_allocated < p_due then 'PARTIAL'
    when p_allocated = p_due then 'PAID'
    else 'OVERPAID'
  end::public.billing_period_status;
$$;

-- The monthly grid: pure functions that say which installment a day belongs
-- to and how much it owes; a row trigger keeps every period on the grid and
-- another keeps `month_key` equal to the month the installment starts in.

create function app.installment_index(p_date date) returns integer
    language sql immutable
    set search_path to ''
    as $$
  select least(((extract(day from p_date)::integer - 1) / 7) + 1, 4);
$$;

create function app.installment_bounds(p_month date, p_index integer) returns table(starts_on date, ends_on date)
    language sql immutable
    set search_path to ''
    as $$
  select (date_trunc('month', p_month::timestamp)::date + (p_index - 1) * 7),
         case when p_index < 4
              then date_trunc('month', p_month::timestamp)::date + (p_index - 1) * 7 + 6
              else (date_trunc('month', p_month::timestamp) + interval '1 month' - interval '1 day')::date
         end
  where p_index between 1 and 4;
$$;

create function app.installment_of(p_date date) returns table(month_key date, installment_index integer, starts_on date, ends_on date)
    language sql immutable
    set search_path to ''
    as $$
  select date_trunc('month', p_date::timestamp)::date, app.installment_index(p_date), b.starts_on, b.ends_on
  from app.installment_bounds(p_date, app.installment_index(p_date)) b;
$$;

create function app.installment_amount(p_monthly_minor bigint, p_index integer) returns bigint
    language sql immutable
    set search_path to ''
    as $$
  select (p_monthly_minor / 4) + case when p_index <= (p_monthly_minor % 4) then 1 else 0 end;
$$;

create function app.month_installments(p_month date, p_monthly_minor bigint) returns table(installment_index integer, starts_on date, ends_on date, amount_minor bigint)
    language sql immutable
    set search_path to ''
    as $$
  select k, b.starts_on, b.ends_on, app.installment_amount(p_monthly_minor, k)
  from generate_series(1, 4) k
  cross join lateral app.installment_bounds(p_month, k) b;
$$;

create function app.guard_period_on_grid() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_bounds record;
begin
  if new.voided_at is not null then
    return new;
  end if;
  select * into v_bounds from app.installment_of(new.starts_on);
  if v_bounds.starts_on is distinct from new.starts_on or v_bounds.ends_on is distinct from new.ends_on then
    raise exception 'period_off_grid|La cuota %–% no coincide con ninguna cuota del mes (1–7, 8–14, 15–21, 22–fin de mes).', new.starts_on, new.ends_on
      using errcode = 'AP003';
  end if;
  return new;
end;
$$;

create function app.set_period_month_key() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  new.month_key := date_trunc('month', new.starts_on::timestamp)::date;
  return new;
end;
$$;



create function app.can_read_agreement(p_agreement uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.agreements a
    where a.id = p_agreement
      and app.is_member(a.workspace_id)
      and (app.is_owner(a.workspace_id) or a.client_user_id = auth.uid())
  );
$$;



create function app.default_account_type_for(p_code text) returns account_type
    language sql immutable
    set search_path to ''
    as $$
  select case p_code
    when 'PAYPAL' then 'PAYPAL'::public.account_type
    when 'CASH' then 'CASH'::public.account_type
    when 'BANK_TRANSFER' then 'BANK'::public.account_type
    else null
  end;
$$;



create function app.method_fits_account(p_method uuid, p_account uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select coalesce(
    (
      select pm.account_type is null
             or a.type = pm.account_type
        from public.payment_methods pm, public.accounts a
       where pm.id = p_method and a.id = p_account
    ),
    true
  );
$$;



create function app.period_visible_to_client(p_period uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.billing_periods bp
    join public.workspaces w on w.id = bp.workspace_id
    left join public.weekly_reports wr on wr.billing_period_id = bp.id
    where bp.id = p_period
      and bp.voided_at is null
      and (bp.month_key <= date_trunc('month', (now() at time zone w.timezone)::date::timestamp)::date
           or wr.published_version_id is not null
           or app.period_allocated(bp.id) <> 0)
  );
$$;

create table public.agreement_rates (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    amount_minor public.money_minor not null,
    currency public.currency_code default 'EUR' not null,
    effective_from date not null,
    effective_until date,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    constraint agreement_rates_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint agreement_rates_range check (((effective_until is null) or (effective_from < effective_until)))
);

comment on table public.agreement_rates is 'The monthly amount of the agreement, versioned: each row is in force from `effective_from` (a first of month) until `effective_until` (0054).';

create function app.rate_on(p_agreement uuid, p_date date) returns agreement_rates
    language sql stable security definer
    set search_path to ''
    as $$
  select r.*
  from public.agreement_rates r
  where r.agreement_id = p_agreement
    and r.effective_from <= p_date
    and (r.effective_until is null or p_date < r.effective_until)
  limit 1;
$$;



create function app.set_payment_method_account_type() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if new.account_type is null then
    new.account_type := app.default_account_type_for(new.code);
  end if;
  return new;
end;
$$;



create function app.week_is_paused(p_agreement uuid, p_starts_on date, p_ends_on date) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1 from public.agreement_pauses p
    where p.agreement_id = p_agreement
      and p.starts_on <= p_ends_on
      and p_starts_on <= p.ends_on
  );
$$;



create function public.ensure_billing_periods(p_workspace uuid default NULL::uuid, p_today date default NULL::date) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid := coalesce(p_workspace, app.current_workspace());
  v_today date;
  v_agreement record;
  v_rate public.agreement_rates;
  v_month date;
  v_last_month date;
  v_inst record;
  v_created integer := 0;
begin
  if v_workspace is null then
    return 0;
  end if;

  -- Callers are either the OWNER or the scheduler (which runs as the table owner).
  if auth.uid() is not null then
    perform app.require_owner(v_workspace);
  end if;

  select coalesce(p_today, (now() at time zone w.timezone)::date)
    into v_today
  from public.workspaces w where w.id = v_workspace;

  -- `status` is authoritative: a PAUSED agreement owes nothing (BR-15, BR-21).
  for v_agreement in
    select * from public.agreements
    where workspace_id = v_workspace and status = 'ACTIVE'
  loop
    -- A month is owed as soon as it starts, so all four of its installments
    -- exist from its first day (the debt is monthly, the split is for paying).
    -- Months that have not started are a formula, not rows (BR-35).
    v_month := date_trunc('month', v_agreement.starts_on::timestamp)::date;
    v_last_month := date_trunc('month', least(coalesce(v_agreement.ends_on, v_today), v_today)::timestamp)::date;

    while v_month <= v_last_month loop
      for v_inst in
        select b.starts_on, b.ends_on
        from generate_series(1, 4) k
        cross join lateral app.installment_bounds(v_month, k) b
        order by b.starts_on
      loop
        -- Only installments inside the agreement are billable: one that starts
        -- before the agreement, overruns its end or overlaps a pause is skipped.
        -- An installment that exists at all, voided included, is never created
        -- again: a void is the OWNER's decision and must stick (0059).
        if v_inst.starts_on >= v_agreement.starts_on
           and (v_agreement.ends_on is null or v_inst.ends_on <= v_agreement.ends_on)
           and not app.week_is_paused(v_agreement.id, v_inst.starts_on, v_inst.ends_on)
           and not exists (
             select 1 from public.billing_periods bp
             where bp.agreement_id = v_agreement.id and bp.starts_on = v_inst.starts_on
           )
        then
          -- The rate of the month is the one in force on its first day.
          v_rate := app.rate_on(v_agreement.id, v_month);

          if v_rate.id is not null then
            insert into public.billing_periods (
              workspace_id, agreement_id, starts_on, ends_on,
              amount_due_minor, currency, rate_id, created_by
            )
            values (
              v_workspace, v_agreement.id, v_inst.starts_on, v_inst.ends_on,
              app.installment_amount(v_rate.amount_minor, app.installment_index(v_inst.starts_on)), v_rate.currency, v_rate.id, auth.uid()
            );
            v_created := v_created + 1;
          end if;
        end if;
      end loop;

      v_month := (v_month + interval '1 month')::date;
    end loop;
  end loop;

  if v_created > 0 then
    perform app.log_audit(
      v_workspace, 'period.generated', 'billing_period', null,
      format('%s cuotas generadas', v_created),
      jsonb_build_object('count', v_created),
      case when auth.uid() is null then 'SYSTEM' else 'USER' end::public.actor_type
    );
  end if;

  return v_created;
end;
$$;



create function public.pause_agreement(p_agreement uuid, p_starts_on date, p_ends_on date, p_reason text default NULL::text) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_id uuid;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);

  if p_starts_on is null or p_ends_on is null or p_starts_on > p_ends_on then
    raise exception 'invalid_range|La pausa debe empezar antes de terminar.' using errcode = 'AP003';
  end if;
  if exists (
    select 1 from public.agreement_pauses p
    where p.agreement_id = p_agreement
      and daterange(p.starts_on, p.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')
  ) then
    raise exception 'pause_overlaps|Ya hay una pausa en esas fechas.' using errcode = 'AP004';
  end if;

  insert into public.agreement_pauses (workspace_id, agreement_id, starts_on, ends_on, reason, created_by)
  values (v_workspace, p_agreement, p_starts_on, p_ends_on, p_reason, auth.uid())
  returning id into v_id;

  perform app.log_audit(
    v_workspace, 'agreement.paused', 'agreement', p_agreement,
    format('Pausa del %s al %s', to_char(p_starts_on, 'DD/MM/YYYY'), to_char(p_ends_on, 'DD/MM/YYYY')),
    jsonb_build_object('starts_on', p_starts_on, 'ends_on', p_ends_on, 'reason', p_reason)
  );

  return v_id;
end;
$$;



create function public.resume_agreement(p_pause uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_pause public.agreement_pauses;
begin
  select * into v_pause from public.agreement_pauses where id = p_pause;
  if v_pause.id is null then
    raise exception 'pause_not_found|No hemos encontrado la pausa.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_pause.workspace_id);

  delete from public.agreement_pauses where id = p_pause;

  perform app.log_audit(
    v_pause.workspace_id, 'agreement.resumed', 'agreement', v_pause.agreement_id,
    'Pausa eliminada',
    jsonb_build_object('starts_on', v_pause.starts_on, 'ends_on', v_pause.ends_on)
  );
end;
$$;



create function public.set_agreement_rate(p_agreement uuid, p_amount_minor bigint, p_effective_from date, p_today date default NULL::date) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
  v_current public.agreement_rates;
  v_next_start date;
  v_new uuid;
  v_today date;
  v_repriced integer;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount|El importe debe ser mayor que cero.' using errcode = 'AP003';
  end if;

  if p_effective_from < (select a.starts_on from public.agreements a where a.id = p_agreement) then
    raise exception 'rate_conflict|La tarifa no puede empezar antes que el acuerdo.' using errcode = 'AP004';
  end if;

  -- A monthly rate starts with a month (0054), and only a month that has not
  -- begun: nothing that is running or past is ever re-priced.
  if extract(day from p_effective_from) <> 1 then
    raise exception 'rate_not_on_month|La tarifa tiene que empezar el día 1 de un mes.' using errcode = 'AP003';
  end if;
  -- `p_today` exists for tests that simulate a date, like ensure_billing_periods.
  select coalesce(p_today, (now() at time zone w.timezone)::date) into v_today
  from public.agreements a join public.workspaces w on w.id = a.workspace_id where a.id = p_agreement;
  if p_effective_from <= v_today then
    raise exception 'rate_retroactive|La tarifa solo puede cambiar desde un mes que aún no ha empezado.' using errcode = 'AP004';
  end if;

  v_current := app.rate_on(p_agreement, p_effective_from);

  if v_current.id is not null then
    if v_current.effective_from >= p_effective_from then
      raise exception 'rate_conflict|Ya existe una tarifa desde esa fecha.' using errcode = 'AP004';
    end if;
    update public.agreement_rates
    set effective_until = p_effective_from
    where id = v_current.id;
  end if;

  -- A rate already scheduled after this date bounds the new one.
  select min(r.effective_from) into v_next_start
  from public.agreement_rates r
  where r.agreement_id = p_agreement and r.effective_from > p_effective_from;

  insert into public.agreement_rates (
    workspace_id, agreement_id, amount_minor, effective_from, effective_until, created_by
  )
  values (v_workspace, p_agreement, p_amount_minor, p_effective_from, v_next_start, auth.uid())
  returning id into v_new;

  -- An installment materialised ahead of time in a month not started, holding
  -- no money, takes the new split; anything with an allocation keeps its own.
  update public.billing_periods bp
     set amount_due_minor = app.installment_amount(p_amount_minor, app.installment_index(bp.starts_on)), rate_id = v_new
   where bp.agreement_id = p_agreement
     and bp.voided_at is null
     and bp.month_key >= p_effective_from
     and (v_next_start is null or bp.month_key < v_next_start)
     and bp.month_key > v_today
     and not exists (select 1 from public.payment_allocations pa where pa.billing_period_id = bp.id);
  get diagnostics v_repriced = row_count;

  perform app.log_audit(
    v_workspace, 'rate.changed', 'agreement', p_agreement,
    -- Spanish whatever the server's lc_time (production runs en_US).
    format('Nueva tarifa mensual desde %s', app.month_label(p_effective_from)),
    jsonb_build_object('amount_minor', p_amount_minor, 'effective_from', p_effective_from,
                       'effective_until', v_next_start, 'previous_amount_minor', v_current.amount_minor,
                       'repriced_periods', v_repriced)
  );

  return v_new;
end;
$$;



create function public.void_billing_period(p_period uuid, p_reason text default NULL::text) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_period public.billing_periods;
  v_allocated bigint;
begin
  select * into v_period from public.billing_periods where id = p_period for update;
  if v_period.id is null then
    raise exception 'period_not_found|No hemos encontrado la cuota.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_period.workspace_id);

  v_allocated := app.period_allocated(p_period);
  if v_allocated <> 0 then
    raise exception 'period_has_payments|Esta cuota tiene pagos asignados. Reasígnalos antes de anularla.'
      using errcode = 'AP004';
  end if;

  update public.billing_periods
  set status = 'VOID', voided_at = now(), void_reason = p_reason, voided_by = auth.uid()
  where id = p_period;

  perform app.log_audit(
    v_period.workspace_id, 'period.voided', 'billing_period', p_period,
    format('Cuota %s – %s anulada', to_char(v_period.starts_on, 'DD/MM'), to_char(v_period.ends_on, 'DD/MM')),
    jsonb_build_object('reason', p_reason)
  );
end;
$$;

create table public.agreement_pauses (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    starts_on date not null,
    ends_on date not null,
    reason text,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    constraint agreement_pauses_range check ((starts_on <= ends_on)),
    constraint agreement_pauses_reason_check check (((reason is null) or (length(reason) <= 280)))
);

create table public.agreements (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    client_user_id uuid,
    name text not null,
    status public.agreement_status default 'DRAFT'::public.agreement_status not null,
    starts_on date not null,
    ends_on date,
    currency public.currency_code default 'EUR' not null,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    ended_at timestamp with time zone,
    end_reason text,
    constraint agreements_end_reason_check check (((end_reason is null) or (length(end_reason) <= 500))),
    constraint agreements_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 120))),
    constraint agreements_range check (((ends_on is null) or (starts_on <= ends_on)))
);

create table public.billing_periods (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    starts_on date not null,
    ends_on date not null,
    month_key date not null,
    amount_due_minor public.money_minor not null,
    currency public.currency_code default 'EUR' not null,
    rate_id uuid,
    status public.billing_period_status default 'PENDING'::public.billing_period_status not null,
    voided_at timestamp with time zone,
    void_reason text,
    voided_by uuid,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    cancelled_minor bigint default 0 not null,
    constraint billing_periods_amount_due_minor_check check (((amount_due_minor)::bigint >= 0)),
    constraint billing_periods_cancelled_minor_check check ((cancelled_minor >= 0)),
    constraint billing_periods_range check ((starts_on <= ends_on)),
    constraint billing_periods_void_consistency check (((status = 'VOID'::public.billing_period_status) = (voided_at is not null))),
    constraint billing_periods_void_reason_length check (((void_reason is null) or (length(void_reason) <= 500)))
);

comment on table public.billing_periods is 'One monthly installment: days 1–7, 8–14, 15–21 or 22–end of the month. The month owes its rate; the four rows split it (0054).';

comment on column public.billing_periods.cancelled_minor is 'What signed day cancellations took off this installment (0059); amount_due_minor + cancelled_minor is what it owed before.';

create table public.payment_methods (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    code text not null,
    name text not null,
    active boolean default true not null,
    sort_order smallint default 0 not null,
    archived_at timestamp with time zone,
    created_at timestamp with time zone default now() not null,
    account_type public.account_type,
    constraint payment_methods_code_check check ((code ~ '^[A-Z_]{2,32}$'::text)),
    constraint payment_methods_name_check check (((length(btrim(name)) >= 1) and (length(btrim(name)) <= 60)))
);

alter table only public.agreement_pauses
    add constraint agreement_pauses_no_overlap exclude using gist (agreement_id with =, daterange(starts_on, ends_on, '[]'::text) with &&);

alter table only public.agreement_pauses
    add constraint agreement_pauses_pkey primary key (id);

alter table only public.agreement_rates
    add constraint agreement_rates_no_overlap exclude using gist (agreement_id with =, daterange(effective_from, effective_until, '[)'::text) with &&);

alter table only public.agreement_rates
    add constraint agreement_rates_pkey primary key (id);

alter table only public.agreements
    add constraint agreements_pkey primary key (id);

alter table only public.billing_periods
    add constraint billing_periods_pkey primary key (id);

alter table only public.payment_methods
    add constraint payment_methods_pkey primary key (id);

alter table only public.payment_methods
    add constraint payment_methods_unique_code unique (workspace_id, code);

create index agreement_pauses_lookup on public.agreement_pauses using btree (agreement_id, starts_on);

create index agreement_rates_lookup on public.agreement_rates using btree (agreement_id, effective_from desc);

create index agreements_workspace on public.agreements using btree (workspace_id, status);

create unique index billing_periods_live_unique on public.billing_periods using btree (agreement_id, starts_on, ends_on) where (voided_at is null);

create index billing_periods_month on public.billing_periods using btree (workspace_id, month_key);

create index billing_periods_open on public.billing_periods using btree (workspace_id, status) where ((voided_at is null) and (status <> 'PAID'::public.billing_period_status));

create index billing_periods_timeline on public.billing_periods using btree (agreement_id, starts_on desc);

create index billing_periods_voided_by_fk on public.billing_periods using btree (voided_by);

create index agreement_rates_created_by_fk on public.agreement_rates using btree (created_by);

create index agreement_rates_workspace_id_fk on public.agreement_rates using btree (workspace_id);

create index agreement_pauses_created_by_fk on public.agreement_pauses using btree (created_by);

create index agreement_pauses_workspace_id_fk on public.agreement_pauses using btree (workspace_id);

create index agreements_client_user_id_fk on public.agreements using btree (client_user_id);

create index billing_periods_created_by_fk on public.billing_periods using btree (created_by);

create index billing_periods_rate_id_fk on public.billing_periods using btree (rate_id);

create trigger agreement_pauses_operational_mode before insert or delete or update on public.agreement_pauses for each statement execute function app.guard_operational_mode();

create trigger agreement_rates_operational_mode before insert or delete or update on public.agreement_rates for each statement execute function app.guard_operational_mode();

create trigger agreements_operational_mode before insert or delete or update on public.agreements for each statement execute function app.guard_operational_mode();

create trigger agreements_touch before update on public.agreements for each row execute function app.touch_updated_at();

create trigger billing_periods_month_key before insert or update of starts_on on public.billing_periods for each row execute function app.set_period_month_key();

create trigger billing_periods_on_grid before insert or update of starts_on, ends_on, agreement_id on public.billing_periods for each row execute function app.guard_period_on_grid();

create trigger billing_periods_operational_mode before insert or delete or update on public.billing_periods for each statement execute function app.guard_operational_mode();

create trigger billing_periods_touch before update on public.billing_periods for each row execute function app.touch_updated_at();

create trigger payment_methods_account_type before insert on public.payment_methods for each row execute function app.set_payment_method_account_type();

create trigger payment_methods_operational_mode before insert or delete or update on public.payment_methods for each statement execute function app.guard_operational_mode();

alter table only public.agreement_pauses
    add constraint agreement_pauses_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict;

alter table only public.agreement_pauses
    add constraint agreement_pauses_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.agreement_pauses
    add constraint agreement_pauses_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.agreement_rates
    add constraint agreement_rates_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict;

alter table only public.agreement_rates
    add constraint agreement_rates_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.agreement_rates
    add constraint agreement_rates_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.agreements
    add constraint agreements_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict;

alter table only public.agreements
    add constraint agreements_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.billing_periods
    add constraint billing_periods_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict;

alter table only public.billing_periods
    add constraint billing_periods_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.billing_periods
    add constraint billing_periods_rate_id_fkey foreign key (rate_id) references public.agreement_rates(id) on delete restrict;

alter table only public.billing_periods
    add constraint billing_periods_voided_by_fkey foreign key (voided_by) references public.profiles(id) on delete restrict;

alter table only public.billing_periods
    add constraint billing_periods_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.payment_methods
    add constraint payment_methods_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;


-- Days not charged (0059): a ticket the OWNER writes and the CLIENT signs.
-- Nothing changes until the signature; then each installment named lowers
-- `amount_due_minor` and records it in `cancelled_minor`, and money it held
-- beyond its new amount moves to the oldest installment still owing.

create table public.day_cancellations (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    agreement_id uuid not null,
    client_user_id uuid not null,
    starts_on date not null,
    ends_on date not null,
    amount_minor public.money_minor not null,
    reason text not null,
    statement_text text not null,
    expires_at timestamp with time zone not null,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    client_viewed_at timestamp with time zone,
    withdrawn_at timestamp with time zone,
    withdrawn_by uuid,
    withdraw_reason text,
    confirmed_at timestamp with time zone,
    signature_storage_path text,
    signature_mime_type text,
    signature_size_bytes bigint,
    signature_sha256 bytea,
    annulled_at timestamp with time zone,
    annulled_by uuid,
    annul_reason text,
    constraint day_cancellations_pkey primary key (id),
    constraint day_cancellations_range check ((starts_on <= ends_on)),
    constraint day_cancellations_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint day_cancellations_reason_check check (((length(btrim(reason)) >= 1) and (length(reason) <= 280))),
    constraint day_cancellations_withdraw_reason_check check (((withdraw_reason is null) or (length(withdraw_reason) <= 500))),
    constraint day_cancellations_annul_reason_check check (((annul_reason is null) or ((length(btrim(annul_reason)) >= 1) and (length(annul_reason) <= 500)))),
    constraint day_cancellations_withdrawn_consistency check (((withdrawn_at is null) = (withdrawn_by is null))),
    constraint day_cancellations_signature_consistency check ((((confirmed_at is null) = (signature_storage_path is null)) and ((confirmed_at is null) = (signature_mime_type is null)) and ((confirmed_at is null) = (signature_size_bytes is null)))),
    constraint day_cancellations_signature_size_check check (((signature_size_bytes is null) or (signature_size_bytes > 0))),
    constraint day_cancellations_annul_consistency check ((((annulled_at is null) = (annulled_by is null)) and ((annulled_at is null) = (annul_reason is null)))),
    constraint day_cancellations_annul_needs_signature check (((annulled_at is null) or (confirmed_at is not null))),
    constraint day_cancellations_withdrawn_or_signed check ((not ((withdrawn_at is not null) and (confirmed_at is not null)))),
    constraint day_cancellations_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict,
    constraint day_cancellations_agreement_id_fkey foreign key (agreement_id) references public.agreements(id) on delete restrict,
    constraint day_cancellations_client_user_id_fkey foreign key (client_user_id) references public.profiles(id) on delete restrict,
    constraint day_cancellations_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict,
    constraint day_cancellations_withdrawn_by_fkey foreign key (withdrawn_by) references public.profiles(id) on delete restrict,
    constraint day_cancellations_annulled_by_fkey foreign key (annulled_by) references public.profiles(id) on delete restrict
);

comment on table public.day_cancellations is 'Days the OWNER decided not to charge (0059). A ticket the CLIENT signs; only a signed one lowers the installments it names.';

create index day_cancellations_agreement on public.day_cancellations using btree (agreement_id, starts_on);
create index day_cancellations_client on public.day_cancellations using btree (client_user_id, created_at desc);
create index day_cancellations_workspace_id_fk on public.day_cancellations using btree (workspace_id);
create index day_cancellations_created_by_fk on public.day_cancellations using btree (created_by);
create index day_cancellations_withdrawn_by_fk on public.day_cancellations using btree (withdrawn_by);
create index day_cancellations_annulled_by_fk on public.day_cancellations using btree (annulled_by);

create table public.day_cancellation_lines (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    cancellation_id uuid not null,
    billing_period_id uuid not null,
    days_from date not null,
    days_to date not null,
    period_amount_due_minor public.money_minor not null,
    amount_minor public.money_minor not null,
    "position" integer not null,
    constraint day_cancellation_lines_pkey primary key (id),
    constraint day_cancellation_lines_unique unique (cancellation_id, billing_period_id),
    constraint day_cancellation_lines_range check ((days_from <= days_to)),
    constraint day_cancellation_lines_amount_minor_check check (((amount_minor)::bigint > 0)),
    constraint day_cancellation_lines_position_check check (("position" >= 0)),
    constraint day_cancellation_lines_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict,
    constraint day_cancellation_lines_cancellation_id_fkey foreign key (cancellation_id) references public.day_cancellations(id) on delete restrict,
    constraint day_cancellation_lines_billing_period_id_fkey foreign key (billing_period_id) references public.billing_periods(id) on delete restrict
);

create index day_cancellation_lines_period on public.day_cancellation_lines using btree (billing_period_id);
create index day_cancellation_lines_workspace_id_fk on public.day_cancellation_lines using btree (workspace_id);

create function app.guard_day_cancellation() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'cancellation_immutable|Un ticket de días cancelados no se borra.' using errcode = 'AP007';
  end if;

  -- What the CLIENT is asked to sign never changes once asked.
  if new.workspace_id is distinct from old.workspace_id
     or new.agreement_id is distinct from old.agreement_id
     or new.client_user_id is distinct from old.client_user_id
     or new.starts_on is distinct from old.starts_on
     or new.ends_on is distinct from old.ends_on
     or new.amount_minor is distinct from old.amount_minor
     or new.reason is distinct from old.reason
     or new.statement_text is distinct from old.statement_text
     or new.expires_at is distinct from old.expires_at
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
  then
    raise exception 'cancellation_immutable|Los datos de un ticket de días cancelados no se pueden cambiar. Retíralo y crea otro.'
      using errcode = 'AP007';
  end if;

  -- Each outcome is written once: withdrawn, signed, annulled.
  if (old.withdrawn_at is not null and (new.withdrawn_at, new.withdrawn_by, new.withdraw_reason) is distinct from (old.withdrawn_at, old.withdrawn_by, old.withdraw_reason))
     or (old.confirmed_at is not null and (new.confirmed_at, new.signature_storage_path, new.signature_mime_type, new.signature_size_bytes, new.signature_sha256)
                                          is distinct from (old.confirmed_at, old.signature_storage_path, old.signature_mime_type, old.signature_size_bytes, old.signature_sha256))
     or (old.annulled_at is not null and (new.annulled_at, new.annulled_by, new.annul_reason) is distinct from (old.annulled_at, old.annulled_by, old.annul_reason))
  then
    raise exception 'cancellation_immutable|Un ticket de días cancelados no se reescribe.' using errcode = 'AP007';
  end if;

  return new;
end;
$$;


create function app.guard_day_cancellation_lines() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  raise exception 'cancellation_immutable|Las cuotas de un ticket de días cancelados no se pueden cambiar.' using errcode = 'AP007';
end;
$$;


create function app.day_cancellation_status(p_withdrawn_at timestamp with time zone, p_confirmed_at timestamp with time zone, p_annulled_at timestamp with time zone, p_expires_at timestamp with time zone) returns text
    language sql stable
    set search_path to ''
    as $$
  select case
    when p_annulled_at is not null then 'ANNULLED'
    when p_confirmed_at is not null then 'CONFIRMED'
    when p_withdrawn_at is not null then 'WITHDRAWN'
    when p_expires_at < now() then 'EXPIRED'
    else 'PENDING'
  end;
$$;


create function app.period_has_pending_cancellation(p_period uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1
    from public.day_cancellation_lines l
    join public.day_cancellations c on c.id = l.cancellation_id
    where l.billing_period_id = p_period
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING'
  );
$$;


create function app.period_cancellation_released_on(p_period uuid, p_timezone text) returns date
    language sql stable security definer
    set search_path to ''
    as $$
  select max((case app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at)
                when 'WITHDRAWN' then c.withdrawn_at
                when 'EXPIRED' then c.expires_at
                when 'ANNULLED' then c.annulled_at
              end at time zone p_timezone)::date)
  from public.day_cancellation_lines l
  join public.day_cancellations c on c.id = l.cancellation_id
  where l.billing_period_id = p_period;
$$;


create function app.day_cancellation_plan(p_agreement uuid, p_starts_on date, p_ends_on date, p_exclude uuid default null) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_period record;
  v_cursor date := p_starts_on;
  v_lines jsonb := '[]'::jsonb;
  v_days integer;
  v_period_days integer;
  v_original bigint;
  v_reserved bigint;
  v_available bigint;
  v_suggested bigint;
  v_historical bigint;
  v_total bigint := 0;
begin
  if p_starts_on is null or p_ends_on is null or p_starts_on > p_ends_on then
    raise exception 'invalid_range|El primer día tiene que ser anterior o igual al último.' using errcode = 'AP003';
  end if;
  if p_ends_on - p_starts_on > 92 then
    raise exception 'range_too_long|Como mucho se pueden cancelar tres meses de una vez.' using errcode = 'AP003';
  end if;

  if exists (
    select 1 from public.day_cancellations c
    where c.agreement_id = p_agreement
      and (p_exclude is null or c.id <> p_exclude)
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) in ('PENDING', 'CONFIRMED')
      and daterange(c.starts_on, c.ends_on, '[]') && daterange(p_starts_on, p_ends_on, '[]')
  ) then
    raise exception 'cancellation_overlaps|Ya hay días cancelados, o pendientes de firma, en esas fechas.' using errcode = 'AP004';
  end if;

  for v_period in
    select bp.id, bp.starts_on, bp.ends_on, bp.amount_due_minor::bigint as due, bp.cancelled_minor,
           app.period_allocated(bp.id) as allocated
    from public.billing_periods bp
    where bp.agreement_id = p_agreement
      and bp.voided_at is null
      and bp.starts_on <= p_ends_on and bp.ends_on >= p_starts_on
    order by bp.starts_on
  loop
    if v_period.starts_on > v_cursor then
      exit;
    end if;

    v_days := least(v_period.ends_on, p_ends_on) - greatest(v_period.starts_on, p_starts_on) + 1;
    v_period_days := v_period.ends_on - v_period.starts_on + 1;
    v_original := v_period.due + v_period.cancelled_minor;

    -- Another ticket still waiting for a signature has a claim on this installment too.
    select coalesce(sum(l.amount_minor), 0) into v_reserved
    from public.day_cancellation_lines l
    join public.day_cancellations c on c.id = l.cancellation_id
    where l.billing_period_id = v_period.id
      and (p_exclude is null or c.id <> p_exclude)
      and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING';

    -- Money settled from the history (settle_history) cannot be moved to
    -- another installment, so only what it left unpaid can be cancelled.
    select coalesce(sum(case when pa.kind = 'ALLOCATION' then pa.amount_minor else -pa.amount_minor end), 0)
      into v_historical
    from public.payment_allocations pa
    join public.payments p on p.id = pa.payment_id
    where pa.billing_period_id = v_period.id and p.status = 'RECORDED' and p.historical;

    v_available := greatest(v_period.due - v_reserved - v_historical, 0);
    v_suggested := least(v_available, round(v_original * v_days::numeric / v_period_days)::bigint);

    v_lines := v_lines || jsonb_build_object(
      'billing_period_id', v_period.id,
      'starts_on', v_period.starts_on,
      'ends_on', v_period.ends_on,
      'days_from', greatest(v_period.starts_on, p_starts_on),
      'days_to', least(v_period.ends_on, p_ends_on),
      'days', v_days,
      'period_days', v_period_days,
      'amount_due_minor', v_period.due,
      'cancelled_minor', v_period.cancelled_minor,
      'allocated_minor', v_period.allocated,
      'historical_minor', v_historical,
      'available_minor', v_available,
      'suggested_minor', v_suggested
    );
    v_total := v_total + v_suggested;
    v_cursor := v_period.ends_on + 1;
  end loop;

  if v_cursor <= p_ends_on then
    raise exception 'days_not_billed|Alguno de esos días no tiene cuota: un mes que aún no ha empezado, una pausa o una cuota anulada. Para meses que todavía no han empezado, usa una pausa.'
      using errcode = 'AP004';
  end if;

  return jsonb_build_object(
    'starts_on', p_starts_on,
    'ends_on', p_ends_on,
    'days', p_ends_on - p_starts_on + 1,
    'lines', v_lines,
    'suggested_minor', v_total
  );
end;
$$;


create function app.describe_days(p_starts_on date, p_ends_on date) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_starts_on = p_ends_on then format('el día %s', to_char(p_starts_on, 'DD/MM/YYYY'))
    else format('los días del %s al %s', to_char(p_starts_on, 'DD/MM/YYYY'), to_char(p_ends_on, 'DD/MM/YYYY'))
  end;
$$;


create function app.euros(p_minor bigint) returns text
    language sql immutable
    set search_path to ''
    as $$
  select replace(to_char(p_minor / 100.0, 'FM999999990.00'), '.', ',');
$$;


create function public.day_cancellation_preview(p_agreement uuid, p_starts_on date, p_ends_on date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_workspace uuid;
begin
  select workspace_id into v_workspace from public.agreements where id = p_agreement;
  if v_workspace is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_workspace);
  return app.day_cancellation_plan(p_agreement, p_starts_on, p_ends_on);
end;
$$;


create function public.request_day_cancellation(p_agreement uuid, p_starts_on date, p_ends_on date, p_reason text, p_lines jsonb default null, p_expires_in_days integer default 14) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_plan jsonb;
  v_plan_line jsonb;
  v_item jsonb;
  v_amount bigint;
  v_lines jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_owner_name text;
  v_statement text;
  v_id uuid;
  v_position integer := 0;
begin
  select * into v_agreement from public.agreements where id = p_agreement;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);

  if v_agreement.client_user_id is null then
    raise exception 'no_client|Todavía no hay ningún cliente en el acuerdo.' using errcode = 'AP004';
  end if;
  if length(v_reason) < 1 then
    raise exception 'reason_required|Escribe el motivo: es lo que verá el cliente en el ticket.' using errcode = 'AP003';
  end if;
  if length(v_reason) > 280 then
    raise exception 'reason_too_long|El motivo no puede pasar de 280 caracteres.' using errcode = 'AP003';
  end if;
  if p_expires_in_days is null or p_expires_in_days < 1 or p_expires_in_days > 60 then
    raise exception 'invalid_expiry|La caducidad debe estar entre 1 y 60 días.' using errcode = 'AP003';
  end if;

  v_plan := app.day_cancellation_plan(p_agreement, p_starts_on, p_ends_on);

  -- The amounts: the OWNER's, installment by installment, or the suggestion.
  for v_plan_line in select jsonb_array_elements(v_plan -> 'lines') loop
    if p_lines is null then
      v_amount := (v_plan_line ->> 'suggested_minor')::bigint;
    else
      select (item ->> 'amount_minor')::bigint into v_amount
      from jsonb_array_elements(p_lines) item
      where (item ->> 'billing_period_id')::uuid = (v_plan_line ->> 'billing_period_id')::uuid
      limit 1;
      v_amount := coalesce(v_amount, 0);
    end if;

    if v_amount < 0 then
      raise exception 'invalid_amount|Los importes no pueden ser negativos.' using errcode = 'AP003';
    end if;
    if v_amount > (v_plan_line ->> 'available_minor')::bigint then
      raise exception 'amount_exceeds_installment|En la cuota del % al % solo se pueden cancelar % €.',
        to_char((v_plan_line ->> 'starts_on')::date, 'DD/MM'), to_char((v_plan_line ->> 'ends_on')::date, 'DD/MM'),
        app.euros((v_plan_line ->> 'available_minor')::bigint)
        using errcode = 'AP003';
    end if;
    continue when v_amount = 0;

    v_lines := v_lines || (v_plan_line || jsonb_build_object('amount_minor', v_amount));
    v_total := v_total + v_amount;
  end loop;

  if p_lines is not null and exists (
    select 1 from jsonb_array_elements(p_lines) item
    where not exists (
      select 1 from jsonb_array_elements(v_plan -> 'lines') pl
      where (pl ->> 'billing_period_id') = (item ->> 'billing_period_id')
    )
  ) then
    raise exception 'period_not_in_range|Una de las cuotas no está entre esos días.' using errcode = 'AP003';
  end if;

  if v_total <= 0 then
    raise exception 'invalid_amount|El importe a cancelar tiene que ser mayor que cero.' using errcode = 'AP003';
  end if;

  select p.display_name into v_owner_name
  from public.memberships m
  join public.profiles p on p.id = m.user_id
  where m.workspace_id = v_agreement.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE'
  limit 1;

  v_statement := format('Confirmo que %s no me cobra %s, un total de %s €. Motivo: %s',
                        coalesce(v_owner_name, 'la otra parte'), app.describe_days(p_starts_on, p_ends_on),
                        app.euros(v_total), v_reason);

  insert into public.day_cancellations (
    workspace_id, agreement_id, client_user_id, starts_on, ends_on, amount_minor, reason,
    statement_text, expires_at, created_by
  )
  values (
    v_agreement.workspace_id, p_agreement, v_agreement.client_user_id, p_starts_on, p_ends_on, v_total, v_reason,
    v_statement, now() + (p_expires_in_days || ' days')::interval, auth.uid()
  )
  returning id into v_id;

  for v_item in select jsonb_array_elements(v_lines) loop
    insert into public.day_cancellation_lines (
      workspace_id, cancellation_id, billing_period_id, days_from, days_to, period_amount_due_minor, amount_minor, position
    )
    values (
      v_agreement.workspace_id, v_id, (v_item ->> 'billing_period_id')::uuid,
      (v_item ->> 'days_from')::date, (v_item ->> 'days_to')::date,
      (v_item ->> 'amount_due_minor')::bigint, (v_item ->> 'amount_minor')::bigint, v_position
    );
    v_position := v_position + 1;
  end loop;

  perform app.log_audit(
    v_agreement.workspace_id, 'day_cancellation.requested', 'day_cancellation', v_id,
    format('Días cancelados pendientes de firma: %s (%s €)', app.describe_days(p_starts_on, p_ends_on), app.euros(v_total)),
    jsonb_build_object('starts_on', p_starts_on, 'ends_on', p_ends_on, 'amount_minor', v_total,
                       'reason', v_reason, 'lines', v_lines)
  );

  insert into public.notifications (
    workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
  )
  values (
    v_agreement.workspace_id, v_agreement.client_user_id, 'DAY_CANCELLATION_REQUESTED', auth.uid(),
    'day_cancellation', v_id,
    jsonb_build_object('amount_minor', v_total, 'starts_on', p_starts_on, 'ends_on', p_ends_on),
    '/cliente/dias-cancelados/' || v_id::text
  );

  return jsonb_build_object('cancellation_id', v_id, 'amount_minor', v_total, 'lines', v_position);
end;
$$;


create function public.confirm_day_cancellation(p_cancellation uuid, p_signature_upload uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
  v_signature public.storage_uploads;
  v_line record;
  v_period public.billing_periods;
  v_excess bigint;
  v_allocation record;
  v_take bigint;
  v_freed jsonb := '{}'::jsonb;
  v_payment record;
  v_remaining bigint;
  v_target record;
  v_moved bigint := 0;
  v_credit bigint := 0;
  v_revoked integer := 0;
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or auth.uid() <> v_cancellation.client_user_id
     or not app.is_client(v_cancellation.workspace_id) then
    raise exception 'not_your_cancellation|Solo la persona a la que va dirigido puede firmar este ticket.' using errcode = 'AP001';
  end if;

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status in ('CONFIRMED', 'ANNULLED') then
    raise exception 'already_confirmed|Este ticket ya estaba firmado.' using errcode = 'AP004';
  end if;
  if v_status = 'WITHDRAWN' then
    raise exception 'cancellation_withdrawn|Este ticket se ha retirado y ya no se puede firmar.' using errcode = 'AP004';
  end if;
  if v_status = 'EXPIRED' then
    raise exception 'cancellation_expired|Este ticket ha caducado. Pide uno nuevo.' using errcode = 'AP004';
  end if;

  -- Every installment of the agreement, in one deterministic order (0050):
  -- the ones losing money and the ones that may receive it.
  perform 1 from public.billing_periods bp
   where bp.agreement_id = v_cancellation.agreement_id
   order by bp.starts_on, bp.id
     for update;

  v_signature := app.consume_upload_ticket(p_signature_upload, 'SIGNATURE', v_cancellation.workspace_id, 'confirm_day_cancellation');

  for v_line in
    select l.* from public.day_cancellation_lines l
    where l.cancellation_id = p_cancellation
    order by l.position
  loop
    select * into v_period from public.billing_periods where id = v_line.billing_period_id;
    if v_period.voided_at is not null or v_period.amount_due_minor < v_line.amount_minor then
      raise exception 'cancellation_stale|Las cuotas han cambiado desde que se creó este ticket. Pide uno nuevo.'
        using errcode = 'AP004';
    end if;

    update public.billing_periods
       set amount_due_minor = amount_due_minor - v_line.amount_minor,
           cancelled_minor = cancelled_minor + v_line.amount_minor
     where id = v_period.id;

    -- What the installment now holds beyond what it owes moves on, newest
    -- payment first; history money never moves (the plan kept it out).
    v_excess := app.period_allocated(v_period.id) - (v_period.amount_due_minor - v_line.amount_minor);
    if v_excess > 0 then
      for v_allocation in
        select pa.id, pa.payment_id,
               pa.amount_minor - coalesce((
                 select sum(r.amount_minor) from public.payment_allocations r
                 where r.reverses_allocation_id = pa.id
               ), 0) as remaining
        from public.payment_allocations pa
        join public.payments p on p.id = pa.payment_id
        where pa.billing_period_id = v_period.id and pa.kind = 'ALLOCATION'
          and p.status = 'RECORDED' and not p.historical
        order by p.paid_at desc, pa.created_at desc
      loop
        exit when v_excess <= 0;
        continue when v_allocation.remaining <= 0;
        v_take := least(v_excess, v_allocation.remaining);

        insert into public.payment_allocations (
          workspace_id, payment_id, billing_period_id, kind, reverses_allocation_id, amount_minor, created_by
        )
        values (
          v_cancellation.workspace_id, v_allocation.payment_id, v_period.id, 'REVERSAL', v_allocation.id, v_take, auth.uid()
        );

        v_freed := jsonb_set(v_freed, array[v_allocation.payment_id::text],
                             to_jsonb(coalesce((v_freed ->> v_allocation.payment_id::text)::bigint, 0) + v_take));
        v_excess := v_excess - v_take;
      end loop;

      if v_excess > 0 then
        raise exception 'historical_covered|Esa cuota se pagó con dinero del histórico y no se puede mover. Pide un ticket nuevo por lo que queda pendiente.'
          using errcode = 'AP004';
      end if;
    end if;

    update public.billing_periods bp
       set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
     where bp.id = v_period.id;
  end loop;

  -- The freed money goes to the oldest installment still owing, as
  -- auto-allocation would have placed it; whatever finds none stays as credit.
  for v_payment in
    select key::uuid as payment_id, value::bigint as amount
    from jsonb_each_text(v_freed)
    order by key
  loop
    v_remaining := v_payment.amount;
    for v_target in
      select bp.id, bp.amount_due_minor - app.period_allocated(bp.id) as outstanding
      from public.billing_periods bp
      where bp.agreement_id = v_cancellation.agreement_id and bp.voided_at is null
      order by bp.starts_on
    loop
      exit when v_remaining <= 0;
      continue when v_target.outstanding <= 0;
      v_take := least(v_remaining, v_target.outstanding);
      insert into public.payment_allocations (workspace_id, payment_id, billing_period_id, amount_minor, created_by)
      values (v_cancellation.workspace_id, v_payment.payment_id, v_target.id, v_take, auth.uid());
      v_remaining := v_remaining - v_take;
      v_moved := v_moved + v_take;
    end loop;
    v_credit := v_credit + v_remaining;

    -- A pending payment confirmation that described the old split can no longer be signed.
    with closed as (
      update public.payment_confirmation_requests r
         set revoked_at = now(), revoked_by = coalesce(r.created_by, auth.uid()),
             revoke_reason = 'Reparto del pago cambiado por días cancelados'
       where r.payment_id = v_payment.payment_id and r.revoked_at is null
         and not exists (select 1 from public.payment_confirmations c where c.request_id = r.id)
         and not app.confirmation_matches_allocations(r.id)
      returning r.id
    )
    select v_revoked + count(*) into v_revoked from closed;
  end loop;

  update public.day_cancellations
     set confirmed_at = now(),
         signature_storage_path = v_signature.storage_path,
         signature_mime_type = v_signature.mime_type,
         signature_size_bytes = v_signature.size_bytes,
         signature_sha256 = v_signature.sha256
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.confirmed', 'day_cancellation', p_cancellation,
    format('Días cancelados firmados por el cliente: %s (%s €)',
           app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on), app.euros(v_cancellation.amount_minor)),
    jsonb_build_object('amount_minor', v_cancellation.amount_minor, 'moved_minor', v_moved,
                       'credit_minor', v_credit, 'freed', v_freed, 'confirmation_requests_revoked', v_revoked)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  select v_cancellation.workspace_id, m.user_id, 'DAY_CANCELLATION_CONFIRMED', auth.uid(),
         'day_cancellation', p_cancellation,
         jsonb_build_object('amount_minor', v_cancellation.amount_minor,
                            'starts_on', v_cancellation.starts_on, 'ends_on', v_cancellation.ends_on),
         '/dias-cancelados/' || p_cancellation::text
  from public.memberships m
  where m.workspace_id = v_cancellation.workspace_id and m.role = 'OWNER' and m.status = 'ACTIVE';

  return jsonb_build_object('cancellation_id', p_cancellation, 'amount_minor', v_cancellation.amount_minor,
                            'moved_minor', v_moved, 'credit_minor', v_credit);
end;
$$;


create function public.withdraw_day_cancellation(p_cancellation uuid, p_reason text default null) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_cancellation.workspace_id);

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status in ('CONFIRMED', 'ANNULLED') then
    raise exception 'cancellation_signed|El cliente ya lo ha firmado. Para deshacerlo, anúlalo con un motivo.' using errcode = 'AP004';
  end if;
  if v_status = 'WITHDRAWN' then
    raise exception 'already_withdrawn|Este ticket ya estaba retirado.' using errcode = 'AP004';
  end if;

  update public.day_cancellations
     set withdrawn_at = now(), withdrawn_by = auth.uid(), withdraw_reason = nullif(btrim(p_reason), '')
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.withdrawn', 'day_cancellation', p_cancellation,
    format('Ticket de días cancelados retirado sin firmar: %s', app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on)),
    jsonb_build_object('reason', p_reason, 'was', v_status)
  );

  return jsonb_build_object('cancellation_id', p_cancellation, 'status', 'WITHDRAWN');
end;
$$;


create function public.annul_day_cancellation(p_cancellation uuid, p_reason text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_cancellation public.day_cancellations;
  v_status text;
  v_line record;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_cancellation from public.day_cancellations where id = p_cancellation for update;
  if v_cancellation.id is null then
    raise exception 'cancellation_not_found|No hemos encontrado ese ticket.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_cancellation.workspace_id);

  v_status := app.day_cancellation_status(v_cancellation.withdrawn_at, v_cancellation.confirmed_at,
                                          v_cancellation.annulled_at, v_cancellation.expires_at);
  if v_status = 'ANNULLED' then
    raise exception 'already_annulled|Este ticket ya estaba anulado.' using errcode = 'AP004';
  end if;
  if v_status <> 'CONFIRMED' then
    raise exception 'cancellation_not_signed|Este ticket no está firmado; retíralo en lugar de anularlo.' using errcode = 'AP004';
  end if;
  if length(v_reason) < 1 then
    raise exception 'reason_required|Escribe por qué se anula: lo verá el cliente.' using errcode = 'AP003';
  end if;
  if length(v_reason) > 500 then
    raise exception 'reason_too_long|El motivo no puede pasar de 500 caracteres.' using errcode = 'AP003';
  end if;

  perform 1 from public.billing_periods bp
   where bp.id in (select l.billing_period_id from public.day_cancellation_lines l where l.cancellation_id = p_cancellation)
   order by bp.starts_on, bp.id
     for update;

  -- The installments owe again what the ticket took off; money that moved on
  -- when it was signed stays where it went.
  for v_line in
    select l.* from public.day_cancellation_lines l where l.cancellation_id = p_cancellation order by l.position
  loop
    update public.billing_periods bp
       set amount_due_minor = bp.amount_due_minor + v_line.amount_minor,
           cancelled_minor = bp.cancelled_minor - v_line.amount_minor
     where bp.id = v_line.billing_period_id;
    update public.billing_periods bp
       set status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), bp.voided_at)
     where bp.id = v_line.billing_period_id;
  end loop;

  update public.day_cancellations
     set annulled_at = now(), annulled_by = auth.uid(), annul_reason = v_reason
   where id = p_cancellation;

  perform app.log_audit(
    v_cancellation.workspace_id, 'day_cancellation.annulled', 'day_cancellation', p_cancellation,
    format('Días cancelados anulados: %s vuelve a cobrarse (%s €)',
           app.describe_days(v_cancellation.starts_on, v_cancellation.ends_on), app.euros(v_cancellation.amount_minor)),
    jsonb_build_object('reason', v_reason, 'amount_minor', v_cancellation.amount_minor)
  );

  insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
  values (
    v_cancellation.workspace_id, v_cancellation.client_user_id, 'DAY_CANCELLATION_ANNULLED', auth.uid(),
    'day_cancellation', p_cancellation,
    jsonb_build_object('amount_minor', v_cancellation.amount_minor, 'starts_on', v_cancellation.starts_on,
                       'ends_on', v_cancellation.ends_on, 'reason', v_reason),
    '/cliente/dias-cancelados/' || p_cancellation::text
  );

  return jsonb_build_object('cancellation_id', p_cancellation, 'status', 'ANNULLED');
end;
$$;

create trigger day_cancellations_guard before delete or update on public.day_cancellations for each row execute function app.guard_day_cancellation();
create trigger day_cancellation_lines_guard before delete or update on public.day_cancellation_lines for each row execute function app.guard_day_cancellation_lines();
create trigger day_cancellations_operational_mode before insert or delete or update on public.day_cancellations for each statement execute function app.guard_operational_mode();
create trigger day_cancellation_lines_operational_mode before insert or delete or update on public.day_cancellation_lines for each statement execute function app.guard_operational_mode();

-- Ending the agreement (0060): the settlement, the end and the way back.

create function public.agreement_settlement(p_agreement uuid, p_ends_on date) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_blocked jsonb;
  v_void jsonb;
  v_withdraw jsonb;
  v_owed bigint;
  v_credit bigint;
begin
  select * into v_agreement from public.agreements where id = p_agreement;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);

  if p_ends_on is null or p_ends_on < v_agreement.starts_on then
    raise exception 'invalid_end|El último día no puede ser anterior al inicio del acuerdo.' using errcode = 'AP003';
  end if;
  if (select b.ends_on from app.installment_of(p_ends_on) b) <> p_ends_on then
    raise exception 'end_not_on_grid|El acuerdo tiene que terminar el último día de una cuota (7, 14, 21 o fin de mes).' using errcode = 'AP003';
  end if;

  -- After the last day: installments that go away, and the ones that cannot because they hold money.
  select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'starts_on', bp.starts_on, 'ends_on', bp.ends_on, 'amount_due_minor', bp.amount_due_minor) order by bp.starts_on), '[]'::jsonb)
    into v_void
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
    and app.period_allocated(bp.id) = 0;

  select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'starts_on', bp.starts_on, 'ends_on', bp.ends_on, 'allocated_minor', app.period_allocated(bp.id)) order by bp.starts_on), '[]'::jsonb)
    into v_blocked
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
    and app.period_allocated(bp.id) <> 0;

  -- Up to the last day: what is still owed, ended or not.
  select coalesce(sum(greatest(bp.amount_due_minor - app.period_allocated(bp.id), 0)), 0) into v_owed
  from public.billing_periods bp
  where bp.agreement_id = p_agreement and bp.voided_at is null and bp.ends_on <= p_ends_on;

  -- Unsigned «días cancelados» tickets that touch an installment after the
  -- last day: that installment goes away, so the ticket could never be
  -- signed (0062). Ending withdraws them instead of leaving them pending.
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'starts_on', c.starts_on, 'ends_on', c.ends_on) order by c.starts_on), '[]'::jsonb)
    into v_withdraw
  from public.day_cancellations c
  where c.agreement_id = p_agreement
    and app.day_cancellation_status(c.withdrawn_at, c.confirmed_at, c.annulled_at, c.expires_at) = 'PENDING'
    and exists (
      select 1 from public.day_cancellation_lines l
      join public.billing_periods bp on bp.id = l.billing_period_id
      where l.cancellation_id = c.id and bp.voided_at is null and bp.starts_on > p_ends_on
    );

  -- Money received and assigned to no installment: what would have to go back.
  select coalesce(sum(app.payment_available(p.id)), 0) into v_credit
  from public.payments p
  where p.agreement_id = p_agreement and p.kind = 'PAYMENT' and p.status = 'RECORDED' and not p.historical;

  return jsonb_build_object(
    'ends_on', p_ends_on,
    'owed_minor', v_owed,
    'credit_minor', v_credit,
    'to_void', v_void,
    'withdraw', v_withdraw,
    'blocked', v_blocked,
    'can_end', jsonb_array_length(v_blocked) = 0
  );
end;
$$;


create function public.end_agreement(p_agreement uuid, p_ends_on date, p_reason text default null) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_settlement jsonb;
  v_voided integer;
  v_withdrawn integer := 0;
  v_ticket record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_agreement from public.agreements where id = p_agreement for update;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);
  if v_agreement.ended_at is not null then
    raise exception 'already_ended|Este acuerdo ya está finalizado. Reábrelo si quieres cambiar la fecha.' using errcode = 'AP004';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'reason_too_long|El motivo no puede pasar de 500 caracteres.' using errcode = 'AP003';
  end if;

  v_settlement := public.agreement_settlement(p_agreement, p_ends_on);
  if not (v_settlement ->> 'can_end')::boolean then
    raise exception 'installments_with_money|Hay cuotas después de ese día con dinero asignado. Cambia el reparto de esos pagos antes de finalizar.' using errcode = 'AP004';
  end if;

  -- An unsigned ticket on an installment that is about to go away could never
  -- be signed; left alone it stays «pendiente» for the CLIENT until it
  -- expires. It is withdrawn, as the OWNER would by hand (0062).
  for v_ticket in
    select c.id, c.starts_on, c.ends_on
    from public.day_cancellations c
    where c.id in (select (x ->> 'id')::uuid from jsonb_array_elements(v_settlement -> 'withdraw') x)
    for update
  loop
    update public.day_cancellations
       set withdrawn_at = now(), withdrawn_by = auth.uid(), withdraw_reason = 'Acuerdo finalizado'
     where id = v_ticket.id and withdrawn_at is null and confirmed_at is null and annulled_at is null;
    if found then
      v_withdrawn := v_withdrawn + 1;
      perform app.log_audit(
        v_agreement.workspace_id, 'day_cancellation.withdrawn', 'day_cancellation', v_ticket.id,
        format('Ticket de días cancelados retirado al finalizar el acuerdo: %s', app.describe_days(v_ticket.starts_on, v_ticket.ends_on)),
        jsonb_build_object('reason', 'Acuerdo finalizado', 'was', 'PENDING')
      );
    end if;
  end loop;

  update public.billing_periods bp
     set status = 'VOID', voided_at = now(), voided_by = auth.uid(), void_reason = 'Acuerdo finalizado'
   where bp.agreement_id = p_agreement and bp.voided_at is null and bp.starts_on > p_ends_on
     and app.period_allocated(bp.id) = 0;
  get diagnostics v_voided = row_count;

  update public.agreements
     set ends_on = p_ends_on, ended_at = now(), end_reason = v_reason
   where id = p_agreement;

  perform app.log_audit(
    v_agreement.workspace_id, 'agreement.ended', 'agreement', p_agreement,
    format('Acuerdo finalizado el %s', to_char(p_ends_on, 'DD/MM/YYYY')),
    jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'voided', v_voided, 'withdrawn_cancellations', v_withdrawn,
                       'owed_minor', v_settlement -> 'owed_minor', 'credit_minor', v_settlement -> 'credit_minor')
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
    values (v_agreement.workspace_id, v_agreement.client_user_id, 'AGREEMENT_ENDED', auth.uid(), 'agreement', p_agreement,
            jsonb_build_object('ends_on', p_ends_on, 'reason', v_reason, 'owed_minor', v_settlement -> 'owed_minor'),
            '/cliente');
  end if;

  return v_settlement || jsonb_build_object('voided', v_voided, 'withdrawn_cancellations', v_withdrawn);
end;
$$;


create function public.reopen_agreement(p_agreement uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_agreement public.agreements;
  v_restored integer;
  v_created integer;
begin
  select * into v_agreement from public.agreements where id = p_agreement for update;
  if v_agreement.id is null then
    raise exception 'agreement_not_found|No hemos encontrado el acuerdo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_agreement.workspace_id);
  if v_agreement.ended_at is null then
    raise exception 'not_ended|Este acuerdo no está finalizado.' using errcode = 'AP004';
  end if;

  -- Only what the end voided comes back; a void the OWNER made by hand stays.
  update public.billing_periods bp
     set voided_at = null, voided_by = null, void_reason = null,
         status = app.billing_status(bp.amount_due_minor, app.period_allocated(bp.id), null)
   where bp.agreement_id = p_agreement and bp.void_reason = 'Acuerdo finalizado'
     and bp.voided_at >= v_agreement.ended_at;
  get diagnostics v_restored = row_count;

  update public.agreements set ends_on = null, ended_at = null, end_reason = null where id = p_agreement;

  v_created := public.ensure_billing_periods(v_agreement.workspace_id, null);

  perform app.log_audit(
    v_agreement.workspace_id, 'agreement.reopened', 'agreement', p_agreement,
    'Acuerdo reabierto',
    jsonb_build_object('previous_ends_on', v_agreement.ends_on, 'restored', v_restored, 'created', v_created)
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link)
    values (v_agreement.workspace_id, v_agreement.client_user_id, 'AGREEMENT_REOPENED', auth.uid(), 'agreement', p_agreement,
            jsonb_build_object('previous_ends_on', v_agreement.ends_on), '/cliente');
  end if;

  return jsonb_build_object('restored', v_restored, 'created', v_created);
end;
$$;

