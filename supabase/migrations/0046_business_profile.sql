-- Personalización, Tarea 1: perfil del negocio (`business_profile`) y bucket de logos.
--
-- Una fila por negocio (como `print_settings`, 0039): nombre comercial opcional (sin él la app
-- usa el nombre del negocio) y las rutas del logo en dos versiones que genera el servidor:
-- color WebP (pantalla) y monocroma PNG 1 bit (ticket). Las rutas son RELATIVAS al bucket
-- `business-logos` y tienen la forma `<org_id>/<uuid>.webp` y `<org_id>/<uuid>.png`.
--
-- Reglas:
--   * RLS de lectura por `auth_org_ids()`: todo miembro activo la lee (la caja con PIN también:
--     muestra el logo y lo imprime). `revoke all` y solo `grant select` a `authenticated`.
--   * Escritura SOLO por `set_business_profile` (`security definer`, `search_path = ''`):
--     membresía activa de quien llama con rol dueño o gerente y cuenta de correo (no una
--     cuenta interna de empleado), igual que `set_print_config` de 0040.
--   * Checks en la tabla (valen también para `service_role`): nombre 1..60 caracteres sin
--     espacios al borde ni caracteres de control, de ancho cero o de dirección de texto (misma
--     lista que 0038/0039); rutas del propio negocio, con su extensión, y las dos o ninguna.
--   * Guardia: la fila no cambia de negocio.
--
-- Bucket `business-logos` (a diferencia de `catalog`, 0013, es PRIVADO): un logo solo lo lee
-- quien es miembro activo del negocio dueño de la carpeta `<org_id>/`. La app lo sirve con
-- URLs firmadas de corta duración creadas con la sesión del usuario (ver
-- src/lib/branding/service.ts), así que este RLS se aplica también al firmar. Ningún cliente
-- escribe: no hay políticas de insert/update/delete sobre storage.objects para este bucket
-- (RLS de storage.objects niega todo sin política); solo el servidor, con la clave de
-- servicio, sube y borra, y solo después de decodificar y reencodear la imagen.
-- Defensa en profundidad: el bucket limita a 2 MB y a image/webp e image/png (nunca SVG).

create table public.business_profile (
  org_id         uuid primary key references public.orgs (id) on delete cascade,
  display_name   text null
    check (display_name is null or (
      char_length(btrim(display_name)) between 1 and 60
      and display_name = btrim(display_name)
      and display_name !~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]')),
  logo_path      text null
    check (logo_path is null
      or logo_path ~ ('^' || org_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$')),
  logo_mono_path text null
    check (logo_mono_path is null
      or logo_mono_path ~ ('^' || org_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$')),
  updated_at     timestamptz not null default now(),
  constraint business_profile_logo_pair check ((logo_path is null) = (logo_mono_path is null))
);

-- ---------------------------------------------------------------------------
-- Guardia (vale para service_role)
-- ---------------------------------------------------------------------------

create function public.business_profile_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.org_id <> old.org_id then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger business_profile_guard
  before update on public.business_profile
  for each row execute function public.business_profile_guard();

revoke all on function public.business_profile_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.business_profile from public, anon, authenticated;
grant all on table public.business_profile to service_role;
grant select on public.business_profile to authenticated;

alter table public.business_profile enable row level security;

create policy business_profile_select on public.business_profile
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Función pública
-- ---------------------------------------------------------------------------

-- Reemplaza el perfil completo del negocio (inserta o actualiza). `p_display_name` null =
-- sin nombre comercial (la app usa el del negocio); se recorta y debe quedar en 1..60 sin
-- caracteres prohibidos. Las rutas van juntas (las dos o ninguna) y deben ser del propio
-- negocio: `<p_org>/<uuid>.webp` y `<p_org>/<uuid>.png` en minúsculas.
-- Bloquea la fila (`for update`) y devuelve los valores ANTERIORES: el servidor borra los
-- archivos que dejaron de usarse y detecta si otra escritura se le adelantó.
-- Errores (message exacto): forbidden (42501) si quien llama no es dueño o gerente ACTIVO de
-- `p_org` con cuenta de correo; invalid (P0001) si algún valor no vale.
-- Devuelve {display_name, logo_path, logo_mono_path, previous_display_name,
-- previous_logo_path, previous_logo_mono_path}.
create function public.set_business_profile(
  p_org uuid,
  p_display_name text,
  p_logo_path text,
  p_logo_mono_path text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_name text := btrim(p_display_name);
  v_prefix text := p_org::text || '/';
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_prev public.business_profile%rowtype;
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

  if (p_display_name is not null and (
        char_length(v_name) not between 1 and 60
        or v_name ~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]'))
     or ((p_logo_path is null) <> (p_logo_mono_path is null))
     or (p_logo_path is not null and (
        p_logo_path !~ ('^' || v_uuid || '/' || v_uuid || '\.webp$')
        or p_logo_mono_path !~ ('^' || v_uuid || '/' || v_uuid || '\.png$')
        or left(p_logo_path, char_length(v_prefix)) <> v_prefix
        or left(p_logo_mono_path, char_length(v_prefix)) <> v_prefix)) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select * into v_prev from public.business_profile where org_id = p_org for update;

  insert into public.business_profile (org_id, display_name, logo_path, logo_mono_path, updated_at)
  values (p_org, v_name, p_logo_path, p_logo_mono_path, now())
  on conflict (org_id) do update
    set display_name = excluded.display_name,
        logo_path = excluded.logo_path,
        logo_mono_path = excluded.logo_mono_path,
        updated_at = excluded.updated_at;

  return jsonb_build_object(
    'display_name', v_name,
    'logo_path', p_logo_path,
    'logo_mono_path', p_logo_mono_path,
    'previous_display_name', v_prev.display_name,
    'previous_logo_path', v_prev.logo_path,
    'previous_logo_mono_path', v_prev.logo_mono_path
  );
end;
$$;

revoke all on function public.set_business_profile(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.set_business_profile(uuid, text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Bucket y lectura en storage
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('business-logos', 'business-logos', false, 2097152, array['image/webp', 'image/png'])
on conflict (id) do nothing;

-- Lectura (descargar, listar, firmar URL) solo de la carpeta de un negocio donde la sesión
-- tiene membresía activa. Se compara como texto: un nombre de carpeta que no es uuid no
-- rompe la consulta, simplemente no coincide. Sin políticas de escritura a propósito.
create policy business_logos_member_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'business-logos'
    and (storage.foldername(name))[1] in (select o::text from public.auth_org_ids() as o)
  );
