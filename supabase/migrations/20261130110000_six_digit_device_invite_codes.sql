-- Six-digit device invitation codes with persistent attempt throttling.
-- Codes remain one-time and expire after 24 hours; no existing data is removed.

-- Private credential tables remain inaccessible through the Data API and use RLS as defense in depth.
alter table billion_private.bootstrap_credentials enable row level security;

create table if not exists billion_private.invite_attempt_limits (
  user_id uuid not null,
  device_id text not null,
  window_started_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0,
  primary key (user_id, device_id),
  constraint invite_attempt_limits_attempts_check check (attempts >= 0)
);

alter table billion_private.invite_attempt_limits enable row level security;
revoke all on billion_private.invite_attempt_limits from public, anon, authenticated;

create or replace function public.billion_check_invite_rate_limit(
  p_user_id uuid, p_device_id text
) returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, billion_private, pg_temp
as $$
declare v_attempts integer;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_user_id is null or p_device_id is null or length(p_device_id) not between 8 and 128 then
    raise exception 'Invalid rate-limit identity';
  end if;

  insert into billion_private.invite_attempt_limits(user_id, device_id, window_started_at, attempts)
  values (p_user_id, p_device_id, clock_timestamp(), 1)
  on conflict (user_id, device_id) do update
    set window_started_at = case
          when billion_private.invite_attempt_limits.window_started_at < clock_timestamp() - interval '15 minutes'
          then clock_timestamp()
          else billion_private.invite_attempt_limits.window_started_at
        end,
        attempts = case
          when billion_private.invite_attempt_limits.window_started_at < clock_timestamp() - interval '15 minutes'
          then 1
          else billion_private.invite_attempt_limits.attempts + 1
        end
  returning attempts into v_attempts;

  return v_attempts <= 5;
end;
$$;

revoke all on function public.billion_check_invite_rate_limit(uuid, text) from public, anon, authenticated;
grant execute on function public.billion_check_invite_rate_limit(uuid, text) to service_role;

create or replace function public.billion_accept_company_invite(
  p_invite_token text, p_user_id uuid, p_device_id text, p_device_label text, p_platform text
) returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, auth, extensions, pg_temp
as $$
declare
  v_hash text;
  v_invite public.billion_company_invites%rowtype;
  v_company_id uuid;
  v_active_count integer;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_user_id is null or p_device_id is null or length(p_device_id) not between 8 and 128
    or p_platform not in ('android','ios','web') or length(coalesce(p_device_label,'')) > 80
    or p_invite_token !~ '^[0-9]{6}$' then
    raise exception 'Invalid invite request';
  end if;

  v_hash := encode(extensions.digest(convert_to(p_invite_token,'UTF8'),'sha256'),'hex');
  select * into v_invite from public.billion_company_invites where token_hash = v_hash for update;
  if not found or v_invite.used_at is not null or v_invite.expires_at <= now() then
    raise exception 'Invalid, expired, or already used invitation' using errcode = '42501';
  end if;

  select id into v_company_id from public.billion_companies where id = v_invite.company_id for update;
  if not found then raise exception 'Company no longer exists'; end if;
  if exists(select 1 from public.billion_company_members where user_id = p_user_id and company_id <> v_company_id) then
    raise exception 'This user already belongs to another company' using errcode = '42501';
  end if;

  select count(*) into v_active_count from public.billion_company_devices
    where company_id = v_company_id and status = 'active';
  if not exists(select 1 from public.billion_company_devices where company_id = v_company_id
    and device_id = p_device_id and user_id = p_user_id and status = 'active') and v_active_count >= 3 then
    raise exception 'Maximum of three active devices has been reached';
  end if;

  insert into public.billion_company_members(company_id, user_id, role)
    values(v_company_id, p_user_id, v_invite.role)
    on conflict(company_id, user_id) do nothing;
  insert into public.billion_company_devices(company_id, device_id, user_id, device_label, platform, status, last_seen_at)
    values(v_company_id, p_device_id, p_user_id, trim(p_device_label), p_platform, 'active', clock_timestamp())
    on conflict(company_id, device_id) do update set
      device_label = excluded.device_label, platform = excluded.platform, last_seen_at = clock_timestamp()
      where public.billion_company_devices.user_id = excluded.user_id
        and public.billion_company_devices.status = 'active';
  if not found then raise exception 'Device is already enrolled by another user or revoked'; end if;

  update public.billion_company_invites
    set used_at = clock_timestamp(), used_by = p_user_id, used_device_id = p_device_id
    where id = v_invite.id and used_at is null;
  if not found then raise exception 'Invitation was consumed concurrently'; end if;
  return v_company_id;
end;
$$;

revoke all on function public.billion_accept_company_invite(text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.billion_accept_company_invite(text, uuid, text, text, text)
  to service_role;
