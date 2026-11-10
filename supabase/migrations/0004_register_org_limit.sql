-- Tope de negocios por usuario en register_org: sin él, cualquier usuario
-- autenticado podría crear negocios sin límite. Se cuentan sus membresías de
-- dueño activas; el 11.º intento falla con SQLSTATE P0001 y mensaje
-- 'org_limit_reached'. El bloqueo de asesoría por usuario (a nivel de
-- transacción) serializa los registros concurrentes del mismo usuario para que
-- contar y crear sea atómico.

create or replace function public.register_org(
  p_org_name     text,
  p_branch_name  text,
  p_display_name text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_org    text := btrim(p_org_name);
  v_branch text := btrim(p_branch_name);
  v_name   text := btrim(p_display_name);
  v_org_id uuid;
  v_owned  integer;
begin
  if v_uid is null then
    raise exception 'register_org: sesión requerida' using errcode = '42501';
  end if;
  if v_org is null or length(v_org) = 0 or length(v_org) > 120 then
    raise exception 'register_org: nombre de negocio inválido' using errcode = '22023';
  end if;
  if v_branch is null or length(v_branch) = 0 or length(v_branch) > 120 then
    raise exception 'register_org: nombre de sucursal inválido' using errcode = '22023';
  end if;
  if v_name is null or length(v_name) = 0 or length(v_name) > 120 then
    raise exception 'register_org: nombre de usuario inválido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));

  select count(*) into v_owned
    from public.memberships m
   where m.user_id = v_uid and m.role = 'owner' and m.active;
  if v_owned >= 10 then
    raise exception 'org_limit_reached' using errcode = 'P0001';
  end if;

  insert into public.orgs (name) values (v_org) returning id into v_org_id;
  insert into public.branches (org_id, name) values (v_org_id, v_branch);
  insert into public.memberships (org_id, user_id, role, display_name)
  values (v_org_id, v_uid, 'owner', v_name);

  return v_org_id;
end;
$$;

revoke all on function public.register_org(text, text, text) from public, anon;
grant execute on function public.register_org(text, text, text) to authenticated;
