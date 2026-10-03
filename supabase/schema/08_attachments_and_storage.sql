-- 08_attachments_and_storage
-- Attachments with versions and per-link sharing, upload tickets (the
-- server validates and stores bytes, then writes a ticket the financial
-- function consumes), and the record of generated exports.

set check_function_bodies = off;

create table public.storage_uploads (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    user_id uuid not null,
    purpose public.upload_purpose not null,
    storage_path text not null,
    mime_type text not null,
    size_bytes bigint not null,
    sha256 bytea not null,
    width integer,
    height integer,
    created_at timestamp with time zone default now() not null,
    expires_at timestamp with time zone default (now() + '01:00:00'::interval) not null,
    consumed_at timestamp with time zone,
    consumed_by text,
    constraint storage_uploads_consumed_by_check check (((consumed_by is null) or (length(consumed_by) <= 64))),
    constraint storage_uploads_height_check check (((height is null) or (height > 0))),
    constraint storage_uploads_mime_type_check check (((length(mime_type) >= 1) and (length(mime_type) <= 100))),
    constraint storage_uploads_sha256_check check ((length(sha256) = 32)),
    constraint storage_uploads_size_bytes_check check ((size_bytes > 0)),
    constraint storage_uploads_storage_path_check check (((length(storage_path) >= 1) and (length(storage_path) <= 512))),
    constraint storage_uploads_width_check check (((width is null) or (width > 0)))
);

create function app.consume_upload_ticket(p_ticket uuid, p_purpose upload_purpose, p_workspace uuid, p_consumer text) returns storage_uploads
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_ticket public.storage_uploads;
  v_prefix text;
begin
  if p_ticket is null then
    raise exception 'upload_required|Falta el archivo.' using errcode = 'AP003';
  end if;

  select * into v_ticket from public.storage_uploads where id = p_ticket for update;

  if v_ticket.id is null then
    raise exception 'upload_not_found|No hemos encontrado el archivo subido. Vuelve a intentarlo.' using errcode = 'AP002';
  end if;
  if auth.uid() is null or v_ticket.user_id <> auth.uid() then
    raise exception 'upload_not_yours|Ese archivo no lo has subido tú.' using errcode = 'AP001';
  end if;
  if v_ticket.workspace_id <> p_workspace then
    raise exception 'upload_wrong_workspace|Ese archivo no pertenece a este espacio.' using errcode = 'AP001';
  end if;
  if v_ticket.purpose <> p_purpose then
    raise exception 'upload_wrong_purpose|Ese archivo no sirve para esto.' using errcode = 'AP003';
  end if;
  if v_ticket.consumed_at is not null then
    raise exception 'upload_already_used|Ese archivo ya se ha utilizado.' using errcode = 'AP004';
  end if;
  if v_ticket.expires_at < now() then
    raise exception 'upload_expired|El archivo subido ha caducado. Vuelve a subirlo.' using errcode = 'AP004';
  end if;

  -- Belt and braces: the path itself must sit under this workspace.
  v_prefix := case p_purpose when 'THUMBNAIL' then 'thumbnails/' else 'attachments/' end || p_workspace::text || '/';
  if left(v_ticket.storage_path, length(v_prefix)) <> v_prefix then
    raise exception 'upload_path_invalid|La ruta del archivo no es válida.' using errcode = 'AP007';
  end if;

  if p_purpose = 'SIGNATURE' then
    if v_ticket.mime_type <> 'image/png' then
      raise exception 'signature_not_png|La firma debe ser una imagen PNG.' using errcode = 'AP003';
    end if;
    if v_ticket.size_bytes > 524288 then
      raise exception 'signature_too_large|La firma es demasiado grande.' using errcode = 'AP003';
    end if;
  end if;

  update public.storage_uploads
  set consumed_at = now(), consumed_by = p_consumer
  where id = p_ticket
  returning * into v_ticket;

  return v_ticket;
end;
$$;

create function app.register_upload(p_upload storage_uploads, p_kind attachment_kind, p_original_filename text, p_thumbnail storage_uploads) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_settings public.app_settings;
  v_used bigint;
  v_attachment uuid;
  v_version uuid;
