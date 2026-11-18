-- Pantalla de cocina, Tarea 2: rondas de cocina (`kitchen_rounds`), su gancho al enviar o
-- cobrar, el cambio de estado versionado (`set_kitchen_round_status`) y el tablero de la
-- sucursal (`kitchen_board`).
--
-- Una fila por cuenta y ronda enviada, SOLO en modalidad `screen` (`kitchen_settings`, 0041).
-- Estados: new → preparing → ready, y deshacer un paso (ready → preparing → new).
--
-- Gancho: en lugar de reemplazar `send_to_kitchen` (0018) y `pay_order` (0031), que mueven
-- dinero, la fila la crea un disparador AFTER UPDATE de `order_items` cuando una línea pasa
-- de no enviada a enviada (`sent_at` de nulo a un valor). Es la ÚNICA forma en que una línea
-- se envía (el disparador `order_items_guard` solo permite esa transición, y una línea nunca
-- nace enviada), y es exactamente lo que hacen las dos funciones. Así:
--   * Las dos funciones quedan intactas (cuerpo, firma, grants, resultados y errores).
--   * La fila se crea en la MISMA transacción: si algo fallara, falla todo el envío o el
--     cobro (nada queda a medias); `on conflict do nothing` evita el único choque posible.
--   * En `printer` (o sin fila de modalidad) el disparador no escribe nada.
-- Las rondas enviadas en `printer` no tienen fila: si después se cambia a `screen` no
-- aparecen en la pantalla (ya salieron impresas).
--
-- Aislamiento: `org_id` con FK a `orgs`; FK compuestas (org_id, order_id) → orders,
-- (org_id, branch_id) → branches y (org_id, updated_by) → memberships; la guardia exige que
-- la sucursal sea la de la cuenta y que nada de eso cambie (vale también para el servidor).
-- Las membresías no son por sucursal: el tablero exige que la sucursal sea del negocio y
-- solo devuelve las rondas de esa sucursal.
--
-- Lectura por RLS: miembros activos con `kitchen.manage` (cocina, gerente, dueño) u
-- `order.manage` (cajero, mesero: ven el estado de cada ronda en la cuenta). Los clientes
-- no escriben la tabla: solo `set_kitchen_round_status`.

create table public.kitchen_rounds (
  order_id     uuid not null,
  round        integer not null check (round >= 1),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  branch_id    uuid not null,
  status       text not null default 'new' check (status in ('new', 'preparing', 'ready')),
  created_at   timestamptz not null default clock_timestamp(),
  preparing_at timestamptz,
  ready_at     timestamptz,
  updated_by   uuid,
  version      integer not null default 0 check (version >= 0),
  primary key (order_id, round),
  foreign key (org_id, order_id) references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, branch_id) references public.branches (org_id, id),
  foreign key (org_id, updated_by)
    references public.memberships (org_id, id) on delete set null (updated_by),
  -- Cada estado lleva exactamente sus horas.
  constraint kitchen_rounds_status_ck check (
    (status = 'new' and preparing_at is null and ready_at is null)
    or (status = 'preparing' and preparing_at is not null and ready_at is null)
    or (status = 'ready' and preparing_at is not null and ready_at is not null)
  )
);

create index kitchen_rounds_org_branch_idx on public.kitchen_rounds (org_id, branch_id);

-- ---------------------------------------------------------------------------
-- Guardia (vale para service_role)
-- ---------------------------------------------------------------------------

-- Al insertar: la sucursal es la de la cuenta (`invalid` si no). Si la cuenta no es de ese
-- negocio, la FK compuesta lo rechaza después (23503). Al cambiar: cuenta, ronda, negocio,
-- sucursal y hora de creación no cambian (`conflict`).
create function public.kitchen_rounds_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch uuid;
begin
  if tg_op = 'INSERT' then
    select o.branch_id into v_branch
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id;
    if found and v_branch <> new.branch_id then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if new.order_id <> old.order_id
     or new.round <> old.round
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger kitchen_rounds_guard
  before insert or update on public.kitchen_rounds
  for each row execute function public.kitchen_rounds_guard();

