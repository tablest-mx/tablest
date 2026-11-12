-- Bloque 3A, Tarea 6, ronda de correcciones 1: cancelar una cuenta anula TODAS sus
-- líneas activas (enviadas y sin enviar), de modo que una cuenta cancelada siempre
-- tiene total e impuesto 0 y ningún reporte que sume cuentas cuenta ventas canceladas.
--
--   * Autorización: solo hace falta si alguna línea ACTIVA está ENVIADA (a cocina):
--     `sale.cancel` o un comprobante de `sale.cancel` cuyo sujeto sea esta cuenta,
--     canjeado en esta transacción. Una cuenta con solo líneas sin enviar (o sin
--     líneas) se sigue cancelando gratis.
--   * Después, todas las líneas activas pasan a `void` (una sin enviar conserva
--     `sent_at` nulo: el disparador de la 0016 lo permite) con quien cancela, el
--     motivo de la cancelación, el autorizador (si hubo) y la hora; se recalculan los
--     totales desde las líneas activas (quedan en 0) y SOLO ENTONCES la cuenta pasa
--     a `cancelled` (en cuanto lo está es inmutable).
-- Misma firma que en 0016/0019. Devuelve {order_id, version, status, voided_items}
-- con `voided_items` = todas las líneas anuladas.

create or replace function public.cancel_order(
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
  v_authorizer uuid;
  v_voided integer := 0;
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

  -- Solo lo ya enviado a cocina exige autorización.
  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order
       and i.status = 'active' and i.sent_at is not null
  ) and not public.has_permission(p_org, 'sale.cancel') then
    v_authorizer := public._consume_subject_authorization(p_org, v_member, p_authorization, p_order);
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  update public.order_items
     set status = 'void',
         voided_by = v_member,
         void_reason = v_reason,
         authorized_by = v_authorizer,
         voided_at = clock_timestamp()
   where org_id = p_org and order_id = p_order and status = 'active';
  get diagnostics v_voided = row_count;

  if v_voided > 0 then
    perform public._recalc_order(p_org, p_order, v_version + 1);
  end if;

  update public.orders
     set status = 'cancelled',
         cancelled_by = v_member,
         cancelled_at = clock_timestamp(),
         cancel_reason = v_reason,
         authorized_by = v_authorizer,
         version = v_version + 1
   where org_id = p_org and id = p_order;

  return jsonb_build_object(
    'order_id', p_order, 'version', v_version + 1, 'status', 'cancelled', 'voided_items', v_voided
  );
end;
$$;
