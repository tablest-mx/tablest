-- Impresión (revisión): `set_print_config` excluye las cuentas internas de empleado.
--
-- 0039 aceptaba a cualquier dueño o gerente ACTIVO, incluida una cuenta interna (PIN,
-- correo `@staff.invalid`) con rol de gerente: desde la caja se podían cambiar los ajustes
-- de impresión. La pantalla de Ajustes y el ticket de prueba ya exigen sesión de correo
-- (`authorizeDeviceManager`, igual que `is_device_manager` de 0037); ahora la base también.
-- Mismo contrato: errores forbidden (42501) / invalid (P0001) y {width_mm, header, footer}.
-- La lectura no cambia: todo miembro activo (también la caja con PIN) la lee para imprimir.

create or replace function public.set_print_config(
  p_org uuid,
  p_width_mm integer,
  p_header text,
  p_footer text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_header text := btrim(p_header);
  v_footer text := btrim(p_footer);
begin
  v_member := public._caller_membership(p_org);
  if not exists (
    select 1
      from public.memberships m
      join auth.users u on u.id = m.user_id
     where m.id = v_member
       and m.role in ('owner', 'manager')
       and not public.is_staff_email(u.email)
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_width_mm is null or p_width_mm not in (58, 80)
     or v_header is null or v_footer is null
     or char_length(v_header) > 60 or char_length(v_footer) > 120
     or v_header ~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]'
     or v_footer ~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.print_settings (org_id, width_mm, header, footer, updated_at)
  values (p_org, p_width_mm, v_header, v_footer, now())
  on conflict (org_id) do update
    set width_mm = excluded.width_mm,
        header = excluded.header,
        footer = excluded.footer,
        updated_at = excluded.updated_at;

  return jsonb_build_object('width_mm', p_width_mm, 'header', v_header, 'footer', v_footer);
end;
$$;

revoke all on function public.set_print_config(uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.set_print_config(uuid, integer, text, text) to authenticated, service_role;
