-- Bloque 3A, Tarea 3: cuentas (`orders`), sus líneas (`order_items`) y las opciones
-- elegidas (`order_item_modifiers`), con las funciones `open_order`, `cancel_order`
-- (cuentas sin líneas enviadas) y `close_shift`.
--
-- Reglas (especificación del Bloque 3A, secciones 1 y 2; mismas que 0010 y 0015):
--   * Toda tabla lleva `org_id`, RLS y privilegios mínimos explícitos. Los clientes
--     SOLO LEEN (miembros activos del negocio); toda escritura pasa por funciones
--     `security definer` que identifican a quien llama por `auth.uid()` y comprueban
--     el permiso fino (`order.manage`, `shift.manage`).
--   * Las referencias entre tablas son claves foráneas COMPUESTAS con `org_id`.
--   * El historial no se pierde: las claves hacia mesas, turnos, sucursales,
--     membresías, productos y opciones NO llevan `on delete cascade` (se desactiva,
--     no se borra). Borrar el NEGOCIO entero sí arrastra todo: la comprobación de
--     estas claves se hace al final de la sentencia y las filas hijas (`orders`,
--     `order_items`, ...) cuelgan también de `orgs` en cascada. Las líneas cuelgan de
--     su cuenta y las opciones de su línea con cascada para que esa cascada no
--     dependa del orden en que se borren.
--   * NO hay índice único de una cuenta abierta por mesa: esa regla vive en
--     `open_order`, para que dividir cuentas pueda crear cuentas hermanas en la misma
--     mesa más adelante (`split_from_order_id`).
--
-- Inmutabilidad (disparadores `security definer`; también para `service_role`):
--   * Cuenta `cancelled` o `closed`: no se modifica ni se borra; sus líneas y opciones
--     tampoco (no se insertan, editan ni borran). Una cuenta nace `open`, versión 1,
--     en un turno abierto de su misma sucursal.
--   * Línea: el producto, las copias (`name_snapshot`, `base_price_cents`,
--     `tax_rate_bps`, `tax_kind`) y `added_by` nunca cambian. Mientras no está enviada
--     se edita y se borra. Las transiciones controladas son DOS, ambas con el resto de
--     las columnas intactas:
--       - envío: `sent_at`/`round` pasan de nulos a un valor (juntos, una sola vez);
--         lo hará `send_to_kitchen` (Tarea 5);
--       - anulación: `status` 'active' -> 'void' con `voided_by`, `void_reason` y
--         `voided_at` (y `authorized_by` si hubo autorización); lo hará `void_item`
--         (Tarea 6). Una línea anulada es definitiva.
--     Los disparadores se deciden solo por las columnas que cambian (viejo vs nuevo):
--     no usan ninguna variable de sesión, así que nada que un cliente pueda fijar
--     abre una puerta. Los clientes ni siquiera tienen privilegio de escritura.
--   * Opción: copia pura. Se inserta solo en una línea activa, sin enviar, de una
--     cuenta abierta; no se actualiza nunca; se borra solo con su línea sin enviar.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.orders (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  branch_id           uuid not null,
  shift_id            uuid not null,
  kind                text not null check (kind in ('dine_in', 'takeout')),
  table_id            uuid,
  takeout_number      integer check (takeout_number > 0),
  customer_name       text
    check (customer_name is null
           or (customer_name = btrim(customer_name) and length(customer_name) between 1 and 120)),
  -- Reservado para el módulo de clientes (aún no existe la tabla).
  customer_id         uuid,
  split_from_order_id uuid,
  status              text not null default 'open' check (status in ('open', 'cancelled', 'closed')),
  version             integer not null default 1 check (version >= 1),
  subtotal_cents      integer not null default 0 check (subtotal_cents >= 0),
  tax_cents           integer not null default 0 check (tax_cents >= 0),
  total_cents         integer not null default 0 check (total_cents >= 0),
  opened_by           uuid not null,
  opened_at           timestamptz not null default clock_timestamp(),
  closed_at           timestamptz,
  cancelled_by        uuid,
  cancelled_at        timestamptz,
  cancel_reason       text
    check (cancel_reason is null
           or (cancel_reason = btrim(cancel_reason) and length(cancel_reason) between 1 and 200)),
  authorized_by       uuid,
  unique (org_id, id),
  foreign key (org_id, branch_id)    references public.branches (org_id, id),
  foreign key (org_id, shift_id)     references public.shifts (org_id, id),
  foreign key (org_id, table_id)     references public.dining_tables (org_id, id),
  foreign key (org_id, opened_by)    references public.memberships (org_id, id),
  foreign key (org_id, cancelled_by) references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  foreign key (org_id, split_from_order_id) references public.orders (org_id, id),
  -- Mesa: lleva mesa y no número; para llevar: lleva número y no mesa.
  constraint orders_kind_ck check (
    (kind = 'dine_in' and table_id is not null and takeout_number is null)
    or
    (kind = 'takeout' and takeout_number is not null and table_id is null)
  ),
  -- Cada estado lleva exactamente sus datos.
  constraint orders_status_ck check (
    (status = 'open'
      and closed_at is null and cancelled_by is null and cancelled_at is null
      and cancel_reason is null)
    or
    (status = 'cancelled'
      and closed_at is null and cancelled_by is not null and cancelled_at is not null
      and cancel_reason is not null)
    or
    (status = 'closed'
      and closed_at is not null and cancelled_by is null and cancelled_at is null
      and cancel_reason is null)
  )
);

