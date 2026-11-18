-- Cocina, corrección de la revisión (G2): `set_kitchen_round_status` queda atada a la sucursal.
--
-- Antes (0043) la función solo pedía el negocio: un cocinero (las membresías no son por
-- sucursal) podía cambiar el estado de una ronda de OTRA sucursal del mismo negocio si conocía
-- su cuenta y ronda. Ahora recibe `p_branch` (la sucursal de la caja vinculada del cocinero, o
-- la que eligió el dueño o gerente: la app la manda desde `requireKitchenCtx`), exige que sea del
-- negocio (`_assert_branch_in_org`, forbidden si no) y solo encuentra rondas de esa sucursal
-- (`not_found` para cualquier otra). La firma vieja se elimina: no queda otra puerta.
--
-- Mismo cuerpo, transiciones, idempotencia, errores y resultado que en 0043.
--
-- Límite conocido (documentado en docs/PRE_PRODUCCION.md): la LECTURA directa por RLS de
-- `kitchen_rounds` y `kitchen_board(p_org, otra_sucursal)` siguen abiertas a cualquier miembro
-- con `kitchen.manage` del negocio, porque la base no sabe en qué equipo está el cocinero. La app
-- siempre pide el tablero con la sucursal de su equipo (`kitchenCtxFrom`).

drop function public.set_kitchen_round_status(uuid, uuid, integer, text, integer);

create function public.set_kitchen_round_status(
  p_org uuid,
  p_branch uuid,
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
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_order is null or p_round is null or p_expected_version is null or p_expected_version < 0
     or p_status is null or p_status not in ('new', 'preparing', 'ready') then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.kitchen_rounds k
   where k.org_id = p_org and k.branch_id = p_branch and k.order_id = p_order and k.round = p_round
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
   where k.org_id = p_org and k.branch_id = p_branch and k.order_id = p_order and k.round = p_round;

  return jsonb_build_object('status', p_status, 'version', v_row.version + 1);
end;
$$;

revoke all on function public.set_kitchen_round_status(uuid, uuid, uuid, integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.set_kitchen_round_status(uuid, uuid, uuid, integer, text, integer)
  to authenticated, service_role;
