-- Bloque 3B, Tarea 7: corte de turno con cobros por forma de pago y reparto de propinas
-- (`_shift_totals`, `get_shift_summary`, `close_shift` con firma nueva, `shift_tip_shares`).
--
-- Número: va en el hueco 0029 que el plan le reservó. Se aplica ANTES que 0030-0032, y eso
-- es correcto: solo depende de tablas y funciones que ya existen tras 0028 (`payments`,
-- `refunds`, `tip_settings`, `tip_areas`, `memberships.tip_area_id`, `_prorate`,
-- `_caller_membership`, `_assert_branch_in_org`, `has_permission`), y 0030-0032 no tocan
-- ninguna de ellas de forma que cambie lo que aquí se lee (solo redefinen comprobantes,
-- `pay_order`, `refund_order`, `_refund_tax` y checks de texto de `payments`/`refunds`).
--
-- Corte (especificación del Bloque 3B, sección 2.7), por forma de pago, desde lo guardado:
--   * ventas = Σ `payments.amount_cents` del turno; propinas = Σ `payments.tip_cents`;
--   * reembolsos = Σ (`amount` + `tip`) de los reembolsos REGISTRADOS EN ESTE TURNO
--     (`refunds.shift_id`: el turno del que sale el dinero, que puede no ser el de la
--     venta);
--   * esperado en efectivo = fondo + entradas − salidas + Σ (`amount` + `tip`) de los pagos
--     en efectivo (lo que queda en el cajón tras dar el cambio) − reembolsos en efectivo;
--   * esperado en terminal y en transferencia = Σ (`amount` + `tip`) − reembolsos de ese
--     método;
--   * propinas del turno = propinas de sus pagos − propinas reembolsadas en él, mínimo 0.
--
-- Reparto (sección 2.6), congelado al cerrar en `shift_tip_shares`:
--   * modo `business` (o sin fila en `tip_settings`): no hay filas; solo `shifts.tips_cents`;
--   * modo `staff`: las propinas del turno entre las áreas ACTIVAS con `_prorate` por
--     `share_bps` (las inactivas no reciben aunque haya empleados que aún apunten a ellas);
--     dentro de cada área, a partes iguales (`_prorate` con pesos iguales, orden por nombre
--     y después id) entre sus empleados marcados en `p_tip_members`; un área sin presentes
--     deja UNA fila sin empleado para entregarla en bloque. `_prorate` nunca se llama con
--     un arreglo vacío: sin áreas activas (o con todas en 0 %, solo alcanzable con el rol de
--     servicio) no se reparte y se comporta como `business`.
--
-- Bloqueo: `close_shift` toma el turno `for update` (los pagos, reembolsos y movimientos lo
-- toman `for share` antes de escribir: los que estaban en curso terminan antes y los que
-- llegan después ven el turno cerrado) y NUNCA bloquea cuentas. Después la fila de
-- `tip_settings` `for share` (un `set_tip_config` en curso termina antes; uno nuevo espera
-- al cierre) y las membresías presentes `for share` (`set_member_tip_area` espera).
--
-- Errores (message exacto, ninguno nuevo): forbidden (42501); invalid, not_found, conflict,
-- open_orders (P0001).

-- ---------------------------------------------------------------------------
-- shifts: columnas de cierre por forma de pago
-- ---------------------------------------------------------------------------

alter table public.shifts
  add column expected_card_cents       integer,
  add column counted_card_cents        integer check (counted_card_cents >= 0),
  add column difference_card_cents     integer,
  add column expected_transfer_cents   integer,
  add column counted_transfer_cents    integer check (counted_transfer_cents >= 0),
  add column difference_transfer_cents integer,
  add column tips_cents                integer check (tips_cents >= 0);

-- relleno 3A: inicio
-- Los turnos cerrados antes de esta migración (Bloque 3A: sin cobros) conservan sus
-- importes de efectivo y llevan 0 en los nuevos. Un turno cerrado es inmutable
-- (`shifts_guard`): el disparador se desactiva solo durante este relleno, dentro de la
-- transacción de la migración.
alter table public.shifts disable trigger shifts_guard;
update public.shifts
   set expected_card_cents = 0, counted_card_cents = 0, difference_card_cents = 0,
       expected_transfer_cents = 0, counted_transfer_cents = 0, difference_transfer_cents = 0,
       tips_cents = 0
 where status = 'closed';
alter table public.shifts enable trigger shifts_guard;
-- relleno 3A: fin