-- Número para llevar único dentro del turno (también ante aperturas simultáneas).
create unique index orders_shift_takeout_number_idx
  on public.orders (shift_id, takeout_number) where takeout_number is not null;
create index orders_org_shift_status_idx on public.orders (org_id, shift_id, status);
create index orders_org_table_idx on public.orders (org_id, table_id) where table_id is not null;
create index orders_org_branch_status_idx on public.orders (org_id, branch_id, status);

create table public.order_items (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.orgs (id) on delete cascade,
  order_id          uuid not null,
  product_id        uuid not null,
  -- Copias del producto al agregar la línea (nunca cambian).
  name_snapshot     text not null
    check (name_snapshot = btrim(name_snapshot) and length(name_snapshot) between 1 and 120),
  base_price_cents  integer not null check (base_price_cents >= 0),
  tax_rate_bps      integer not null check (tax_rate_bps >= 0),
  tax_kind          text not null check (tax_kind in ('rate', 'exempt')),
  qty               integer not null check (qty >= 1),
  note              text
    check (note is null or (note = btrim(note) and length(note) between 1 and 200)),
  status            text not null default 'active' check (status in ('active', 'void')),
  round             integer check (round >= 1),
  sent_at           timestamptz,
  added_by          uuid not null,
  line_total_cents  integer not null check (line_total_cents >= 0),
  tax_cents         integer not null check (tax_cents >= 0),
  voided_by         uuid,
  void_reason       text
    check (void_reason is null
           or (void_reason = btrim(void_reason) and length(void_reason) between 1 and 200)),
  authorized_by     uuid,
  voided_at         timestamptz,
  created_at        timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, order_id)    references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, product_id)  references public.products (org_id, id) on delete restrict,
  foreign key (org_id, added_by)    references public.memberships (org_id, id),
  foreign key (org_id, voided_by)   references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  -- Ronda y hora de envío van juntas.
  constraint order_items_sent_ck check ((round is null) = (sent_at is null)),
  -- Activa: sin datos de anulación; anulada: con quién, por qué y cuándo.
  constraint order_items_void_ck check (
    (status = 'active'
      and voided_by is null and void_reason is null and voided_at is null
      and authorized_by is null)
    or
    (status = 'void'
      and voided_by is not null and void_reason is not null and voided_at is not null)
  )
);
create index order_items_org_order_idx on public.order_items (org_id, order_id, created_at);
create index order_items_org_product_idx on public.order_items (org_id, product_id);

