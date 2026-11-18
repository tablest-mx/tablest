-- Pantalla de cocina, Tarea 1 (parte 1 de 2): valor `cook` en `member_role`, permiso
-- `kitchen.manage` y modalidad de cocina por negocio (`kitchen_settings`).
--
-- `alter type ... add value` no puede usarse en la misma transacción en que se agrega: este
-- archivo SOLO lo agrega. Todo lo que nombra `cook` (siembra de permisos del puesto, relleno,
-- entrada con PIN) va en la 0042, que corre en otra transacción.
--
-- Modalidad (`kitchen_settings.mode`):
--   * `printer` (por omisión, también sin fila): la cocina solo tiene impresora; al enviar o
--     cobrar se imprime la comanda como hasta hoy y no hay estados ni pantalla.
--   * `screen`: la cocina tiene tablet; las rondas enviadas llegan a /cocina (0043) y la
--     comanda no se imprime sola (la reimpresión manual sigue).
--
-- Reglas (patrón de `print_settings`, 0039/0040):
--   * Una fila por negocio. RLS de lectura por `auth_org_ids()`: todo miembro activo la lee
--     (caja, mesero y cocina deciden con ella). `revoke all` y solo `grant select`.
--   * Escritura SOLO por `set_kitchen_mode` (`security definer`, `search_path = ''`): dueño o
--     gerente ACTIVO con correo (no una cuenta interna de empleado con PIN).
--   * Check en la tabla (vale también para `service_role`) y guardia: la fila no cambia de negocio.

alter type public.member_role add value if not exists 'cook';

-- ---------------------------------------------------------------------------
-- Permiso de cocina
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('kitchen.manage');

-- `seed_role_permissions` (0034) ya da a dueño y gerente TODO permiso del catálogo (menos
-- `settings.manage` al gerente): los negocios nuevos reciben `kitchen.manage` para ambos sin
-- cambiarla aquí. El puesto `cook` se agrega a la siembra en la 0042.
-- Relleno de los negocios que ya existen (dueño y gerente): una sola vez, aquí.
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, 'kitchen.manage'
  from public.orgs o
 cross join (values ('owner'::public.member_role), ('manager'::public.member_role)) as g (role)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Modalidad por negocio
-- ---------------------------------------------------------------------------

create table public.kitchen_settings (
  org_id     uuid primary key references public.orgs (id) on delete cascade,
  mode       text not null default 'printer' check (mode in ('printer', 'screen')),
  updated_at timestamptz not null default now()
);

create function public.kitchen_settings_guard()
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

create trigger kitchen_settings_guard
  before update on public.kitchen_settings
  for each row execute function public.kitchen_settings_guard();

revoke all on function public.kitchen_settings_guard() from public, anon, authenticated;

revoke all on table public.kitchen_settings from public, anon, authenticated;
grant all on table public.kitchen_settings to service_role;
grant select on public.kitchen_settings to authenticated;

alter table public.kitchen_settings enable row level security;

create policy kitchen_settings_select on public.kitchen_settings
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- Guarda la modalidad del negocio (inserta o reemplaza). Errores (message exacto):
-- forbidden (42501) si quien llama no es dueño o gerente ACTIVO de `p_org` con correo;
-- invalid (P0001) si el modo no es exactamente 'printer' o 'screen'. Devuelve el modo.
create function public.set_kitchen_mode(p_org uuid, p_mode text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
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

  if p_mode is null or p_mode not in ('printer', 'screen') then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.kitchen_settings (org_id, mode, updated_at)
  values (p_org, p_mode, now())
  on conflict (org_id) do update
    set mode = excluded.mode,
        updated_at = excluded.updated_at;

  return p_mode;
end;
$$;

revoke all on function public.set_kitchen_mode(uuid, text) from public, anon, authenticated;
grant execute on function public.set_kitchen_mode(uuid, text) to authenticated, service_role;