alter table public.shifts drop constraint shifts_open_closed_ck;
alter table public.shifts
  -- Un turno abierto no lleva datos de cierre; uno cerrado los lleva todos.
  add constraint shifts_open_closed_ck check (
    (status = 'open'
      and closed_by is null and closed_at is null
      and expected_cash_cents is null and counted_cash_cents is null
      and difference_cents is null
      and expected_card_cents is null and counted_card_cents is null
      and difference_card_cents is null
      and expected_transfer_cents is null and counted_transfer_cents is null
      and difference_transfer_cents is null
      and tips_cents is null)
    or
    (status = 'closed'
      and closed_by is not null and closed_at is not null
      and expected_cash_cents is not null and counted_cash_cents is not null
      and difference_cents is not null
      and expected_card_cents is not null and counted_card_cents is not null
      and difference_card_cents is not null
      and expected_transfer_cents is not null and counted_transfer_cents is not null
      and difference_transfer_cents is not null
      and tips_cents is not null)
  ),
  -- La diferencia de cada forma de pago es contado − esperado (en bigint: nunca desborda).
  add constraint shifts_differences_ck check (
    difference_cents::bigint = counted_cash_cents::bigint - expected_cash_cents
    and difference_card_cents::bigint = counted_card_cents::bigint - expected_card_cents
    and difference_transfer_cents::bigint = counted_transfer_cents::bigint - expected_transfer_cents
  );

-- ---------------------------------------------------------------------------
-- shift_tip_shares
-- ---------------------------------------------------------------------------

-- El reparto de propinas de un turno, congelado al cerrarlo. Una fila por empleado presente
-- de cada área activa, o una sola fila sin empleado (`membership_id` nulo) para un área sin
-- presentes. `area_name_snapshot` y `share_bps` copian el área tal como estaba al cerrar.
-- `position` (1, 2, ... por turno) ordena el reparto: áreas por `sort_order, id` y, dentro
-- de cada una, empleados por nombre e id. Clave foránea RESTRICTIVA hacia el área y la
-- membresía (un área usada no se borra: se desactiva).
create table public.shift_tip_shares (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs (id) on delete cascade,
  branch_id          uuid not null,
  shift_id           uuid not null,
  position           integer not null check (position >= 1),
  area_id            uuid not null,
  area_name_snapshot text not null
    check (area_name_snapshot = btrim(area_name_snapshot) and length(area_name_snapshot) between 1 and 60),
  share_bps          integer not null check (share_bps between 0 and 10000),
  membership_id      uuid,
  amount_cents       integer not null check (amount_cents >= 0),
  unique (org_id, id),
  unique (org_id, shift_id, position),
  -- Un empleado (o la fila sin empleado) aparece una sola vez por área en un turno.
  unique nulls not distinct (org_id, shift_id, area_id, membership_id),
  foreign key (org_id, branch_id)     references public.branches (org_id, id),
  foreign key (org_id, shift_id)      references public.shifts (org_id, id),
  foreign key (org_id, area_id)       references public.tip_areas (org_id, id),
  foreign key (org_id, membership_id) references public.memberships (org_id, id)
);

-- Solo inserción, en un turno ABIERTO de la misma sucursal (lo hace `close_shift` justo
-- antes de cerrarlo, con el turno ya bloqueado `for update`; tras el cierre el turno es
-- inmutable y ya no admite filas). Nunca se edita ni se borra; borrar solo en la cascada de
-- `orgs`. Vale también para `service_role`.
create function public.shift_tip_shares_guard()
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
    return new;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger shift_tip_shares_guard
  before insert or update or delete on public.shift_tip_shares
  for each row execute function public.shift_tip_shares_guard();

revoke all on table public.shift_tip_shares from public, anon, authenticated;
grant all on table public.shift_tip_shares to service_role;
grant select on public.shift_tip_shares to authenticated;

alter table public.shift_tip_shares enable row level security;

create policy shift_tip_shares_select on public.shift_tip_shares
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- shifts_guard: el reparto congelado suma exactamente las propinas del turno
-- ---------------------------------------------------------------------------

-- Igual que en 0015 y, además, al cerrar: si el turno tiene filas de reparto, su suma debe
-- ser exactamente `tips_cents` (ningún centavo de propina se pierde ni aparece).
create or replace function public.shifts_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
  v_sum   bigint;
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
  if new.status = 'closed' then
    select count(*), coalesce(sum(t.amount_cents), 0) into v_count, v_sum
      from public.shift_tip_shares t
     where t.org_id = new.org_id and t.shift_id = new.id;
    if v_count > 0 and v_sum is distinct from new.tips_cents::bigint then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- _shift_totals (interna)
-- ---------------------------------------------------------------------------

