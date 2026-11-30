-- Restrict device invitation issuance to the original Mehran device.
-- Additive and safe for existing workspaces: legacy companies without a primary
-- device remain unable to issue new invitations until explicitly enrolled.
alter table public.billion_companies
  add column if not exists primary_device_id text;

alter table public.billion_companies
  drop constraint if exists billion_companies_primary_device_id_check;
alter table public.billion_companies
  add constraint billion_companies_primary_device_id_check
  check (primary_device_id is null or length(primary_device_id) between 8 and 128);

alter table public.billion_company_invites
  drop constraint if exists billion_company_invites_role_check;
alter table public.billion_company_invites
  add constraint billion_company_invites_role_check
  check (role = any (array['admin'::text, 'member'::text, 'viewer'::text]));

create or replace function public.billion_bootstrap_company(
  p_bootstrap_token text, p_user_id uuid, p_company_name text,
  p_device_id text, p_device_label text, p_platform text
) returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, auth, extensions, billion_private, pg_temp
as $$
declare v_hash text; v_company_id uuid;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_user_id is null or p_device_id is null or length(p_device_id) not between 8 and 128
     or p_platform not in ('android','ios','web') or length(coalesce(p_device_label,'')) > 80
     or p_device_label <> 'مهران'
     or length(trim(coalesce(p_company_name,''))) not between 1 and 160
     or length(coalesce(p_bootstrap_token,'')) < 32 then
    raise exception 'Invalid bootstrap request: the first device must be Mehran';
  end if;
  v_hash := encode(extensions.digest(convert_to(p_bootstrap_token,'UTF8'),'sha256'),'hex');
  update billion_private.bootstrap_credentials set used_at = clock_timestamp()
    where token_hash = v_hash and used_at is null and expires_at > now();
  if not found then
    raise exception 'Invalid, expired, or already used bootstrap token' using errcode = '42501';
  end if;
  if exists (select 1 from public.billion_companies) then
    raise exception 'Billion company has already been bootstrapped';
  end if;
  insert into public.billion_companies(name,created_by,primary_device_id)
    values (trim(p_company_name),p_user_id,p_device_id) returning id into v_company_id;
  insert into public.billion_company_members(company_id,user_id,role)
    values (v_company_id,p_user_id,'owner');
  insert into public.billion_company_devices(company_id,device_id,user_id,device_label,platform,last_seen_at)
    values (v_company_id,p_device_id,p_user_id,'مهران',p_platform,clock_timestamp());
  return v_company_id;
end;
$$;

revoke all on function public.billion_bootstrap_company(text,uuid,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.billion_bootstrap_company(text,uuid,text,text,text,text)
  to service_role;