create table public.order_item_modifiers (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  item_id               uuid not null,
  modifier_id           uuid not null,
  name_snapshot         text not null
    check (name_snapshot = btrim(name_snapshot) and length(name_snapshot) between 1 and 120),
  section_name_snapshot text
    check (section_name_snapshot is null
           or (section_name_snapshot = btrim(section_name_snapshot)
               and length(section_name_snapshot) between 1 and 120)),
  price_cents           integer not null check (price_cents >= 0),
  unique (org_id, id),
  foreign key (org_id, item_id)     references public.order_items (org_id, id) on delete cascade,
  foreign key (org_id, modifier_id) references public.modifiers (org_id, id) on delete restrict
);
create index order_item_modifiers_org_item_idx on public.order_item_modifiers (org_id, item_id);
create index order_item_modifiers_org_modifier_idx on public.order_item_modifiers (org_id, modifier_id);

-- ---------------------------------------------------------------------------
-- Disparadores de inmutabilidad
-- ---------------------------------------------------------------------------

-- Funciones de disparador: `security definer` (leen `orgs`, `shifts`, `orders`...) con
-- search_path vacío. Nadie las ejecuta por la API (0002 las deja sin `execute`).
-- Borrar una fila solo se permite cuando el negocio ya no existe en `orgs` (cascada
-- de `orgs`: dentro de ella la fila de `orgs` ya es invisible) o, en líneas y
-- opciones, en los casos descritos arriba.

create function public.orders_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_branch uuid;
  v_table_branch uuid;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'open' or new.version <> 1 then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- `for share`: un cierre de turno concurrente espera a este insert (o al revés).
    select s.status, s.branch_id into v_status, v_branch
      from public.shifts s
     where s.org_id = new.org_id and s.id = new.shift_id
       for share;
    if found then
      if v_status <> 'open' then
        raise exception 'no_open_shift' using errcode = 'P0001';
      end if;
      if v_branch <> new.branch_id then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    end if;  -- turno inexistente: lo rechaza la clave foránea
    if new.table_id is not null then
      select t.branch_id into v_table_branch
        from public.dining_tables t
       where t.org_id = new.org_id and t.id = new.table_id;
      if found and v_table_branch <> new.branch_id then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  if old.status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.shift_id <> old.shift_id
     or new.kind <> old.kind
     or new.table_id is distinct from old.table_id
     or new.takeout_number is distinct from old.takeout_number
     or new.split_from_order_id is distinct from old.split_from_order_id
     or new.opened_by <> old.opened_by
     or new.opened_at <> old.opened_at
     or new.version < old.version then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger orders_guard
  before insert or update or delete on public.orders
  for each row execute function public.orders_guard();

create function public.order_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_status text;
  v_sending boolean;
  v_voiding boolean;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    select o.status into v_order_status
      from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
    -- Solo una línea activa y sin enviar de una cuenta abierta se borra.
    if v_order_status is distinct from 'open' or old.status <> 'active' or old.sent_at is not null then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select o.status into v_order_status
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id
       for share;
    -- Cuenta inexistente: la rechaza la clave foránea.
    if found then
      if v_order_status <> 'open'
         or new.status <> 'active' or new.sent_at is not null or new.round is not null then
        raise exception 'conflict' using errcode = 'P0001';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  select o.status into v_order_status
    from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
  if v_order_status is distinct from 'open' or old.status = 'void' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Identidad y copias: nunca cambian.
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.order_id <> old.order_id
     or new.product_id <> old.product_id
     or new.name_snapshot <> old.name_snapshot
     or new.base_price_cents <> old.base_price_cents
     or new.tax_rate_bps <> old.tax_rate_bps
     or new.tax_kind <> old.tax_kind
     or new.added_by <> old.added_by
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  v_sending := old.sent_at is null and new.sent_at is not null;
  v_voiding := new.status = 'void';
  -- Ronda y hora: una sola vez, nunca cambian después.
  if (old.sent_at is not null or not v_sending)
     and (new.sent_at is distinct from old.sent_at or new.round is distinct from old.round) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Enviar o anular no toca el contenido; una línea ya enviada tampoco se edita.
  if (v_sending or v_voiding or old.sent_at is not null)
     and (new.qty <> old.qty
          or new.note is distinct from old.note
          or new.line_total_cents <> old.line_total_cents
          or new.tax_cents <> old.tax_cents) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_sending and v_voiding then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  -- Sin anular, los datos de anulación no cambian (los exige o prohíbe el check).
  return new;
