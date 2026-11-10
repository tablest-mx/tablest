-- Registro de un negocio nuevo por parte de un usuario autenticado.
--
-- Los clientes no pueden insertar en `orgs` (0001), así que el alta pasa por esta
-- función. SECURITY DEFINER porque escribe en orgs/branches/memberships sin
-- privilegios de tabla; por eso:
--   * search_path vacío y nombres calificados;
--   * la identidad sale SOLO de auth.uid() (no hay parámetro de usuario);
--   * sin sesión válida se rechaza;
--   * los nombres se validan (recortados, no vacíos, longitud máxima);
--   * las tres inserciones ocurren en una sola transacción (la función entera):
--     si una falla, no queda nada.
-- Los permisos por defecto de cada rol los siembra el disparador de `orgs`
-- (0001); aquí no se vuelven a sembrar.
-- Un usuario que ya es dueño puede registrar otro negocio (revendedor).

create function public.register_org(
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

  insert into public.orgs (name) values (v_org) returning id into v_org_id;
  insert into public.branches (org_id, name) values (v_org_id, v_branch);
  insert into public.memberships (org_id, user_id, role, display_name)
  values (v_org_id, v_uid, 'owner', v_name);

  return v_org_id;
end;
$$;

revoke all on function public.register_org(text, text, text) from public, anon;
grant execute on function public.register_org(text, text, text) to authenticated;