-- Totales de un turno (abierto o cerrado) desde lo guardado, en UNA sola consulta (función
-- `stable`: todo se lee con la misma instantánea). Nulo si el turno no existe en el negocio.
-- Forma: {shift_id, status, opening_cash_cents, cash_in_cents, cash_out_cents,
-- methods: {cash|card|transfer: {sales_cents, tips_cents, refunds_cents, expected_cents}},
-- tips_cents, sales_count, refunds_count}. `sales_count` = ventas cerradas del turno
-- (incluye cortesías de $0.00); `refunds_count` = reembolsos registrados en el turno.
-- Importes en bigint (quien guarda comprueba que quepan en un entero).
create function public._shift_totals(p_org uuid, p_shift uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select sh.id, sh.status, sh.opening_cash_cents::bigint as opening
      from public.shifts sh
     where sh.org_id = p_org and sh.id = p_shift
  ),
  mv as (
    select coalesce(sum(m.amount_cents) filter (where m.kind = 'in'), 0)::bigint  as cash_in,
           coalesce(sum(m.amount_cents) filter (where m.kind = 'out'), 0)::bigint as cash_out
      from public.cash_movements m
     where m.org_id = p_org and m.shift_id = p_shift
  ),
  pay as (
    select p.method,
           sum(p.amount_cents)::bigint as sales,
           sum(p.tip_cents)::bigint    as tips
      from public.payments p
     where p.org_id = p_org and p.shift_id = p_shift
     group by p.method
  ),
  ref as (
    select r.method,
           sum(r.amount_cents::bigint + r.tip_cents)::bigint as refunds,
           sum(r.tip_cents)::bigint                          as tips,
           count(*)                                          as n
      from public.refunds r
     where r.org_id = p_org and r.shift_id = p_shift
     group by r.method
  ),
  per as (
    select k.method,
           coalesce(pay.sales, 0)   as sales,
           coalesce(pay.tips, 0)    as tips,
           coalesce(ref.refunds, 0) as refunds,
           coalesce(ref.tips, 0)    as refunded_tips,
           coalesce(ref.n, 0)       as n
      from (values ('cash'), ('card'), ('transfer')) as k (method)
      left join pay on pay.method = k.method
      left join ref on ref.method = k.method
  ),
  agg as (
    select jsonb_object_agg(
             per.method,
             jsonb_build_object(
               'sales_cents', per.sales,
               'tips_cents', per.tips,
               'refunds_cents', per.refunds,
               'expected_cents',
                 case when per.method = 'cash'
                      then (select s.opening from s) + mv.cash_in - mv.cash_out
                           + per.sales + per.tips - per.refunds
                      else per.sales + per.tips - per.refunds
                 end
             )
           ) as methods,
           greatest(sum(per.tips) - sum(per.refunded_tips), 0)::bigint as tips,
           sum(per.n)::bigint as refunds_count
      from per cross join mv
     group by mv.cash_in, mv.cash_out
  )
  select jsonb_build_object(
           'shift_id', s.id,
           'status', s.status,
           'opening_cash_cents', s.opening,
           'cash_in_cents', mv.cash_in,
           'cash_out_cents', mv.cash_out,
           'methods', agg.methods,
           'tips_cents', agg.tips,
           'sales_count', (select count(*) from public.orders o
                            where o.org_id = p_org and o.shift_id = p_shift and o.status = 'closed'),
           'refunds_count', agg.refunds_count
         )
    from s cross join mv cross join agg;
$$;

