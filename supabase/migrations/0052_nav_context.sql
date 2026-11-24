-- Navegación (ajustes): el shell (menú lateral, barra superior, tablero) hacía ~13 consultas por
-- petición: negocios, membresías, 9 llamadas a `has_permission`, modalidad de cocina y perfil del
-- negocio (dos lecturas). `nav_context` devuelve TODO eso en una sola consulta, un renglón por
-- cada membresía ACTIVA de quien llama:
--
--   org_id, org_name      el negocio (orden: fecha de alta, como la lista de negocios)
--   role, display_name    su puesto y su nombre en ESE negocio
--   permissions           las llaves pedidas en `p_keys` que su puesto tiene en ESE negocio
--                         (misma regla que `has_permission`: membresía activa + role_permissions)
--   kitchen_mode          `kitchen_settings.mode` o null sin fila (la app aplica su valor por omisión)
--   brand_name, logo_*    `business_profile` (null sin fila); el logo lo firma la app con la sesión
--
-- `security definer` con `search_path = ''` (como `has_permission`): todo se acota a
-- `auth.uid()` y a membresías activas, así que no devuelve nada que el RLS de esas tablas no deje
-- leer ya a quien llama (`auth_org_ids()`); nunca un negocio ajeno. Solo `authenticated` la ejecuta.
-- Sin tablas nuevas (no hay llaves foráneas que agregar).
create function public.nav_context(p_keys text[])
returns table (
  org_id         uuid,
  org_name       text,
  role           public.member_role,
  display_name   text,
  permissions    text[],
  kitchen_mode   text,
  brand_name     text,
  logo_path      text,
  logo_mono_path text
)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id,
         o.name,
         m.role,
         m.display_name,
         array(
           select rp.permission_key
             from public.role_permissions rp
            where rp.org_id = m.org_id
              and rp.role = m.role
              and rp.permission_key = any (coalesce(p_keys, '{}'::text[]))
            order by rp.permission_key
         ),
         ks.mode,
         bp.display_name,
         bp.logo_path,
         bp.logo_mono_path
    from public.memberships m
    join public.orgs o on o.id = m.org_id
    left join public.kitchen_settings ks on ks.org_id = m.org_id
    left join public.business_profile bp on bp.org_id = m.org_id
   where m.user_id = (select auth.uid())
     and m.active
   order by o.created_at, o.id
$$;

revoke all on function public.nav_context(text[]) from public, anon, authenticated;
grant execute on function public.nav_context(text[]) to authenticated;
