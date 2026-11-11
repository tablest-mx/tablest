-- Bloque 3A, Tarea 5: enviar a cocina por rondas.
--
-- `send_to_kitchen(p_org, p_order, p_expected_version)` toma todas las líneas ACTIVAS
-- de la cuenta que aún no se enviaron y les pone, a todas, la MISMA ronda (la mayor de
-- la cuenta + 1; la primera es 1) y la MISMA hora de envío (`clock_timestamp()`, un solo
-- valor). Es un UPDATE por línea que cambia únicamente `sent_at` y `round`: es la única
-- transición que el disparador `order_items_guard` (0016) permite sobre una línea
-- sin enviar además de la anulación. Las líneas ya enviadas no se tocan; las anuladas
-- nunca se envían. Sube la versión de la cuenta en 1.
--
-- Devuelve {round, version, sent_at, items: [{item_id, name, qty, note,
-- modifiers: [{name, section_name}]}]} con las líneas enviadas en ESTA llamada, en
-- orden de creación (las opciones, en el orden con que `add_item` las guardó: grupo,
-- opción, nombre; las opciones no llevan hora propia); es lo que consumirá la cola de impresión.
--
-- Bloqueo (contrato de la Tarea 3): toda mutación de líneas bloquea primero la fila de
-- la cuenta (`for update`). `update_item`/`remove_item` hacen lo mismo, así que una
-- línea o se edita antes del envío, o (la llamada perdedora, con la misma versión)
-- recibe `stale`; con una versión nueva, `conflict` porque la línea ya está enviada.
--
-- Errores (message exacto): forbidden (42501), invalid, not_found, stale, conflict,
-- no_open_shift (P0001). `conflict`: cuenta no abierta o nada pendiente que enviar.

create function public.send_to_kitchen(
  p_org uuid,
  p_order uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_version integer;
  v_shift uuid;
  v_shift_status text;
  v_round integer;
  v_sent timestamptz;
  v_pending bigint;
  v_items jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or p_order is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version, o.shift_id into v_status, v_version, v_shift
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s where s.org_id = p_org and s.id = v_shift;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select count(*) into v_pending
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order
     and i.status = 'active' and i.sent_at is null;
  if v_pending = 0 then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select coalesce(max(i.round), 0) + 1 into v_round
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order;
  v_sent := clock_timestamp();

  update public.order_items i
     set sent_at = v_sent, round = v_round
   where i.org_id = p_org and i.order_id = p_order
     and i.status = 'active' and i.sent_at is null;

  update public.orders
     set version = v_version + 1
   where org_id = p_org and id = p_order;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'item_id', i.id,
             'name', i.name_snapshot,
             'qty', i.qty,
             'note', i.note,
             'modifiers', coalesce((
               select jsonb_agg(
                        jsonb_build_object('name', m.name_snapshot, 'section_name', m.section_name_snapshot)
                        order by g.sort_order, cm.sort_order, m.name_snapshot, m.id
                      )
                 from public.order_item_modifiers m
                 join public.modifiers cm on cm.org_id = m.org_id and cm.id = m.modifier_id
                 join public.modifier_groups g on g.org_id = cm.org_id and g.id = cm.group_id
                where m.org_id = i.org_id and m.item_id = i.id
             ), '[]'::jsonb)
           ) order by i.created_at, i.id
         ), '[]'::jsonb)
    into v_items
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order
     and i.round = v_round and i.sent_at = v_sent;

  return jsonb_build_object(
    'round', v_round, 'version', v_version + 1, 'sent_at', v_sent, 'items', v_items
  );
end;
$$;

revoke all on function public.send_to_kitchen(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.send_to_kitchen(uuid, uuid, integer) to authenticated;