begin
  -- The settings row is the workspace's quota; locking it serialises two
  -- uploads that would each fit on their own and not together.
  select * into v_settings from public.app_settings where workspace_id = p_upload.workspace_id for update;
  if v_settings.workspace_id is null then
    raise exception 'workspace_not_found|No hemos encontrado el espacio.' using errcode = 'AP002';
  end if;

  if p_upload.size_bytes > v_settings.storage_max_file_bytes then
    raise exception 'file_too_large|El archivo supera el tamaño máximo permitido.' using errcode = 'AP003';
  end if;
  if not (p_upload.mime_type = any(v_settings.allowed_mime_types)) then
    raise exception 'mime_not_allowed|Ese tipo de archivo no está permitido.' using errcode = 'AP003';
  end if;
  if (p_kind = 'IMAGE') <> (p_upload.mime_type like 'image/%') then
    raise exception 'kind_mismatch|El tipo de archivo no coincide con su contenido.' using errcode = 'AP003';
  end if;

  select coalesce(sum(size_bytes), 0) into v_used
  from public.attachment_versions where workspace_id = p_upload.workspace_id and deleted_at is null;

  if v_used + p_upload.size_bytes > v_settings.storage_max_total_bytes then
    raise exception 'storage_full|Has alcanzado el límite de almacenamiento.' using errcode = 'AP003';
  end if;

  insert into public.attachments (workspace_id, kind, created_by)
  values (p_upload.workspace_id, p_kind, auth.uid())
  returning id into v_attachment;

  insert into public.attachment_versions (
    workspace_id, attachment_id, version_number, storage_path, original_filename,
    mime_type, size_bytes, sha256, width, height, thumbnail_path, created_by
  )
  values (
    p_upload.workspace_id, v_attachment, 1, p_upload.storage_path, p_original_filename,
    p_upload.mime_type, p_upload.size_bytes, p_upload.sha256, p_upload.width, p_upload.height,
    p_thumbnail.storage_path, auth.uid()
  )
  returning id into v_version;

  update public.attachments set current_version_id = v_version where id = v_attachment;

  perform app.log_audit(
    p_upload.workspace_id, 'attachment.created', 'attachment', v_attachment, p_original_filename,
    jsonb_build_object('size_bytes', p_upload.size_bytes, 'mime_type', p_upload.mime_type)
  );

  return jsonb_build_object('attachment_id', v_attachment, 'version_id', v_version);
end;
$$;

create function public.archived_attachments(p_workspace uuid) returns table(attachment_id uuid, original_filename text, mime_type text, size_bytes bigint, archived_at timestamp with time zone, pending_deletion_at timestamp with time zone)
    language sql stable security definer
    set search_path to ''
    as $$
  select a.id, av.original_filename, av.mime_type, av.size_bytes, a.archived_at, a.pending_deletion_at
  from public.attachments a
  join public.attachment_versions av on av.id = a.current_version_id
  where a.workspace_id = p_workspace
    and app.is_owner(p_workspace)
    and a.archived_at is not null
    and a.deleted_at is null
    and av.deleted_at is null
  order by a.archived_at desc;
$$;

create function public.delete_attachment(p_attachment uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_attachment public.attachments;
  v_grace integer;
begin
  select * into v_attachment from public.attachments where id = p_attachment;
  if v_attachment.id is null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_attachment.workspace_id);

  if exists (
    select 1 from public.weekly_report_version_blocks b
    join public.attachment_versions av on av.id = b.attachment_version_id
    where av.attachment_id = p_attachment
  ) then
    raise exception 'attachment_published|Este archivo forma parte de una publicación y no se puede borrar.'
      using errcode = 'AP004';
  end if;

  select attachment_deletion_grace_days into v_grace
  from public.app_settings where workspace_id = v_attachment.workspace_id;

  update public.attachments
  set archived_at = now(), pending_deletion_at = now() + (v_grace || ' days')::interval
  where id = p_attachment;

  update public.attachment_versions
  set pending_deletion_at = now() + (v_grace || ' days')::interval
  where attachment_id = p_attachment and deleted_at is null;

  perform app.log_audit(
    v_attachment.workspace_id, 'attachment.deleted', 'attachment', p_attachment, null, '{}'::jsonb
  );
end;
$$;

create function public.entity_attachments(p_entity_type attachment_entity, p_entity_id uuid) returns table(attachment_id uuid, version_id uuid, original_filename text, mime_type text, size_bytes bigint, width integer, height integer, visibility attachment_visibility, created_at timestamp with time zone, uploaded_by_client boolean)
    language sql stable security definer
    set search_path to ''
    as $$
  select a.id, av.id, av.original_filename, av.mime_type, av.size_bytes, av.width, av.height,
         (case when l.shared_with_client then 'SHARED' else 'PRIVATE' end)::public.attachment_visibility,
         a.created_at,
         exists (select 1 from public.memberships m
                  where m.user_id = a.created_by and m.workspace_id = a.workspace_id and m.role = 'CLIENT')
  from public.attachment_links l
  join public.attachments a on a.id = l.attachment_id
  join public.attachment_versions av on av.id = a.current_version_id
  where l.entity_type = p_entity_type
    and l.entity_id = p_entity_id
    and a.deleted_at is null
    and a.archived_at is null
    and app.is_owner(a.workspace_id)
  order by a.created_at;
