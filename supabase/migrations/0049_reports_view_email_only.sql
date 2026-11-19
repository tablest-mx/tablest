-- Reportes de ventas (revisión): `reports.view` es SOLO para cuentas con correo.
--
-- Regla única (base y aplicación): ve reportes quien tiene sesión de CORREO (no una cuenta
-- interna de empleado `@staff.invalid`, la que entra con PIN) y `reports.view` en el negocio.
--   1. `_sales_report_check` (lo usan `sales_report` y `sales_orders_page`) rechaza a las
--      cuentas internas con forbidden (42501) aunque tengan el permiso, como
--      `set_print_config` (0040). Orden: membresía activa, cuenta interna, permiso, sucursal,
--      rango. Lo demás de 0048 no cambia.
--   2. `reports.view` no se puede dar a cajero, mesero ni cocina (los puestos que entran con
--      PIN): un disparador en `role_permissions` lo rechaza con forbidden (42501), venga de la
--      pantalla de permisos o de la API. La aplicación (`isGrantable`) lo dice antes.
--   3. Se quitan las filas que ya lo daban a esos puestos.

create or replace function public._sales_report_check(p_org uuid, p_branch uuid, p_from timestamptz, p_to timestamptz)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_tz text;
begin
  v_member := public._caller_membership(p_org);
  if exists (
    select 1
      from public.memberships m
      join auth.users u on u.id = m.user_id
     where m.id = v_member
       and public.is_staff_email(u.email)
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public.has_permission(p_org, 'reports.view') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_from is null or p_to is null
     or not isfinite(p_from) or not isfinite(p_to)
     or p_from >= p_to
     or (p_to - p_from) > interval '400 days' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  select b.timezone into v_tz
    from public.branches b
   where b.org_id = p_org and b.id = p_branch;
  return v_tz;
end;
$$;

revoke all on function public._sales_report_check(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public._sales_report_check(uuid, uuid, timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- role_permissions: reports.view solo a puestos con correo
-- ---------------------------------------------------------------------------

create function public._role_permissions_email_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.permission_key = 'reports.view' and new.role in ('cashier', 'waiter', 'cook') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public._role_permissions_email_only() from public, anon, authenticated;

create trigger role_permissions_email_only
  before insert or update on public.role_permissions
  for each row execute function public._role_permissions_email_only();

delete from public.role_permissions
 where permission_key = 'reports.view'
   and role in ('cashier', 'waiter', 'cook');
