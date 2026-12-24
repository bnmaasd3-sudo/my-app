-- Per-reader device limit (default stays two). The owner can give one reader
-- a single-device account; the limit is set on the invite so it applies from
-- the first sign-in, and copied to the reader row.
alter table public.invites add column if not exists max_devices integer not null default 2
  check (max_devices between 1 and 5);
alter table public.readers add column if not exists max_devices integer not null default 2
  check (max_devices between 1 and 5);

create or replace function public.claim_device(p_reader_id uuid, p_device_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revoked boolean;
  v_max integer;
begin
  if p_device_id is null or char_length(p_device_id) not between 16 and 128 then
    raise exception 'device_invalid' using errcode = '22023';
  end if;

  select d.revoked into v_revoked
  from public.devices d
  where d.reader_id = p_reader_id and d.device_id = p_device_id;

  if found then
    if v_revoked then
      raise exception 'device_revoked' using errcode = '42501';
    end if;
    update public.devices d set last_seen = now()
    where d.reader_id = p_reader_id and d.device_id = p_device_id;
    return;
  end if;

  select coalesce(r.max_devices, 2) into v_max from public.readers r where r.id = p_reader_id;

  if (
    select count(*) from public.devices d
    where d.reader_id = p_reader_id and not d.revoked
  ) >= coalesce(v_max, 2) then
    raise exception 'device_limit' using errcode = '42501';
  end if;

  insert into public.devices (reader_id, device_id)
  values (p_reader_id, p_device_id);
end;
$$;

create or replace function public.apply_invite(p_user_id uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.invites;
begin
  select * into v_invite from public.invites i where i.email = lower(p_email);
  if not found then
    return;
  end if;

  if v_invite.is_admin then
    insert into public.admins (user_id) values (p_user_id) on conflict do nothing;
  end if;

  if not v_invite.is_admin or exists (select 1 from public.pending_entitlements p where p.email = v_invite.email) then
    insert into public.readers (id, email, display_name, active, max_devices)
    values (p_user_id, v_invite.email, v_invite.display_name, true, v_invite.max_devices)
    on conflict (id) do update set max_devices = excluded.max_devices;
  end if;

  insert into public.entitlements (reader_id, book_id, active, source)
  select p_user_id, p.book_id, true, p.source
  from public.pending_entitlements p
  where p.email = v_invite.email
  on conflict (reader_id, book_id) do update
  set active = true,
      updated_at = now();

  insert into public.salla_orders (order_id, reader_id, book_id)
  select p.order_id, p_user_id, p.book_id
  from public.pending_entitlements p
  where p.email = v_invite.email and p.order_id is not null
  on conflict do nothing;

  delete from public.pending_entitlements p where p.email = v_invite.email;
end;
$$;

-- Owner: set how many devices one reader may use (by email; works before and after first sign-in).
create or replace function public.admin_set_max_devices(p_email text, p_max integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();
  if p_max not between 1 and 5 then
    raise exception 'max_devices_out_of_range' using errcode = '22023';
  end if;
  update public.invites set max_devices = p_max where email = lower(p_email);
  update public.readers set max_devices = p_max where lower(email) = lower(p_email);
  if not found and not exists (select 1 from public.invites where email = lower(p_email)) then
    raise exception 'reader_not_found' using errcode = 'P0002';
  end if;
end;
$$;
grant execute on function public.admin_set_max_devices(text, integer) to authenticated;

-- Type codes may carry a fourth part (e.g. INFJ-T-H-F for the female edition).
alter table public.books drop constraint if exists books_type_code_check;
alter table public.books
  add constraint books_type_code_check check (type_code ~ '^[A-Z]{4}(-[A-Z]){0,3}$');
