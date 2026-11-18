-- Impresión, Tarea 1: configuración de impresión por negocio (`print_settings`).
--
-- Una fila por negocio (como `tip_settings`, 0023): ancho del papel (58 u 80 mm),
-- encabezado (≤ 60) y pie (≤ 120) del ticket. Sin fila, la app usa 80 mm, el nombre del
-- negocio como encabezado y pie vacío (`getPrintConfig`, src/lib/print/config.ts).
--
-- Reglas:
--   * RLS de lectura por `auth_org_ids()`: todo miembro activo del negocio la lee (todas
--     las cajas imprimen). `revoke all` y solo `grant select` a `authenticated`.
--   * Escritura SOLO por `set_print_config` (`security definer`, `search_path = ''`):
--     membresía activa de quien llama (`_caller_membership`) con rol dueño o gerente.
--   * Checks en la tabla (valen también para `service_role`): ancho 58|80, largos en
--     caracteres y sin caracteres de control, de ancho cero ni de dirección de texto
--     (misma lista que 0038; se imprimen en papel y se ven en pantalla).
--   * Guardia: la fila no cambia de negocio.

create table public.print_settings (
  org_id     uuid primary key references public.orgs (id) on delete cascade,
  width_mm   smallint not null default 80 check (width_mm in (58, 80)),
  header     text not null default ''
    check (char_length(header) <= 60 and header !~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]'),
  footer     text not null default ''
    check (char_length(footer) <= 120 and footer !~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]'),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Guardia (vale para service_role)
-- ---------------------------------------------------------------------------

create function public.print_settings_guard()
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

create trigger print_settings_guard
  before update on public.print_settings
  for each row execute function public.print_settings_guard();

revoke all on function public.print_settings_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.print_settings from public, anon, authenticated;
grant all on table public.print_settings to service_role;
grant select on public.print_settings to authenticated;

alter table public.print_settings enable row level security;

create policy print_settings_select on public.print_settings
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Función pública
-- ---------------------------------------------------------------------------

-- Guarda (inserta o reemplaza) la configuración del negocio. Recorta espacios al borde
-- de encabezado y pie. Errores (message exacto): forbidden (42501) si quien llama no es
-- dueño o gerente ACTIVO de `p_org`; invalid (P0001) si algún valor no cabe.
-- Devuelve {width_mm, header, footer}.
create function public.set_print_config(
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
    select 1 from public.memberships m
     where m.id = v_member and m.role in ('owner', 'manager')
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