$$;

create function public.link_attachment(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid, p_share boolean default false) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_attachment public.attachments;
  v_workspace uuid;
  v_share boolean;
begin
  select * into v_attachment from public.attachments where id = p_attachment;
  if v_attachment.id is null or v_attachment.deleted_at is not null or v_attachment.archived_at is not null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_attachment.workspace_id);

  if p_entity_type = 'PAYMENT' then
    select workspace_id into v_workspace from public.payments where id = p_entity_id;
  elsif p_entity_type = 'FINANCE_TRANSACTION' then
    select workspace_id into v_workspace from public.finance_transactions where id = p_entity_id;
  else
    raise exception 'unsupported_entity|Usa el editor del informe para sus archivos.' using errcode = 'AP003';
  end if;

  if v_workspace is null or v_workspace <> v_attachment.workspace_id then
    raise exception 'entity_not_found|No hemos encontrado el destino del archivo.' using errcode = 'AP002';
  end if;

  v_share := p_entity_type = 'PAYMENT' and coalesce(p_share, false);

  insert into public.attachment_links (workspace_id, attachment_id, entity_type, entity_id, shared_with_client)
  values (v_workspace, p_attachment, p_entity_type, p_entity_id, v_share)
  on conflict (attachment_id, entity_type, entity_id) do update
    set shared_with_client = public.attachment_links.shared_with_client or excluded.shared_with_client;

  if v_share then
    perform app.log_audit(v_workspace, 'attachment.shared', 'attachment', p_attachment,
      'Comprobante compartido con el cliente', jsonb_build_object('payment_id', p_entity_id));
  end if;

  perform app.log_audit(v_workspace, 'attachment.linked', 'attachment', p_attachment,
    'Archivo adjuntado', jsonb_build_object('entity_type', p_entity_type, 'entity_id', p_entity_id, 'shared', v_share));

  return jsonb_build_object('attachment_id', p_attachment, 'entity_type', p_entity_type, 'entity_id', p_entity_id);
end;
$$;

create function public.readable_attachments(p_ids uuid[]) returns table(attachment_id uuid, version_id uuid, storage_path text, thumbnail_path text, original_filename text, mime_type text, size_bytes bigint, width integer, height integer, visibility attachment_visibility)
    language sql stable security definer
    set search_path to ''
    as $$
  select
    a.id, av.id, av.storage_path, av.thumbnail_path, av.original_filename,
    av.mime_type, av.size_bytes, av.width, av.height, a.visibility
  from public.attachment_versions av
  join public.attachments a on a.id = av.attachment_id
  where av.deleted_at is null
    and a.deleted_at is null
    and (av.id = any(p_ids) or (a.id = any(p_ids) and a.current_version_id = av.id))
    and (
      app.is_owner(av.workspace_id)
      or (
        app.is_member(av.workspace_id)
        and a.archived_at is null
        and (
          -- Through a live publication of a week this CLIENT may read.
          (
            a.visibility = 'SHARED'
            and exists (
              select 1
              from public.weekly_report_version_blocks b
              join public.weekly_report_versions v on v.id = b.version_id
              join public.weekly_reports wr on wr.id = v.report_id
              join public.billing_periods bp on bp.id = wr.billing_period_id
              where b.attachment_version_id = av.id
                and v.status = 'PUBLISHED'
                and wr.published_version_id = v.id
                and app.can_read_agreement(bp.agreement_id)
            )
          )
          -- Or as a receipt shared on a payment this CLIENT is party to.
          or exists (
            select 1
            from public.attachment_links l
            join public.payments p on p.id = l.entity_id
            where l.attachment_id = a.id and l.entity_type = 'PAYMENT'
              and l.shared_with_client
              and app.can_read_agreement(p.agreement_id)
          )
        )
      )
    );
$$;