revoke all on function public._shift_totals(uuid, uuid) from public, anon, authenticated;
grant execute on function public._shift_totals(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- get_shift_summary
-- ---------------------------------------------------------------------------

-- Pre-corte (o resumen de un turno ya cerrado): los totales de `_shift_totals` de una sola
-- lectura consistente. `shift.manage`; el turno debe ser de esta sucursal (`not_found` si
-- no). Sin candados: no escribe nada.
create function public.get_shift_summary(p_org uuid, p_branch uuid, p_shift uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_totals jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if not exists (
    select 1 from public.shifts s
     where s.org_id = p_org and s.branch_id = p_branch and s.id = p_shift
  ) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  v_totals := public._shift_totals(p_org, p_shift);
  return v_totals;
end;
$$;

revoke all on function public.get_shift_summary(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_shift_summary(uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- close_shift (firma nueva)
-- ---------------------------------------------------------------------------

-- Cambia la lista de argumentos: se borra la firma del 3A (0016/0020) y se crea esta.
drop function public.close_shift(uuid, uuid, integer, text);

-- Cierra un turno ABIERTO de esta sucursal si no quedan cuentas abiertas. Guarda esperado,
-- contado y diferencia por forma de pago, las propinas del turno y su reparto (ver la
-- cabecera). Orden:
--   1. membresía activa y `shift.manage` (forbidden); sucursal del negocio (forbidden);
--   2. forma de la entrada (invalid): cada contado entre 0 y 100,000,000; nota de hasta 500
--      (recortada; vacía = nula); `p_tip_members` sin nulos ni repetidos (nulo = vacío);
--   3. el turno `for update`: inexistente o de otra sucursal, not_found; ya cerrado, conflict;
--   4. cuentas abiertas en el turno: open_orders;
--   5. totales (`_shift_totals`); esperado o diferencia que no caben en un entero: invalid;
--   6. modo `staff`: cada id de `p_tip_members` debe ser una membresía ACTIVA del negocio
--      (invalid si no); reparto; con `business`, `p_tip_members` se ignora.
-- Devuelve {shift_id, expected_cash_cents, counted_cash_cents, difference_cents,
-- expected_card_cents, counted_card_cents, difference_card_cents, expected_transfer_cents,
-- counted_transfer_cents, difference_transfer_cents, tips_cents,
-- tip_shares: [{area_id, area_name, share_bps, membership_id, amount_cents}]}.
create function public.close_shift(
  p_org uuid,
  p_branch uuid,
  p_shift uuid,
  p_counted_cash_cents integer,
  p_counted_card_cents integer,
  p_counted_transfer_cents integer,
  p_note text,
  p_tip_members uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member      uuid;
  v_note        text := nullif(btrim(p_note), '');
  v_members     uuid[] := coalesce(p_tip_members, '{}'::uuid[]);
  v_status      text;
  v_branch      uuid;
  v_totals      jsonb;
  v_exp_cash    bigint;
  v_exp_card    bigint;
  v_exp_tr      bigint;
  v_diff_cash   bigint;
  v_diff_card   bigint;
  v_diff_tr     bigint;
  v_tips        bigint;
  v_mode        text;
  v_found       bigint;
  v_area_ids    uuid[];
  v_area_names  text[];
  v_area_bps    bigint[];
  v_area_parts  bigint[];
  v_people      uuid[];
  v_people_parts bigint[];
  v_pos         integer := 0;
  i             integer;
  j             integer;
  v_shares      jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  if p_counted_cash_cents is null or p_counted_cash_cents not between 0 and 100000000
     or p_counted_card_cents is null or p_counted_card_cents not between 0 and 100000000
     or p_counted_transfer_cents is null or p_counted_transfer_cents not between 0 and 100000000
     or length(v_note) > 500
     or array_position(v_members, null) is not null
     or cardinality(v_members) <> (select count(distinct x) from unnest(v_members) x) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado exclusivo del turno: pagos, reembolsos, movimientos y cuentas nuevas lo toman
  -- antes de escribir, así que nada nuevo se cuela mientras se cierra y, tras esperar, ven
  -- el turno ya cerrado. No se bloquea ninguna cuenta.
  select s.status, s.branch_id into v_status, v_branch
    from public.shifts s
   where s.org_id = p_org and s.id = p_shift
     for update;
  if not found or v_branch <> p_branch then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.orders o
     where o.org_id = p_org and o.shift_id = p_shift and o.status = 'open'
  ) then
    raise exception 'open_orders' using errcode = 'P0001';
  end if;

  v_totals := public._shift_totals(p_org, p_shift);
  v_exp_cash := (v_totals #>> '{methods,cash,expected_cents}')::bigint;
  v_exp_card := (v_totals #>> '{methods,card,expected_cents}')::bigint;
  v_exp_tr   := (v_totals #>> '{methods,transfer,expected_cents}')::bigint;
  v_tips     := (v_totals ->> 'tips_cents')::bigint;
  v_diff_cash := p_counted_cash_cents::bigint - v_exp_cash;
  v_diff_card := p_counted_card_cents::bigint - v_exp_card;
  v_diff_tr   := p_counted_transfer_cents::bigint - v_exp_tr;
  if v_exp_cash not between -2147483648 and 2147483647
     or v_exp_card not between -2147483648 and 2147483647
     or v_exp_tr not between -2147483648 and 2147483647
     or v_diff_cash not between -2147483648 and 2147483647
     or v_diff_card not between -2147483648 and 2147483647
     or v_diff_tr not between -2147483648 and 2147483647
     or v_tips not between 0 and 2147483647 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Configuración de propinas: `for share` sobre su fila (un guardado en curso termina antes
  -- y las lecturas siguientes ven sus áreas ya confirmadas). Sin fila: `business`.
  select t.mode into v_mode
    from public.tip_settings t
   where t.org_id = p_org
     for share;
  v_mode := coalesce(v_mode, 'business');

  if v_mode = 'staff' then
    -- Presentes: membresías ACTIVAS del negocio (bloqueadas: su área no cambia mientras).
    select count(*) into v_found
      from (
        select m.id from public.memberships m
         where m.org_id = p_org and m.id = any (v_members) and m.active
           for share
      ) x;
    if v_found <> cardinality(v_members) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    select coalesce(array_agg(a.id order by a.sort_order, a.id), '{}'::uuid[]),
           coalesce(array_agg(a.name order by a.sort_order, a.id), '{}'::text[]),
           coalesce(array_agg(a.share_bps::bigint order by a.sort_order, a.id), '{}'::bigint[])
      into v_area_ids, v_area_names, v_area_bps
      from public.tip_areas a
     where a.org_id = p_org and a.active;

    -- Sin áreas activas o con todas en 0 % no hay a quién repartir (`_prorate` lo rechazaría):
    -- queda como `business`. `set_tip_config` no permite llegar aquí; el rol de servicio sí.
    if cardinality(v_area_ids) > 0
       and (select sum(w) from unnest(v_area_bps) w) > 0 then
      v_area_parts := public._prorate(v_tips, v_area_bps);
      for i in 1 .. cardinality(v_area_ids) loop
        select coalesce(array_agg(m.id order by m.display_name, m.id), '{}'::uuid[])
          into v_people
          from public.memberships m
         where m.org_id = p_org and m.id = any (v_members) and m.tip_area_id = v_area_ids[i];
        if cardinality(v_people) = 0 then
          v_pos := v_pos + 1;
          insert into public.shift_tip_shares
            (org_id, branch_id, shift_id, position, area_id, area_name_snapshot, share_bps,
             membership_id, amount_cents)
          values (p_org, p_branch, p_shift, v_pos, v_area_ids[i], v_area_names[i],
                  v_area_bps[i]::integer, null, v_area_parts[i]::integer);
        else
          v_people_parts := public._prorate(v_area_parts[i], array_fill(1::bigint, array[cardinality(v_people)]));
          for j in 1 .. cardinality(v_people) loop
            v_pos := v_pos + 1;
            insert into public.shift_tip_shares
              (org_id, branch_id, shift_id, position, area_id, area_name_snapshot, share_bps,
               membership_id, amount_cents)
            values (p_org, p_branch, p_shift, v_pos, v_area_ids[i], v_area_names[i],
                    v_area_bps[i]::integer, v_people[j], v_people_parts[j]::integer);
          end loop;
        end if;
      end loop;
    end if;
  end if;

  update public.shifts
     set status = 'closed',
         closed_by = v_member,
         closed_at = clock_timestamp(),
         expected_cash_cents = v_exp_cash::integer,
         counted_cash_cents = p_counted_cash_cents,
         difference_cents = v_diff_cash::integer,
         expected_card_cents = v_exp_card::integer,
         counted_card_cents = p_counted_card_cents,
         difference_card_cents = v_diff_card::integer,
         expected_transfer_cents = v_exp_tr::integer,
         counted_transfer_cents = p_counted_transfer_cents,
         difference_transfer_cents = v_diff_tr::integer,
         tips_cents = v_tips::integer,
         note = v_note
   where org_id = p_org and id = p_shift;

  select coalesce(jsonb_agg(jsonb_build_object(
           'area_id', t.area_id,
           'area_name', t.area_name_snapshot,
           'share_bps', t.share_bps,
           'membership_id', t.membership_id,
           'amount_cents', t.amount_cents
         ) order by t.position), '[]'::jsonb)
    into v_shares
    from public.shift_tip_shares t
   where t.org_id = p_org and t.shift_id = p_shift;

  return jsonb_build_object(
    'shift_id', p_shift,
    'expected_cash_cents', v_exp_cash,
    'counted_cash_cents', p_counted_cash_cents,
    'difference_cents', v_diff_cash,
    'expected_card_cents', v_exp_card,
    'counted_card_cents', p_counted_card_cents,
    'difference_card_cents', v_diff_card,
    'expected_transfer_cents', v_exp_tr,
    'counted_transfer_cents', p_counted_transfer_cents,
    'difference_transfer_cents', v_diff_tr,
    'tips_cents', v_tips,
    'tip_shares', v_shares
  );
end;
$$;

revoke all on function public.close_shift(uuid, uuid, uuid, integer, integer, integer, text, uuid[])
  from public, anon, authenticated;
grant execute on function public.close_shift(uuid, uuid, uuid, integer, integer, integer, text, uuid[])
  to authenticated;