end;
$$;

create trigger order_items_guard
  before insert or update or delete on public.order_items
  for each row execute function public.order_items_guard();

create function public.order_item_modifiers_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item_status text;
  v_item_sent timestamptz;
  v_order_status text;
  v_found boolean;
begin
  if tg_op = 'UPDATE' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if tg_op = 'DELETE' and not exists (select 1 from public.orgs o where o.id = old.org_id) then
    return old;
  end if;

  select i.status, i.sent_at, o.status into v_item_status, v_item_sent, v_order_status
    from public.order_items i
    join public.orders o on o.org_id = i.org_id and o.id = i.order_id
   where i.org_id = coalesce(new.org_id, old.org_id)
     and i.id = coalesce(new.item_id, old.item_id);
  v_found := found;

  if tg_op = 'INSERT' then
    -- Línea inexistente: la rechaza la clave foránea.
    if v_found and (v_order_status <> 'open' or v_item_status <> 'active' or v_item_sent is not null) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- DELETE. Sin la línea es el borrado en cascada de una línea sin enviar (su propio
  -- disparador ya lo autorizó); con ella, solo si sigue siendo editable.
  if v_found and (v_order_status <> 'open' or v_item_status <> 'active' or v_item_sent is not null) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return old;
end;
$$;

create trigger order_item_modifiers_guard
  before insert or update or delete on public.order_item_modifiers
  for each row execute function public.order_item_modifiers_guard();

-- ---------------------------------------------------------------------------
-- Privilegios (mínimos y explícitos): los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.orders, public.order_items, public.order_item_modifiers
  from public, anon, authenticated;
grant all on table public.orders, public.order_items, public.order_item_modifiers to service_role;

grant select on public.orders, public.order_items, public.order_item_modifiers to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_item_modifiers enable row level security;

create policy orders_select on public.orders
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy order_items_select on public.order_items
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy order_item_modifiers_select on public.order_item_modifiers
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Errores (message exacto): forbidden (42501), invalid, no_open_shift, not_found,
-- stale, conflict, open_orders (P0001). Orden de bloqueo en todo el bloque: PRIMERO
-- el turno, DESPUÉS la cuenta (evita interbloqueos).

