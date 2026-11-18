-- Cocina, corrección de la revisión (G4): el tablero ya no pierde las rondas cobradas y sin
-- terminar al cerrar el turno.
--
-- Antes (0043) `kitchen_board` devolvía solo las rondas de las cuentas del turno ABIERTO: una venta
-- directa cobrada (su ronda nace al cobrar) que la cocina aún no terminaba desaparecía de la tablet
-- en cuanto la caja cerraba el turno. Ahora devuelve además las rondas que NO están 'ready' de las
-- cuentas de turnos de ESA sucursal cerrados en las últimas 12 horas (`closed_at`). Las listas de
-- un turno cerrado ya no se ofrecen (la sección "Entregadas" es del turno en curso), y pasadas
-- 12 horas un turno cerrado deja de aportar rondas (una pendiente olvidada no se queda para siempre).
-- Sin turno abierto ya no responde vacío: puede haber pendientes de un turno recién cerrado.
--
-- Mismo resultado, permisos, errores y orden (la más antigua primero) que en 0043.

create or replace function public.kitchen_board(p_org uuid, p_branch uuid)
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
         and (
           (v_shift is not null and o.shift_id = v_shift)
           or (
             k.status <> 'ready'
             and exists (
               select 1 from public.shifts s
                where s.org_id = o.org_id and s.id = o.shift_id
                  and s.branch_id = p_branch
                  and s.status = 'closed'
                  and s.closed_at >= now() - interval '12 hours'
             )
           )
         )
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

-- `create or replace` conserva los privilegios; se repiten por claridad (0043).
revoke all on function public.kitchen_board(uuid, uuid) from public, anon, authenticated;
grant execute on function public.kitchen_board(uuid, uuid) to authenticated, service_role;
