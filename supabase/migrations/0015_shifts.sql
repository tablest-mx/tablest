-- Bloque 3A, Tarea 2: turnos de caja (`shifts`) y movimientos de efectivo
-- (`cash_movements`), con las funciones `open_shift` y `add_cash_movement`.
--
-- Reglas (especificación del Bloque 3A, secciones 1 y 2; mismas que 0001 y 0010):
--   * Toda tabla lleva `org_id` y `branch_id`, RLS y privilegios mínimos explícitos
--     (0002 dejó cerrados los privilegios por defecto).
--   * Los clientes SOLO LEEN (miembros activos del negocio). Ningún cliente tiene
--     privilegio de insertar, actualizar ni borrar: toda escritura pasa por funciones
--     `security definer` que identifican a quien llama por `auth.uid()` y comprueban
--     el permiso fino `shift.manage`.
--   * Las referencias entre tablas son claves foráneas COMPUESTAS que incluyen
--     `org_id`: una fila nunca puede apuntar a una sucursal, membresía o turno de
--     otro negocio.
--   * Registro financiero: un turno cerrado y los movimientos de efectivo no se
--     modifican ni se borran (disparadores; también para `service_role`). La única
--     excepción es borrar el NEGOCIO entero, cuya cascada sí debe poder arrastrarlos.
--     Por la misma razón, la sucursal y la membresía que aparecen en un turno no se
--     pueden borrar mientras el negocio exista (sin `on delete cascade` hacia
--     `branches` ni `memberships`): el historial de caja no se pierde por quitar un
--     empleado o una sucursal; se desactivan.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.shifts (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  branch_id           uuid not null,
  opened_by           uuid not null,
  opened_at           timestamptz not null default clock_timestamp(),
  opening_cash_cents  integer not null check (opening_cash_cents >= 0),
  status              text not null default 'open' check (status in ('open', 'closed')),
  closed_by           uuid,
  closed_at           timestamptz,
  expected_cash_cents integer,
  counted_cash_cents  integer check (counted_cash_cents >= 0),
  difference_cents    integer,
  note                text check (note is null or length(note) <= 500),
  unique (org_id, id),
  -- Sin `on delete cascade` hacia sucursal y membresías (ver arriba): borrar el
  -- negocio sí las arrastra porque `shifts` cuelga también de `orgs` en cascada y
  -- la comprobación de estas claves se hace al final de la sentencia.
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, opened_by) references public.memberships (org_id, id),
  foreign key (org_id, closed_by) references public.memberships (org_id, id),
  -- Un turno abierto no lleva datos de cierre; uno cerrado los lleva todos.
  constraint shifts_open_closed_ck check (
    (status = 'open'
      and closed_by is null and closed_at is null
      and expected_cash_cents is null and counted_cash_cents is null
      and difference_cents is null)
    or
    (status = 'closed'
      and closed_by is not null and closed_at is not null
      and expected_cash_cents is not null and counted_cash_cents is not null
      and difference_cents is not null)
  )
);

-- Un solo turno abierto por sucursal (también ante dos aperturas simultáneas).
create unique index shifts_one_open_per_branch_idx
  on public.shifts (org_id, branch_id) where status = 'open';
create index shifts_org_branch_opened_idx
  on public.shifts (org_id, branch_id, opened_at desc);

create table public.cash_movements (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  branch_id     uuid not null,
  shift_id      uuid not null,
  kind          text not null check (kind in ('in', 'out')),
  amount_cents  integer not null check (amount_cents > 0),
  reason        text not null
    check (reason = btrim(reason) and length(reason) between 1 and 200),
  created_by    uuid not null,
  created_at    timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, shift_id) references public.shifts (org_id, id),
  foreign key (org_id, created_by) references public.memberships (org_id, id)
);
create index cash_movements_org_shift_idx on public.cash_movements (org_id, shift_id, created_at);

-- ---------------------------------------------------------------------------
-- Disparadores de inmutabilidad
-- ---------------------------------------------------------------------------

-- Los disparadores son `security definer` (leen `orgs`, `shifts`) con search_path
-- vacío. Nadie ejecuta una función de disparador por la API: no se les concede
-- `execute` (0002 ya las deja cerradas).

-- Un movimiento solo se crea con el turno ABIERTO y de su misma sucursal; no se edita
-- ni se borra. El borrado solo se permite cuando el negocio ya no existe (cascada de
-- `orgs`): dentro de esa cascada la fila de `orgs` ya es invisible.
create function public.cash_movements_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_branch uuid;
begin
  if tg_op = 'INSERT' then
    -- `for share`: un cierre de turno concurrente espera a este insert (o al revés).
    select s.status, s.branch_id into v_status, v_branch
      from public.shifts s
     where s.org_id = new.org_id and s.id = new.shift_id
       for share;
    if v_status is distinct from 'open' then
      raise exception 'no_open_shift' using errcode = 'P0001';
    end if;
    if v_branch is distinct from new.branch_id then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger cash_movements_guard
  before insert or update or delete on public.cash_movements
  for each row execute function public.cash_movements_guard();