-- Abre una cuenta de mesa o para llevar en el turno abierto de la sucursal.
-- Devuelve {order_id, version, table_id, takeout_number, existing}.
create function public.open_order(
  p_org uuid,
  p_branch uuid,
  p_kind text,
  p_table uuid,
  p_customer_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_name text := nullif(btrim(p_customer_name), '');
  v_shift uuid;
  v_active boolean;
  v_id uuid;
  v_version integer;
  v_number integer;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_kind is null or p_kind not in ('dine_in', 'takeout')
     or (p_kind = 'dine_in' and p_table is null)
     or (p_kind = 'takeout' and p_table is not null)
     or length(v_name) > 120 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado del turno: serializa las aperturas de la sucursal (misma mesa y números
  -- para llevar) y espera/descarta a un cierre de turno concurrente. Con el turno
  -- bloqueado, el estado que se lee ya es definitivo para esta transacción.
  select s.id into v_shift
    from public.shifts s
   where s.org_id = p_org and s.branch_id = p_branch and s.status = 'open'
     for update;
  if not found then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;

  if p_kind = 'dine_in' then
    select t.active into v_active
      from public.dining_tables t
     where t.org_id = p_org and t.branch_id = p_branch and t.id = p_table;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
    if not v_active then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    select o.id, o.version into v_id, v_version
      from public.orders o
     where o.org_id = p_org and o.table_id = p_table and o.status = 'open'
     order by o.opened_at
     limit 1;
    if found then
      return jsonb_build_object(
        'order_id', v_id, 'version', v_version, 'table_id', p_table,
        'takeout_number', null, 'existing', true
      );
    end if;
  else
    select coalesce(max(o.takeout_number), 0) + 1 into v_number
      from public.orders o
     where o.org_id = p_org and o.shift_id = v_shift;
  end if;

  insert into public.orders (org_id, branch_id, shift_id, kind, table_id, takeout_number,
                             customer_name, opened_by)
  values (p_org, p_branch, v_shift, p_kind, p_table, v_number, v_name, v_member)
  returning id into v_id;

  return jsonb_build_object(
    'order_id', v_id, 'version', 1, 'table_id', p_table,
    'takeout_number', v_number, 'existing', false
  );
end;
$$;

-- Cancela una cuenta abierta SIN líneas enviadas. Con alguna línea enviada responde
-- `conflict`: la rama autorizada (anular las líneas con comprobante de PIN o
-- `sale.cancel`) la completa la Tarea 6 sin cambiar esta firma. Las líneas sin enviar
-- se dejan como están (la cuenta cancelada queda congelada con ellas).
-- `p_authorization` aún no se usa. Devuelve {order_id, version, status}.
create function public.cancel_order(
  p_org uuid,
  p_order uuid,
  p_expected_version integer,
  p_reason text,
  p_authorization uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_reason text := btrim(p_reason);
  v_status text;
  v_version integer;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or v_reason is null or length(v_reason) not between 1 and 200 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version into v_status, v_version
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order and i.sent_at is not null
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  update public.orders
     set status = 'cancelled',
         cancelled_by = v_member,
         cancelled_at = clock_timestamp(),
         cancel_reason = v_reason,
         version = v_version + 1
   where org_id = p_org and id = p_order;

  return jsonb_build_object('order_id', p_order, 'version', v_version + 1, 'status', 'cancelled');
end;
$$;

-- Cierra un turno ABIERTO si no quedan cuentas abiertas: esperado = fondo + entradas
-- − salidas (en 3B se sumarán los cobros en efectivo); guarda lo contado y la
-- diferencia. Devuelve {shift_id, expected_cash_cents, counted_cash_cents,
-- difference_cents}.
create function public.close_shift(
  p_org uuid,
  p_shift uuid,
  p_counted_cash_cents integer,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_note text := nullif(btrim(p_note), '');
  v_status text;
  v_opening integer;
  v_movements bigint;
  v_expected integer;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_counted_cash_cents is null or p_counted_cash_cents < 0 or length(v_note) > 500 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado exclusivo del turno: `open_order`, `add_cash_movement` y los disparadores
  -- de inserción lo toman antes de escribir, así que nada nuevo se cuela mientras se
  -- cierra y, tras esperar, ven el turno ya cerrado.
  select s.status, s.opening_cash_cents into v_status, v_opening
    from public.shifts s
   where s.org_id = p_org and s.id = p_shift
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.orders o
     where o.org_id = p_org and o.shift_id = p_shift and o.status = 'open'
  ) then
    raise exception 'open_orders' using errcode = 'P0001';
  end if;

  select coalesce(sum(case m.kind when 'in' then m.amount_cents else -m.amount_cents end), 0)
    into v_movements
    from public.cash_movements m
   where m.org_id = p_org and m.shift_id = p_shift;
  v_expected := v_opening + v_movements;

  update public.shifts
     set status = 'closed',
         closed_by = v_member,
         closed_at = clock_timestamp(),
         expected_cash_cents = v_expected,
         counted_cash_cents = p_counted_cash_cents,
         difference_cents = p_counted_cash_cents - v_expected,
         note = v_note
   where org_id = p_org and id = p_shift;

  return jsonb_build_object(
    'shift_id', p_shift,
    'expected_cash_cents', v_expected,
    'counted_cash_cents', p_counted_cash_cents,
    'difference_cents', p_counted_cash_cents - v_expected
  );
end;
$$;

revoke all on function public.open_order(uuid, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function public.cancel_order(uuid, uuid, integer, text, uuid) from public, anon, authenticated;
revoke all on function public.close_shift(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.open_order(uuid, uuid, text, uuid, text) to authenticated;
grant execute on function public.cancel_order(uuid, uuid, integer, text, uuid) to authenticated;
grant execute on function public.close_shift(uuid, uuid, integer, text) to authenticated;