revoke all on function public.kitchen_rounds_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.kitchen_rounds from public, anon, authenticated;
grant all on table public.kitchen_rounds to service_role;
grant select on public.kitchen_rounds to authenticated;

alter table public.kitchen_rounds enable row level security;

create policy kitchen_rounds_select on public.kitchen_rounds
  for select to authenticated
  using (
    public.has_permission(org_id, 'kitchen.manage')
    or public.has_permission(org_id, 'order.manage')
  );

-- ---------------------------------------------------------------------------
-- Gancho: la ronda nace cuando una línea se envía (send_to_kitchen o pay_order)
-- ---------------------------------------------------------------------------

-- Una fila por línea enviada; todas las de un envío comparten cuenta y ronda, así que solo
-- la primera inserta (las demás chocan con la llave y no hacen nada). La hora de creación es
-- la hora de envío de la ronda.
create function public.kitchen_round_on_send()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.kitchen_settings k
     where k.org_id = new.org_id and k.mode = 'screen'
  ) then
    insert into public.kitchen_rounds (order_id, round, org_id, branch_id, created_at)
    select new.order_id, new.round, new.org_id, o.branch_id, new.sent_at
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id
    on conflict (order_id, round) do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.kitchen_round_on_send() from public, anon, authenticated;

create trigger order_items_kitchen_round
  after update of sent_at on public.order_items
  for each row
  when (old.sent_at is null and new.sent_at is not null)
  execute function public.kitchen_round_on_send();

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