create function public.register_attachment(p_workspace uuid, p_kind attachment_kind, p_upload uuid, p_original_filename text, p_thumbnail_upload uuid default NULL::uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_upload public.storage_uploads;
  v_thumbnail public.storage_uploads;
begin
  perform app.require_owner(p_workspace);

  if p_original_filename is null or length(p_original_filename) not between 1 and 255 then
    raise exception 'filename_invalid|El nombre del archivo no es válido.' using errcode = 'AP003';
  end if;

  v_upload := app.consume_upload_ticket(p_upload, 'ATTACHMENT', p_workspace, 'register_attachment');
  if p_thumbnail_upload is not null then
    v_thumbnail := app.consume_upload_ticket(p_thumbnail_upload, 'THUMBNAIL', p_workspace, 'register_attachment');
  end if;

  return app.register_upload(v_upload, p_kind, p_original_filename, v_thumbnail);
end;
$$;

create function public.restore_attachment(p_attachment uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_attachment public.attachments;
begin
  select * into v_attachment from public.attachments where id = p_attachment for update;
  if v_attachment.id is null or v_attachment.deleted_at is not null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_attachment.workspace_id);

  if v_attachment.archived_at is null then
    return;
  end if;
  if exists (
    select 1 from public.attachment_versions av
    where av.attachment_id = p_attachment and av.deleted_at is not null
  ) then
    raise exception 'attachment_purged|El archivo ya se ha eliminado definitivamente.' using errcode = 'AP004';
  end if;

  update public.attachments set archived_at = null, pending_deletion_at = null where id = p_attachment;
  update public.attachment_versions set pending_deletion_at = null where attachment_id = p_attachment;

  perform app.log_audit(v_attachment.workspace_id, 'attachment.restored', 'attachment', p_attachment, null, '{}'::jsonb);
end;
$$;

create function public.set_attachment_shared(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid, p_shared boolean) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_link public.attachment_links;
begin
  select * into v_link
  from public.attachment_links
  where attachment_id = p_attachment and entity_type = p_entity_type and entity_id = p_entity_id
  for update;
  if v_link.id is null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_link.workspace_id);

  if p_entity_type <> 'PAYMENT' then
    raise exception 'not_shareable|Los archivos de un movimiento son siempre privados.' using errcode = 'AP003';
  end if;

  update public.attachment_links set shared_with_client = p_shared where id = v_link.id;

  perform app.log_audit(v_link.workspace_id,
    case when p_shared then 'attachment.shared' else 'attachment.unshared' end,
    'attachment', p_attachment, null, jsonb_build_object('payment_id', p_entity_id));
end;
$$;

