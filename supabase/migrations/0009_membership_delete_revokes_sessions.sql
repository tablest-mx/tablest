-- 0009: borrar una membresía de empleado también revoca sus sesiones.
--
-- 0007 (sección 5) revoca sesiones cuando una membresía se desactiva o cambia de
-- puesto, pero no cuando se BORRA (el dueño tiene permiso de DELETE): la cuenta
-- interna huérfana conservaba su sesión hasta las 12 h. `revoke_staff_sessions`
-- solo toca cuentas internas; si la cuenta o sus sesiones ya no existen (borrado en
-- cascada de un negocio) no hace nada y no falla.

create function public.revoke_sessions_on_membership_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.revoke_staff_sessions(old.user_id);
  return null;
end;
$$;

revoke all on function public.revoke_sessions_on_membership_delete() from public, anon, authenticated;

create trigger memberships_revoke_sessions_on_delete
  after delete on public.memberships
  for each row
  execute function public.revoke_sessions_on_membership_delete();