-- Un turno cerrado no se modifica, no se reabre ni se borra. Un turno abierto solo
-- cambia al cerrarlo: quién lo abrió, cuándo, con qué fondo y de qué sucursal son
-- fijos. Borrar un turno solo se permite cuando el negocio ya no existe.
create function public.shifts_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if old.status = 'closed' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.opened_by <> old.opened_by
     or new.opened_at <> old.opened_at
     or new.opening_cash_cents <> old.opening_cash_cents then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger shifts_guard
  before update or delete on public.shifts
  for each row execute function public.shifts_guard();

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos): los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.shifts, public.cash_movements from public, anon, authenticated;
grant all on table public.shifts, public.cash_movements to service_role;

grant select on public.shifts, public.cash_movements to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.shifts enable row level security;
alter table public.cash_movements enable row level security;

create policy shifts_select on public.shifts
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy cash_movements_select on public.cash_movements
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Ayudantes internos (NO ejecutables por la API)
-- ---------------------------------------------------------------------------

-- Membresía ACTIVA de quien llama (`auth.uid()`) en `p_org`; `forbidden` si no la
-- tiene (incluye negocios ajenos o inexistentes y sesiones sin usuario). Las
-- funciones públicas de este bloque la usan para saber quién actúa.
-- Sin `execute` para anon ni authenticated: solo la llaman funciones `security
-- definer` (que corren como su dueño, `postgres`) y el servidor.
create function public._caller_membership(p_org uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select m.id into v_id
    from public.memberships m
   where m.user_id = (select auth.uid())
     and m.org_id = p_org
     and m.active;
  if v_id is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return v_id;
end;
$$;

-- La sucursal debe pertenecer al negocio indicado; `forbidden` si no (o no existe).
create function public._assert_branch_in_org(p_org uuid, p_branch uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_branch is null or not exists (
    select 1 from public.branches b where b.org_id = p_org and b.id = p_branch
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public._caller_membership(uuid)            from public, anon, authenticated;
revoke all on function public._assert_branch_in_org(uuid, uuid)   from public, anon, authenticated;
grant execute on function public._caller_membership(uuid)          to service_role;
grant execute on function public._assert_branch_in_org(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Errores (message exacto): forbidden (42501), invalid, shift_already_open,
-- no_open_shift, not_found (P0001).

-- Abre el turno de una sucursal con el fondo inicial. Devuelve {shift_id}.
create function public.open_shift(p_org uuid, p_branch uuid, p_opening_cash_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_id uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_opening_cash_cents is null or p_opening_cash_cents < 0 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.shifts s
     where s.org_id = p_org and s.branch_id = p_branch and s.status = 'open'
  ) then
    raise exception 'shift_already_open' using errcode = 'P0001';
  end if;

  begin
    insert into public.shifts (org_id, branch_id, opened_by, opening_cash_cents)
    values (p_org, p_branch, v_member, p_opening_cash_cents)
    returning id into v_id;
  exception when unique_violation then
    -- Otra apertura ganó la carrera (índice único parcial).
    raise exception 'shift_already_open' using errcode = 'P0001';
  end;

  return jsonb_build_object('shift_id', v_id);
end;
$$;

-- Registra una entrada o salida de efectivo en un turno ABIERTO. Devuelve
-- {movement_id}.
create function public.add_cash_movement(
  p_org uuid,
  p_shift uuid,
  p_kind text,
  p_amount_cents integer,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_reason text := btrim(p_reason);
  v_branch uuid;
  v_status text;
  v_id uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('in', 'out')
     or p_amount_cents is null or p_amount_cents <= 0
     or v_reason is null or length(v_reason) not between 1 and 200 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado de fila: un cierre de turno concurrente espera a este movimiento.
  select s.branch_id, s.status into v_branch, v_status
    from public.shifts s
   where s.org_id = p_org and s.id = p_shift
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;

  insert into public.cash_movements (org_id, branch_id, shift_id, kind, amount_cents, reason, created_by)
  values (p_org, v_branch, p_shift, p_kind, p_amount_cents, v_reason, v_member)
  returning id into v_id;

  return jsonb_build_object('movement_id', v_id);
end;
$$;

revoke all on function public.open_shift(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.add_cash_movement(uuid, uuid, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.open_shift(uuid, uuid, integer) to authenticated;
grant execute on function public.add_cash_movement(uuid, uuid, text, integer, text) to authenticated;
