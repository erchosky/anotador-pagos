-- 07_weekly_reports_and_social
-- Weekly reports (draft, immutable published versions), comments and
-- reactions.

set check_function_bodies = off;

create function app.assert_report_attachment(p_workspace uuid, p_attachment uuid) returns void
    language plpgsql stable security definer
    set search_path to ''
    as $$
begin
  if not exists (
    select 1 from public.attachments a
    where a.id = p_attachment
      and a.workspace_id = p_workspace
      and a.deleted_at is null
      and a.archived_at is null
      and a.current_version_id is not null
  ) then
    raise exception 'attachment_not_available|Uno de los archivos del informe ya no está disponible.' using errcode = 'AP002';
  end if;
end;
$$;

create function app.can_read_version(p_version uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$
  select exists (
    select 1
    from public.weekly_report_versions v
    join public.weekly_reports wr on wr.id = v.report_id
    join public.billing_periods bp on bp.id = wr.billing_period_id
    where v.id = p_version
      and app.can_read_agreement(bp.agreement_id)
      and (
        app.is_owner(v.workspace_id)
        or (v.status = 'PUBLISHED' and wr.published_version_id = v.id)
      )
  );
$$;

create function app.guard_comment_depth() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_parent public.comments;
begin
  if new.parent_comment_id is null then
    return new;
  end if;

  select * into v_parent from public.comments where id = new.parent_comment_id;

  if v_parent.id is null
     or v_parent.workspace_id <> new.workspace_id
     or v_parent.subject_type <> new.subject_type
     or v_parent.subject_id <> new.subject_id then
    raise exception 'comment_parent_invalid|No hemos encontrado el comentario al que respondes.' using errcode = 'AP002';
  end if;
  if v_parent.deleted_at is not null then
    raise exception 'comment_parent_deleted|Ese comentario se ha eliminado.' using errcode = 'AP004';
  end if;
  if v_parent.parent_comment_id is not null then
    raise exception 'comment_depth|Solo se permite un nivel de respuesta.' using errcode = 'AP003';
  end if;

  return new;
end;
$$;

create function app.guard_publication_immutability() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if new.report_id is distinct from old.report_id
     or new.version_number is distinct from old.version_number
     or new.content_hash is distinct from old.content_hash
     or new.title_snapshot is distinct from old.title_snapshot
     or new.published_at is distinct from old.published_at
     or new.published_by is distinct from old.published_by then
    raise exception 'publication_immutable|Una publicación no se puede modificar.'
      using errcode = 'AP007';
  end if;

  if old.status = 'WITHDRAWN' and new.status <> 'WITHDRAWN' then
    raise exception 'publication_immutable|Una publicación retirada no se puede reactivar.'
      using errcode = 'AP007';
  end if;

  return new;
end;
$$;

create function app.guard_report_block_attachment() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  if new.attachment_id is not null then
    perform app.assert_report_attachment(new.workspace_id, new.attachment_id);
  end if;
  return new;
end;
$$;

create function app.guard_version_blocks_immutability() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  raise exception 'publication_immutable|El contenido publicado no se puede modificar.'
    using errcode = 'AP007';
end;
$$;

create function app.report_content_hash(p_report uuid) returns text
    language sql stable security definer
    set search_path to ''
    as $$
  select md5(coalesce(string_agg(
    concat_ws(':', b.position, b.type, b.content::text, coalesce(b.attachment_id::text, '')),
    E'\n' order by b.position
  ), ''))
  from public.weekly_report_blocks b
  where b.report_id = p_report;
$$;

create function public.delete_comment(p_comment uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_comment public.comments;
begin
  select * into v_comment from public.comments where id = p_comment for update;
  if v_comment.id is null or v_comment.deleted_at is not null or not app.is_member(v_comment.workspace_id) then
    raise exception 'comment_not_found|No hemos encontrado el comentario.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or (v_comment.author_id <> auth.uid() and not app.is_owner(v_comment.workspace_id)) then
    raise exception 'forbidden|Solo quien escribió el comentario, o el titular, puede eliminarlo.' using errcode = 'AP001';
  end if;

  update public.comments set deleted_at = now(), deleted_by = auth.uid() where id = p_comment;
end;
$$;

create function public.ensure_weekly_report(p_billing_period uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_period public.billing_periods;
  v_report uuid;
begin
  select * into v_period from public.billing_periods where id = p_billing_period;
  if v_period.id is null then
    raise exception 'period_not_found|No hemos encontrado la cuota.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_period.workspace_id);

  select id into v_report from public.weekly_reports where billing_period_id = p_billing_period;
  if v_report is not null then
    return v_report;
  end if;

  insert into public.weekly_reports (workspace_id, billing_period_id, created_by, updated_by)
  values (v_period.workspace_id, p_billing_period, auth.uid(), auth.uid())
  returning id into v_report;

  return v_report;
end;
$$;

create function public.publish_weekly_report(p_report uuid, p_expected_version integer default NULL::integer, p_idempotency_key text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_report public.weekly_reports;
  v_period public.billing_periods;
  v_agreement public.agreements;
  v_cached jsonb;
  v_version uuid;
  v_number integer;
  v_hash text;
  v_block record;
  v_attachment_version uuid;
  v_previous uuid;
  v_result jsonb;
begin
  select * into v_report from public.weekly_reports where id = p_report for update;
  if v_report.id is null then
    raise exception 'report_not_found|No hemos encontrado el informe.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_report.workspace_id);

  if p_expected_version is not null and v_report.draft_version <> p_expected_version then
    raise exception 'version_conflict|Este informe se ha modificado desde otro dispositivo.'
      using errcode = 'AP005';
  end if;

  v_hash := app.report_content_hash(p_report);

  v_cached := app.claim_idempotency(
    v_report.workspace_id, 'publish_weekly_report', p_idempotency_key, md5(concat_ws('|', p_report, v_hash))
  );
  if v_cached is not null then
    return v_cached;
  end if;

  if not exists (select 1 from public.weekly_report_blocks where report_id = p_report) then
    raise exception 'empty_report|No puedes publicar un informe vacío.' using errcode = 'AP003';
  end if;

  if v_report.last_published_hash is not distinct from v_hash then
    raise exception 'nothing_to_publish|No hay cambios que publicar.' using errcode = 'AP004';
  end if;

  select id into v_previous from public.weekly_report_versions
  where report_id = p_report and status = 'PUBLISHED';

  if v_previous is not null then
    update public.weekly_report_versions
    set status = 'SUPERSEDED', superseded_at = now()
    where id = v_previous;
  end if;

  select coalesce(max(version_number), 0) + 1 into v_number
  from public.weekly_report_versions where report_id = p_report;

  insert into public.weekly_report_versions (
    workspace_id, report_id, version_number, title_snapshot, content_hash, published_by
  )
  values (v_report.workspace_id, p_report, v_number, v_report.title, v_hash, auth.uid())
  returning id into v_version;

  for v_block in
    select * from public.weekly_report_blocks where report_id = p_report order by position
  loop
    v_attachment_version := null;

    if v_block.attachment_id is not null then
      -- Checked on save; checked again here because a file can be deleted
      -- between the two, and because a row can be written by other means.
      perform app.assert_report_attachment(v_report.workspace_id, v_block.attachment_id);

      select current_version_id into v_attachment_version
      from public.attachments where id = v_block.attachment_id and workspace_id = v_report.workspace_id;

      update public.attachments
      set visibility = 'SHARED'
      where id = v_block.attachment_id and workspace_id = v_report.workspace_id and visibility = 'PRIVATE';

      if found then
        perform app.log_audit(
          v_report.workspace_id, 'attachment.shared', 'attachment', v_block.attachment_id,
          'Archivo compartido al publicar', '{}'::jsonb
        );
      end if;
    end if;

    insert into public.weekly_report_version_blocks (
      workspace_id, version_id, position, type, content, attachment_version_id
    )
    values (
      v_report.workspace_id, v_version, v_block.position, v_block.type, v_block.content, v_attachment_version
    );
  end loop;

  update public.weekly_reports
  set published_version_id = v_version, last_published_hash = v_hash
  where id = p_report;

  select * into v_period from public.billing_periods where id = v_report.billing_period_id;
  select * into v_agreement from public.agreements where id = v_period.agreement_id;

  perform app.log_audit(
    v_report.workspace_id, 'week.published', 'weekly_report_version', v_version,
    format('Cuota %s – %s publicada (v%s)',
           to_char(v_period.starts_on, 'DD/MM'), to_char(v_period.ends_on, 'DD/MM'), v_number),
    jsonb_build_object('version_number', v_number, 'report_id', p_report)
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (
      workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
    )
    values (
      v_report.workspace_id, v_agreement.client_user_id,
      (case when v_number = 1 then 'WEEK_PUBLISHED' else 'WEEK_UPDATED' end)::public.notification_type,
      auth.uid(), 'weekly_report_version', v_version,
      jsonb_build_object('version_number', v_number, 'starts_on', v_period.starts_on, 'ends_on', v_period.ends_on),
      '/cliente/semanas/' || v_period.id
    );
  end if;

  v_result := jsonb_build_object('version_id', v_version, 'version_number', v_number);
  perform app.complete_idempotency(v_report.workspace_id, 'publish_weekly_report', p_idempotency_key, v_result);
  return v_result;
end;
$$;

create function public.save_weekly_report_draft(p_report uuid, p_expected_version integer, p_title text, p_blocks jsonb) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_report public.weekly_reports;
  v_item record;
  v_position integer := 0;
  v_hash text;
begin
  select * into v_report from public.weekly_reports where id = p_report for update;
  if v_report.id is null then
    raise exception 'report_not_found|No hemos encontrado el informe.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_report.workspace_id);

  if v_report.draft_version <> p_expected_version then
    raise exception 'version_conflict|Este informe se ha modificado desde otro dispositivo.'
      using errcode = 'AP005';
  end if;

  if p_title is not null and length(p_title) > 160 then
    raise exception 'title_too_long|El título es demasiado largo.' using errcode = 'AP003';
  end if;
  if jsonb_array_length(coalesce(p_blocks, '[]'::jsonb)) > 200 then
    raise exception 'too_many_blocks|El informe tiene demasiados bloques.' using errcode = 'AP003';
  end if;

  delete from public.weekly_report_blocks where report_id = p_report;

  for v_item in
    select (item ->> 'type')::public.report_block_type as type,
           coalesce(item -> 'content', '{}'::jsonb) as content,
           nullif(item ->> 'attachment_id', '')::uuid as attachment_id
    from jsonb_array_elements(coalesce(p_blocks, '[]'::jsonb)) item
  loop
    if v_item.attachment_id is not null then
      perform app.assert_report_attachment(v_report.workspace_id, v_item.attachment_id);
    end if;
    insert into public.weekly_report_blocks (
      workspace_id, report_id, position, type, content, attachment_id
    )
    values (v_report.workspace_id, p_report, v_position, v_item.type, v_item.content, v_item.attachment_id);
    v_position := v_position + 1;
  end loop;

  v_hash := app.report_content_hash(p_report);

  update public.weekly_reports
  set title = p_title,
      draft_version = draft_version + 1,
      draft_content_hash = v_hash,
      updated_by = auth.uid()
  where id = p_report;

  return jsonb_build_object(
    'report_id', p_report,
    'draft_version', v_report.draft_version + 1,
    'content_hash', v_hash,
    'has_unpublished_changes', v_hash is distinct from v_report.last_published_hash
  );
end;
$$;

create function public.withdraw_publication(p_version uuid, p_reason text default NULL::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_version public.weekly_report_versions;
  v_report public.weekly_reports;
  v_period public.billing_periods;
  v_agreement public.agreements;
  v_attachment uuid;
  v_hidden integer := 0;
begin
  select * into v_version from public.weekly_report_versions where id = p_version for update;
  if v_version.id is null then
    raise exception 'version_not_found|No hemos encontrado la publicación.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_version.workspace_id);

  if v_version.status <> 'PUBLISHED' then
    raise exception 'not_published|Esa versión no está publicada.' using errcode = 'AP004';
  end if;

  update public.weekly_report_versions
  set status = 'WITHDRAWN', withdrawn_at = now(), withdrawn_by = auth.uid(), withdraw_reason = p_reason
  where id = p_version;

  update public.weekly_reports
  set published_version_id = null, last_published_hash = null
  where id = v_version.report_id;

  -- Files nobody can see any more stop being SHARED.
  for v_attachment in
    select distinct av.attachment_id
    from public.weekly_report_version_blocks b
    join public.attachment_versions av on av.id = b.attachment_version_id
    where b.version_id = p_version
  loop
    if not exists (
      select 1
      from public.weekly_report_version_blocks b2
      join public.attachment_versions av2 on av2.id = b2.attachment_version_id
      join public.weekly_report_versions v2 on v2.id = b2.version_id
      join public.weekly_reports wr2 on wr2.id = v2.report_id
      where av2.attachment_id = v_attachment
        and v2.status = 'PUBLISHED'
        and wr2.published_version_id = v2.id
    ) then
      update public.attachments set visibility = 'PRIVATE'
      where id = v_attachment and visibility = 'SHARED';
      if found then
        v_hidden := v_hidden + 1;
        perform app.log_audit(
          v_version.workspace_id, 'attachment.unshared', 'attachment', v_attachment,
          'Archivo vuelve a ser privado al retirar la publicación', '{}'::jsonb
        );
      end if;
    end if;
  end loop;

  select * into v_report from public.weekly_reports where id = v_version.report_id;
  select * into v_period from public.billing_periods where id = v_report.billing_period_id;
  select * into v_agreement from public.agreements where id = v_period.agreement_id;

  perform app.log_audit(
    v_version.workspace_id, 'week.withdrawn', 'weekly_report_version', p_version,
    format('Publicación v%s retirada', v_version.version_number),
    jsonb_build_object('reason', p_reason, 'attachments_hidden', v_hidden)
  );

  if v_agreement.client_user_id is not null then
    insert into public.notifications (
      workspace_id, user_id, type, actor_user_id, entity_type, entity_id, payload, deep_link
    )
    values (
      v_version.workspace_id, v_agreement.client_user_id, 'WEEK_UNPUBLISHED', auth.uid(),
      'weekly_report_version', p_version,
      jsonb_build_object('starts_on', v_period.starts_on, 'ends_on', v_period.ends_on),
      '/cliente/semanas'
    );
  end if;

  return jsonb_build_object('version_id', p_version, 'status', 'WITHDRAWN', 'attachments_hidden', v_hidden);
end;
$$;

create table public.weekly_reports (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    billing_period_id uuid not null,
    title text,
    draft_version integer default 1 not null,
    draft_content_hash text,
    published_version_id uuid,
    last_published_hash text,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    updated_by uuid,
    owner_notes text,
    constraint weekly_reports_draft_version_check check ((draft_version > 0)),
    constraint weekly_reports_owner_notes_check check (((owner_notes is null) or (length(owner_notes) <= 4000))),
    constraint weekly_reports_title_check check (((title is null) or (length(title) <= 160)))
);

create table public.weekly_report_version_blocks (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    version_id uuid not null,
    "position" integer not null,
    type public.report_block_type not null,
    content jsonb default '{}'::jsonb not null,
    attachment_version_id uuid,
    constraint weekly_report_version_blocks_content_size check ((pg_column_size(content) <= 65536)),
    constraint weekly_report_version_blocks_position_check check (("position" >= 0))
);

create table public.weekly_report_versions (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    report_id uuid not null,
    version_number integer not null,
    status public.publication_status default 'PUBLISHED'::public.publication_status not null,
    title_snapshot text,
    content_hash text not null,
    published_at timestamp with time zone default now() not null,
    published_by uuid,
    superseded_at timestamp with time zone,
    withdrawn_at timestamp with time zone,
    withdrawn_by uuid,
    withdraw_reason text,
    client_viewed_at timestamp with time zone,
    constraint weekly_report_versions_superseded_consistency check (((status = 'SUPERSEDED'::public.publication_status) = (superseded_at is not null))),
    constraint weekly_report_versions_version_number_check check ((version_number > 0)),
    constraint weekly_report_versions_withdraw_reason_check check (((withdraw_reason is null) or (length(withdraw_reason) <= 500))),
    constraint weekly_report_versions_withdrawn_consistency check (((status = 'WITHDRAWN'::public.publication_status) = (withdrawn_at is not null)))
);

create table public.comments (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    subject_type public.comment_subject default 'WEEKLY_REPORT_VERSION'::public.comment_subject not null,
    subject_id uuid not null,
    parent_comment_id uuid,
    author_id uuid not null,
    body text not null,
    created_at timestamp with time zone default now() not null,
    edited_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    constraint comments_body_check check (((length(btrim(body)) >= 1) and (length(btrim(body)) <= 4000)))
);

create table public.reactions (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    subject_type public.comment_subject default 'WEEKLY_REPORT_VERSION'::public.comment_subject not null,
    subject_id uuid not null,
    user_id uuid not null,
    emoji text not null,
    created_at timestamp with time zone default now() not null,
    constraint reactions_emoji_check check ((emoji = any (array['👍'::text, '❤️'::text, '🔥'::text, '😂'::text, '👏'::text, '✅'::text])))
);

create table public.weekly_report_blocks (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    report_id uuid not null,
    "position" integer not null,
    type public.report_block_type not null,
    content jsonb default '{}'::jsonb not null,
    attachment_id uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    constraint weekly_report_blocks_content_size check ((pg_column_size(content) <= 65536)),
    constraint weekly_report_blocks_position_check check (("position" >= 0))
);

alter table only public.comments
    add constraint comments_pkey primary key (id);

alter table only public.reactions
    add constraint reactions_pkey primary key (id);

alter table only public.reactions
    add constraint reactions_unique unique (subject_type, subject_id, user_id, emoji);

alter table only public.weekly_report_blocks
    add constraint weekly_report_blocks_pkey primary key (id);

alter table only public.weekly_report_blocks
    add constraint weekly_report_blocks_position unique (report_id, "position") deferrable initially deferred;

alter table only public.weekly_report_version_blocks
    add constraint weekly_report_version_blocks_pkey primary key (id);

alter table only public.weekly_report_version_blocks
    add constraint weekly_report_version_blocks_position unique (version_id, "position");

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_pkey primary key (id);

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_unique unique (report_id, version_number);

alter table only public.weekly_reports
    add constraint weekly_reports_billing_period_id_key unique (billing_period_id);

alter table only public.weekly_reports
    add constraint weekly_reports_pkey primary key (id);

create index comments_author on public.comments using btree (author_id, created_at desc);

create index comments_subject on public.comments using btree (subject_type, subject_id, created_at);

create index weekly_report_versions_withdrawn_by_fk on public.weekly_report_versions using btree (withdrawn_by);

create index reactions_workspace_id_fk on public.reactions using btree (workspace_id);

create index weekly_report_version_blocks_attachment_version_id_fk on public.weekly_report_version_blocks using btree (attachment_version_id);

create index weekly_report_version_blocks_workspace_id_fk on public.weekly_report_version_blocks using btree (workspace_id);

create index comments_workspace_id_fk on public.comments using btree (workspace_id);

create index weekly_report_blocks_attachment_id_fk on public.weekly_report_blocks using btree (attachment_id);

create index weekly_reports_created_by_fk on public.weekly_reports using btree (created_by);

create index comments_deleted_by_fk on public.comments using btree (deleted_by);

create index reactions_user_id_fk on public.reactions using btree (user_id);

create index weekly_reports_workspace_id_fk on public.weekly_reports using btree (workspace_id);

create index weekly_report_blocks_workspace_id_fk on public.weekly_report_blocks using btree (workspace_id);

create index weekly_reports_published_version_id_fk on public.weekly_reports using btree (published_version_id);

create index weekly_report_versions_workspace_id_fk on public.weekly_report_versions using btree (workspace_id);

create index weekly_report_versions_published_by_fk on public.weekly_report_versions using btree (published_by);

create index comments_parent_comment_id_fk on public.comments using btree (parent_comment_id);

create index weekly_reports_updated_by_fk on public.weekly_reports using btree (updated_by);

create unique index weekly_report_versions_single_published on public.weekly_report_versions using btree (report_id) where (status = 'PUBLISHED'::public.publication_status);

create trigger comments_depth before insert or update on public.comments for each row execute function app.guard_comment_depth();

create trigger comments_operational_mode before insert or delete or update on public.comments for each statement execute function app.guard_operational_mode();

create trigger reactions_operational_mode before insert or delete or update on public.reactions for each statement execute function app.guard_operational_mode();

create trigger weekly_report_blocks_attachment_guard before insert or update of attachment_id on public.weekly_report_blocks for each row execute function app.guard_report_block_attachment();

create trigger weekly_report_blocks_operational_mode before insert or delete or update on public.weekly_report_blocks for each statement execute function app.guard_operational_mode();

create trigger weekly_report_blocks_touch before update on public.weekly_report_blocks for each row execute function app.touch_updated_at();

create trigger weekly_report_version_blocks_immutable before delete or update on public.weekly_report_version_blocks for each row execute function app.guard_version_blocks_immutability();

create trigger weekly_report_version_blocks_operational_mode before insert or delete or update on public.weekly_report_version_blocks for each statement execute function app.guard_operational_mode();

create trigger weekly_report_versions_immutable before update on public.weekly_report_versions for each row execute function app.guard_publication_immutability();

create trigger weekly_report_versions_operational_mode before insert or delete or update on public.weekly_report_versions for each statement execute function app.guard_operational_mode();

create trigger weekly_reports_operational_mode before insert or delete or update on public.weekly_reports for each statement execute function app.guard_operational_mode();

create trigger weekly_reports_touch before update on public.weekly_reports for each row execute function app.touch_updated_at();

alter table only public.comments
    add constraint comments_author_id_fkey foreign key (author_id) references public.profiles(id) on delete restrict;

alter table only public.comments
    add constraint comments_deleted_by_fkey foreign key (deleted_by) references public.profiles(id) on delete restrict;

alter table only public.comments
    add constraint comments_parent_comment_id_fkey foreign key (parent_comment_id) references public.comments(id) on delete restrict;

alter table only public.comments
    add constraint comments_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.reactions
    add constraint reactions_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;

alter table only public.reactions
    add constraint reactions_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.weekly_report_blocks
    add constraint weekly_report_blocks_report_id_fkey foreign key (report_id) references public.weekly_reports(id) on delete cascade;

alter table only public.weekly_report_blocks
    add constraint weekly_report_blocks_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.weekly_report_version_blocks
    add constraint weekly_report_version_blocks_version_id_fkey foreign key (version_id) references public.weekly_report_versions(id) on delete restrict;

alter table only public.weekly_report_version_blocks
    add constraint weekly_report_version_blocks_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_published_by_fkey foreign key (published_by) references public.profiles(id) on delete restrict;

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_report_id_fkey foreign key (report_id) references public.weekly_reports(id) on delete restrict;

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_withdrawn_by_fkey foreign key (withdrawn_by) references public.profiles(id) on delete restrict;

alter table only public.weekly_report_versions
    add constraint weekly_report_versions_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.weekly_reports
    add constraint weekly_reports_billing_period_id_fkey foreign key (billing_period_id) references public.billing_periods(id) on delete restrict;

alter table only public.weekly_reports
    add constraint weekly_reports_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.weekly_reports
    add constraint weekly_reports_published_version_fk foreign key (published_version_id) references public.weekly_report_versions(id) on delete restrict;

alter table only public.weekly_reports
    add constraint weekly_reports_updated_by_fkey foreign key (updated_by) references public.profiles(id) on delete restrict;

alter table only public.weekly_reports
    add constraint weekly_reports_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;
