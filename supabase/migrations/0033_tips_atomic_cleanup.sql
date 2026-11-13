-- 0033: limpieza atómica de áreas de propina y bloqueo ordenado de membresías
-- (ronda final de arreglos del Bloque 3B).
--
-- 1. `set_tip_config` (revisión T9 I1/M1): al guardar, las membresías del negocio (activas
--    E inactivas) que apuntan a un área que queda inactiva pasan a `tip_area_id = null` en la
--    MISMA transacción. Antes lo hacía la capa TS con 1 lectura + N llamadas tras el commit:
--    no era atómico y no tocaba membresías inactivas.
-- 2. `close_shift` (revisión T7 M4/M5), misma firma:
--    - las membresías presentes se bloquean `for share` en orden de id (sin 40P01 contra
--      actualizaciones de varias membresías en otro orden);
--    - tope de 200 presentes en `p_tip_members` (el mismo que la capa TS): más es `invalid`;
--    - la nota no admite caracteres de control (`[[:cntrl:]]`, igual que motivo y referencia
--      en 0031/0032): `invalid`.
-- Ambas se redefinen con `create or replace` conservando firma, `security definer`,
-- `search_path = ''` y privilegios (se repiten abajo por claridad).

-- ---------------------------------------------------------------------------
-- 1. set_tip_config
-- ---------------------------------------------------------------------------

-- Igual que en 0023, más: candado de las membresías afectadas (en orden de id, antes de tocar
-- las áreas) y limpieza de `tip_area_id` de toda membresía que apunte a un área inactiva.
create or replace function public.set_tip_config(p_org uuid, p_mode text, p_areas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_elem jsonb;
  v_pos integer := 0;
  v_ids uuid[] := '{}';
  v_names text[] := '{}';
  v_id uuid;
  v_name text;
  v_share numeric;
  v_active boolean;
  v_active_count integer := 0;
  v_active_sum bigint := 0;
  v_result jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'settings.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_mode is null or p_mode not in ('business', 'staff')
     or p_areas is null or jsonb_typeof(p_areas) <> 'array'
     or jsonb_array_length(p_areas) > 20 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Fase 1: valida la forma de cada elemento sin tocar nada.
  for v_elem in select e from jsonb_array_elements(p_areas) as e loop
    if jsonb_typeof(v_elem) <> 'object'
       or jsonb_typeof(v_elem -> 'name') is distinct from 'string'
       or jsonb_typeof(v_elem -> 'share_bps') is distinct from 'number'
       or jsonb_typeof(v_elem -> 'active') is distinct from 'boolean'
       or coalesce(jsonb_typeof(v_elem -> 'id'), 'null') not in ('null', 'string') then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_name := btrim(v_elem ->> 'name');
    v_share := (v_elem ->> 'share_bps')::numeric;
    if length(v_name) not between 1 and 60
       or v_share <> trunc(v_share) or v_share < 0 or v_share > 10000 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    if v_name = any (v_names) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_names := v_names || v_name;
    if jsonb_typeof(v_elem -> 'id') = 'string' then
      begin
        v_id := (v_elem ->> 'id')::uuid;
      exception when invalid_text_representation then
        raise exception 'invalid' using errcode = 'P0001';
      end;
      if v_id = any (v_ids) then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
      v_ids := v_ids || v_id;
    end if;
    if (v_elem ->> 'active')::boolean then
      v_active_count := v_active_count + 1;
      v_active_sum := v_active_sum + v_share::bigint;
    end if;
  end loop;

  if p_mode = 'staff' and (v_active_count = 0 or v_active_sum <> 10000) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado: la fila de configuración serializa dos guardados simultáneos.
  insert into public.tip_settings (org_id, mode) values (p_org, p_mode)
  on conflict (org_id) do update set mode = excluded.mode;

  -- Todas las áreas existentes deben venir en la lista, y las que traen id deben
  -- ser del negocio.
  if exists (
    select 1 from public.tip_areas t
     where t.org_id = p_org and not (t.id = any (v_ids))
  ) or (
    select count(*) from public.tip_areas t
     where t.org_id = p_org and t.id = any (v_ids)
  ) <> coalesce(array_length(v_ids, 1), 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Candado (0033) de las membresías, activas o no, que apuntan a un área que queda
  -- inactiva, en orden de id y ANTES de tocar las áreas: `set_member_tip_area` toma
  -- membresía -> área, así que tomarlas aquí en el mismo orden evita el interbloqueo, y
  -- `close_shift` ya quedó serializado por `tip_settings`.
  perform 1
    from public.memberships m
   where m.org_id = p_org
     and m.tip_area_id in (
       select (e ->> 'id')::uuid
         from jsonb_array_elements(p_areas) as e
        where jsonb_typeof(e -> 'id') = 'string'
          and not (e ->> 'active')::boolean
     )
   order by m.id
     for update;

  v_pos := 0;
  for v_elem in select e from jsonb_array_elements(p_areas) as e loop
    v_pos := v_pos + 1;
    v_name := btrim(v_elem ->> 'name');
    v_share := (v_elem ->> 'share_bps')::numeric;
    v_active := (v_elem ->> 'active')::boolean;
    if jsonb_typeof(v_elem -> 'id') = 'string' then
      update public.tip_areas
         set name = v_name, share_bps = v_share::integer,
             sort_order = v_pos, active = v_active
       where org_id = p_org and id = (v_elem ->> 'id')::uuid;
    else
      insert into public.tip_areas (org_id, name, share_bps, sort_order, active)
      values (p_org, v_name, v_share::integer, v_pos, v_active);
    end if;
  end loop;

  -- Vuelve inmediata la unicidad de nombre para que el choque se atrape aquí.
  begin
    set constraints public.tip_areas_org_name_key immediate;
  exception when unique_violation then
    raise exception 'invalid' using errcode = 'P0001';
  end;
  set constraints public.tip_areas_org_name_key deferred;

  -- Limpieza atómica (0033; revisión T9 I1/M1): ninguna membresía del negocio, activa o
  -- inactiva, queda apuntando a un área inactiva. Va en la misma transacción que el guardado:
  -- o se guarda todo o nada. Una asignación confirmada mientras se esperaba un candado la ve
  -- esta sentencia (instantánea nueva) y también se limpia.
  update public.memberships m
     set tip_area_id = null
   where m.org_id = p_org
     and m.tip_area_id in (
       select t.id from public.tip_areas t
        where t.org_id = p_org and not t.active
     );

  select jsonb_build_object(
           'mode', p_mode,
           'areas', coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'name', t.name, 'share_bps', t.share_bps,
             'sort_order', t.sort_order, 'active', t.active
           ) order by t.sort_order, t.id), '[]'::jsonb))
    into v_result
    from public.tip_areas t
   where t.org_id = p_org;
  return v_result;
end;
$$;

revoke all on function public.set_tip_config(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.set_tip_config(uuid, text, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. close_shift (misma firma que 0029)
-- ---------------------------------------------------------------------------

-- Igual que en 0029, más (revisión T7 M4/M5): nota sin caracteres de control, a lo más 200
-- presentes, y las membresías presentes se bloquean en orden de id.
create or replace function public.close_shift(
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
     or v_note ~ '[[:cntrl:]]'
     or cardinality(v_members) > 200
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
         order by m.id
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
