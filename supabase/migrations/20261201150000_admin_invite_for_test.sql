-- The owner invites an email to the type test alone, with no book. The email
-- may then sign in (guard_new_user lets invited emails through), and the test
-- needs a signed-in account and nothing else. Owner only, like
-- admin_add_reader, so the panel needs no service key for it.
create function public.admin_invite_for_test(p_email text, p_display_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(p_email));
begin
  perform public.assert_admin();

  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'invalid_email' using errcode = '22023';
  end if;

  insert into public.invites (email, display_name)
  values (v_email, nullif(trim(p_display_name), ''))
  on conflict (email) do update
  set display_name = coalesce(excluded.display_name, public.invites.display_name);

  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    return 'exists';
  end if;
  return 'invited';
end;
$$;

revoke execute on function public.admin_invite_for_test(text, text) from public, anon;
grant execute on function public.admin_invite_for_test(text, text) to authenticated;