create function public.unlink_attachment(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_attachment public.attachments;
begin
  select * into v_attachment from public.attachments where id = p_attachment;
  if v_attachment.id is null then
    raise exception 'attachment_not_found|No hemos encontrado el archivo.' using errcode = 'AP002';
  end if;
  perform app.require_owner(v_attachment.workspace_id);

  delete from public.attachment_links
  where attachment_id = p_attachment and entity_type = p_entity_type and entity_id = p_entity_id;

  perform app.log_audit(v_attachment.workspace_id, 'attachment.unlinked', 'attachment', p_attachment,
    'Archivo quitado', jsonb_build_object('entity_type', p_entity_type, 'entity_id', p_entity_id));

  -- Nothing references it any more: let the cleanup job collect it.
  if not exists (select 1 from public.attachment_links where attachment_id = p_attachment)
     and not exists (select 1 from public.weekly_report_blocks where attachment_id = p_attachment)
     and not exists (
       select 1 from public.weekly_report_version_blocks b
       join public.attachment_versions av on av.id = b.attachment_version_id
       where av.attachment_id = p_attachment
     )
  then
    perform public.delete_attachment(p_attachment);
  end if;
end;
$$;

create table public.attachment_links (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    attachment_id uuid not null,
    entity_type public.attachment_entity not null,
    entity_id uuid not null,
    created_at timestamp with time zone default now() not null,
    shared_with_client boolean default false not null
);

create table public.attachment_versions (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    attachment_id uuid not null,
    version_number integer not null,
    storage_path text not null,
    original_filename text not null,
    mime_type text not null,
    size_bytes bigint not null,
    sha256 bytea,
    width integer,
    height integer,
    thumbnail_path text,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    pending_deletion_at timestamp with time zone,
    deleted_at timestamp with time zone,
    constraint attachment_versions_original_filename_check check ((length(original_filename) <= 255)),
    constraint attachment_versions_size_bytes_check check ((size_bytes > 0)),
    constraint attachment_versions_version_number_check check ((version_number > 0))
);

create table public.attachments (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    kind public.attachment_kind not null,
    visibility public.attachment_visibility default 'PRIVATE'::public.attachment_visibility not null,
    current_version_id uuid,
    created_by uuid,
    created_at timestamp with time zone default now() not null,
    updated_at timestamp with time zone default now() not null,
    archived_at timestamp with time zone,
    pending_deletion_at timestamp with time zone,
    deleted_at timestamp with time zone
);

create table public.exports (
    id uuid default gen_random_uuid() not null,
    workspace_id uuid not null,
    kind public.export_kind not null,
    scope jsonb default '{}'::jsonb not null,
    params_hash text not null,
    status public.export_status default 'PENDING'::public.export_status not null,
    storage_path text,
    size_bytes bigint,
    shared_with_client boolean default false not null,
    requested_by uuid,
    created_at timestamp with time zone default now() not null,
    completed_at timestamp with time zone,
    expires_at timestamp with time zone default (now() + '7 days'::interval) not null,
    error_message text
);

alter table only public.attachment_links
    add constraint attachment_links_pkey primary key (id);

alter table only public.attachment_links
    add constraint attachment_links_unique unique (attachment_id, entity_type, entity_id);

alter table only public.attachment_versions
    add constraint attachment_versions_pkey primary key (id);

alter table only public.attachment_versions
    add constraint attachment_versions_storage_path_key unique (storage_path);

alter table only public.attachment_versions
    add constraint attachment_versions_unique unique (attachment_id, version_number);

alter table only public.attachments
    add constraint attachments_pkey primary key (id);

alter table only public.exports
    add constraint exports_pkey primary key (id);

alter table only public.storage_uploads
    add constraint storage_uploads_pkey primary key (id);

alter table only public.storage_uploads
    add constraint storage_uploads_storage_path_key unique (storage_path);

create index attachment_links_entity on public.attachment_links using btree (entity_type, entity_id);

create index attachment_versions_cleanup on public.attachment_versions using btree (pending_deletion_at) where ((pending_deletion_at is not null) and (deleted_at is null));

create index exports_expiry on public.exports using btree (expires_at) where (status = 'READY'::public.export_status);

create index exports_reuse on public.exports using btree (workspace_id, params_hash, created_at desc) where (status = 'READY'::public.export_status);

create index attachment_versions_workspace_id_fk on public.attachment_versions using btree (workspace_id);

create index attachment_versions_created_by_fk on public.attachment_versions using btree (created_by);

create index attachment_links_workspace_id_fk on public.attachment_links using btree (workspace_id);

create index exports_requested_by_fk on public.exports using btree (requested_by);

create index attachments_workspace_id_fk on public.attachments using btree (workspace_id);

create index attachments_current_version_id_fk on public.attachments using btree (current_version_id);

create index attachments_created_by_fk on public.attachments using btree (created_by);

create index storage_uploads_consumed on public.storage_uploads using btree (consumed_at) where (consumed_at is not null);

create index storage_uploads_open on public.storage_uploads using btree (expires_at) where (consumed_at is null);

create index storage_uploads_workspace_id_fk on public.storage_uploads using btree (workspace_id);

create trigger attachment_links_operational_mode before insert or delete or update on public.attachment_links for each statement execute function app.guard_operational_mode();

create trigger attachment_versions_operational_mode before insert or delete or update on public.attachment_versions for each statement execute function app.guard_operational_mode();

create trigger attachments_operational_mode before insert or delete or update on public.attachments for each statement execute function app.guard_operational_mode();

create trigger attachments_touch before update on public.attachments for each row execute function app.touch_updated_at();

create trigger exports_operational_mode before insert or delete or update on public.exports for each statement execute function app.guard_operational_mode();

alter table only public.attachment_links
    add constraint attachment_links_attachment_id_fkey foreign key (attachment_id) references public.attachments(id) on delete restrict;

alter table only public.attachment_links
    add constraint attachment_links_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.attachment_versions
    add constraint attachment_versions_attachment_id_fkey foreign key (attachment_id) references public.attachments(id) on delete restrict;

alter table only public.attachment_versions
    add constraint attachment_versions_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.attachment_versions
    add constraint attachment_versions_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.attachments
    add constraint attachments_created_by_fkey foreign key (created_by) references public.profiles(id) on delete restrict;

alter table only public.attachments
    add constraint attachments_current_version_fk foreign key (current_version_id) references public.attachment_versions(id) on delete restrict;

alter table only public.attachments
    add constraint attachments_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.exports
    add constraint exports_requested_by_fkey foreign key (requested_by) references public.profiles(id) on delete restrict;

alter table only public.exports
    add constraint exports_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.storage_uploads
    add constraint storage_uploads_workspace_id_fkey foreign key (workspace_id) references public.workspaces(id) on delete restrict;

alter table only public.weekly_report_blocks
    add constraint weekly_report_blocks_attachment_id_fkey foreign key (attachment_id) references public.attachments(id) on delete restrict;

alter table only public.weekly_report_version_blocks
    add constraint weekly_report_version_blocks_attachment_version_id_fkey foreign key (attachment_version_id) references public.attachment_versions(id) on delete restrict;