-- Cambia el estado de una ronda. Transiciones: new → preparing → ready y deshacer un paso
-- (ready → preparing → new). Idempotente: pedir el estado que ya tiene devuelve el actual sin
-- escribir (también con una versión vieja: dos tablets que pulsan lo mismo no chocan). Si el
-- estado pedido es otro, la versión debe coincidir (`stale` si no: la otra tablet ganó).
-- Errores (message exacto): forbidden (42501) sin membresía activa o sin `kitchen.manage`;
-- invalid (P0001) entrada mal formada; not_found la ronda no existe en ese negocio; stale;
-- conflict salto no permitido o cuenta cancelada. Devuelve {status, version}.
create function public.set_kitchen_round_status(
  p_org uuid,
  p_order uuid,
  p_round integer,
  p_status text,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_row public.kitchen_rounds%rowtype;
  v_order_status text;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'kitchen.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_order is null or p_round is null or p_expected_version is null or p_expected_version < 0
     or p_status is null or p_status not in ('new', 'preparing', 'ready') then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.kitchen_rounds k
   where k.org_id = p_org and k.order_id = p_order and k.round = p_round
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  if v_row.status = p_status then
    return jsonb_build_object('status', v_row.status, 'version', v_row.version);
  end if;
  if v_row.version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select o.status into v_order_status
    from public.orders o where o.org_id = p_org and o.id = p_order;
  if v_order_status = 'cancelled' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if not ((v_row.status, p_status) in (('new', 'preparing'), ('preparing', 'ready'),
                                        ('ready', 'preparing'), ('preparing', 'new'))) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  update public.kitchen_rounds k
     set status = p_status,
         preparing_at = case
                          when p_status = 'new' then null
                          when v_row.status = 'new' then clock_timestamp()
                          else k.preparing_at
                        end,
         ready_at = case when p_status = 'ready' then clock_timestamp() else null end,
         updated_by = v_member,
         version = k.version + 1
   where k.org_id = p_org and k.order_id = p_order and k.round = p_round;

  return jsonb_build_object('status', p_status, 'version', v_row.version + 1);
end;
$$;

revoke all on function public.set_kitchen_round_status(uuid, uuid, integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.set_kitchen_round_status(uuid, uuid, integer, text, integer)
  to authenticated, service_role;

-- Tablero de cocina de una sucursal: las rondas de las cuentas del turno ABIERTO de esa
-- sucursal (sin turno abierto: arreglo vacío), menos las de cuentas canceladas y las que ya
-- no tienen ninguna línea activa (todas anuladas). Las cuentas cobradas sí aparecen.
-- Ordenadas por hora de envío (la más antigua primero), luego cuenta y ronda.
-- Cada elemento: {order_id, round, status, version, sent_at, preparing_at, ready_at, kind,
-- table_name, takeout_number, customer_name, order_status, lines: [{item_id, name, qty, note,
-- voided, modifiers: [{name, section_name}]}]}; las líneas en orden de creación y las
-- opciones en el orden de la comanda de `send_to_kitchen`. Sin precios.
-- Errores: forbidden (42501) sin membresía activa, sin `kitchen.manage` o si la sucursal no
-- es del negocio.
create function public.kitchen_board(p_org uuid, p_branch uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shift uuid;
  v_out jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'kitchen.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  select s.id into v_shift
    from public.shifts s
   where s.org_id = p_org and s.branch_id = p_branch and s.status = 'open'
   order by s.opened_at desc
   limit 1;
  if v_shift is null then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(c.card order by c.sent_at, c.order_id, c.round), '[]'::jsonb)
    into v_out
    from (
      select k.order_id, k.round, sent.sent_at,
             jsonb_build_object(
               'order_id', k.order_id,
               'round', k.round,
               'status', k.status,
               'version', k.version,
               'sent_at', sent.sent_at,
               'preparing_at', k.preparing_at,
               'ready_at', k.ready_at,
               'kind', o.kind,
               'table_name', t.name,
               'takeout_number', o.takeout_number,
               'customer_name', o.customer_name,
               'order_status', o.status,
               'lines', (
                 select coalesce(jsonb_agg(
                          jsonb_build_object(
                            'item_id', i.id,
                            'name', i.name_snapshot,
                            'qty', i.qty,
                            'note', i.note,
                            'voided', i.status = 'void',
                            'modifiers', coalesce((
                              select jsonb_agg(
                                       jsonb_build_object('name', m.name_snapshot,
                                                          'section_name', m.section_name_snapshot)
                                       order by g.sort_order, cm.sort_order, m.name_snapshot, m.id
                                     )
                                from public.order_item_modifiers m
                                join public.modifiers cm on cm.org_id = m.org_id and cm.id = m.modifier_id
                                join public.modifier_groups g on g.org_id = cm.org_id and g.id = cm.group_id
                               where m.org_id = i.org_id and m.item_id = i.id
                            ), '[]'::jsonb)
                          ) order by i.created_at, i.id
                        ), '[]'::jsonb)
                   from public.order_items i
                  where i.org_id = k.org_id and i.order_id = k.order_id and i.round = k.round
               )
             ) as card
        from public.kitchen_rounds k
        join public.orders o on o.org_id = k.org_id and o.id = k.order_id
        left join public.dining_tables t on t.org_id = o.org_id and t.id = o.table_id
        cross join lateral (
          select min(i.sent_at) as sent_at
            from public.order_items i
           where i.org_id = k.org_id and i.order_id = k.order_id and i.round = k.round
        ) sent
       where k.org_id = p_org
         and k.branch_id = p_branch
         and o.shift_id = v_shift
         and o.status <> 'cancelled'
         and exists (
           select 1 from public.order_items i
            where i.org_id = k.org_id and i.order_id = k.order_id and i.round = k.round
              and i.status = 'active'
         )
    ) c;

  return v_out;
end;
$$;

revoke all on function public.kitchen_board(uuid, uuid) from public, anon, authenticated;
grant execute on function public.kitchen_board(uuid, uuid) to authenticated, service_role;
