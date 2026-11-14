-- Bloque 3B, arreglos de la revisión de la Tarea 6 (reembolsos, 0028). Se aplica después
-- de la 0031. No cambia firmas, privilegios ni errores nuevos.
--
-- I1. Impuesto ACUMULADO. La 0028 calculaba cada reembolso suelto (`importe × tax / total`,
--     mitades hacia arriba) topado a lo que quedaba del impuesto, y el que completaba el
--     total se llevaba el residuo. El tope cubría el redondeo hacia arriba, pero no el
--     redondeo hacia abajo: muchos parciales que pierden medio centavo cada uno dejaban un
--     residuo mayor que el último importe, la fila violaba `tax_cents <= amount_cents` y la
--     venta ya no se podía reembolsar entera (23514 crudo). Ahora:
--
--         f(x)  = (x × tax + total / 2) / total        (enteros; mitades hacia arriba)
--         tax_i = f(reembolsado_antes + importe) − impuesto_reembolsado_antes
--
--     Como el disparador exige esta fórmula en cada inserción, por inducción el impuesto ya
--     reembolsado es siempre f(reembolsado_antes), así que la suma tras el reembolso es
--     f(reembolsado): nunca negativo (f es monótona), y al completar el total la suma es
--     f(total) = tax EXACTAMENTE (sin caso especial del residuo). Cada uno es ≤ su importe
--     cuando tax ≤ total: f(x + d) − f(x) ≤ ⌈d × tax / total⌉ ≤ d. El primer reembolso de una
--     venta da lo mismo que en la 0028; los siguientes pueden diferir en ±1 ¢. Si los datos
--     no son coherentes (impuesto de la venta mayor que su total, o un resultado fuera de
--     [0, importe]), la función da nulo: `conflict` en `refund_order`, `invalid` en el
--     disparador; nunca el 23514 del check.
--
-- I2. Repetición con el mismo `p_request_id` en la misma venta: antes devolvía lo guardado
--     sin mirar el cuerpo. Ahora compara importe, propina, método y motivo (recortado) con el
--     reembolso guardado: si son idénticos devuelve lo guardado como antes (también con el
--     turno ya cerrado, y sin canjear otro comprobante); si difieren → `conflict`, sin
--     escribir ni canjear nada. El cliente debe generar un `request_id` nuevo cada vez que
--     cambia el borrador del reembolso. Los nulos de importe o propina son ahora un error de
--     forma (`invalid`) antes de todo, también en la repetición.
--
-- M2. El motivo no acepta caracteres de control (tabulador, saltos de línea, etc.,
--     `[[:cntrl:]]`), ni en las orillas: `invalid` en `refund_order` y check en la tabla
--     (23514 también para `service_role`). El recorte sigue siendo solo de espacios
--     (`btrim`), como en el resto de los textos del sistema (mismo criterio que la
--     referencia de `pay_order` en la 0031).
--
-- Límites conocidos, documentados y aceptados:
--   * M1. El comprobante de `sale.refund` ata la venta, su versión, el motivo y el importe
--     `importe + propina`, pero NO el método de devolución ni el reparto importe/propina.
--     Atar el método exige guardarlo en `pin_authorizations` (columna nueva), pedirlo al
--     crear el comprobante (`authorize.ts`, `ManagerAuthDialog`) y cambiar la firma de
--     `_consume_subject_authorization` y de todos sus llamadores: no es un cambio pequeño
--     ni de esta tarea. Mitigación: la pantalla del reembolso (Task 12) muestra el método
--     al gerente. Queda para `PRE_PRODUCCION`.
--   * La repetición idéntica exige `payment.take` y (`sale.refund` o algún
--     `p_authorization`), pero no vuelve a validar el comprobante: solo devuelve datos del
--     reembolso que el cajero ya puede leer por RLS.

-- ---------------------------------------------------------------------------
-- refunds.reason: sin caracteres de control (M2)
-- ---------------------------------------------------------------------------

alter table public.refunds drop constraint refunds_reason_check;
alter table public.refunds
  add constraint refunds_reason_check check (
    reason = btrim(reason)
    and length(reason) between 1 and 200
    and reason !~ '[[:cntrl:]]'
  );

-- ---------------------------------------------------------------------------
-- _refund_tax (create or replace; misma firma y privilegios que en la 0028) (I1)
-- ---------------------------------------------------------------------------

-- Impuesto de un reembolso de `p_amount` sobre una venta de total `p_total` e impuesto
-- `p_tax`, cuando ya se reembolsaron `p_prior_amount` con impuesto `p_prior_tax`:
--   * importe 0 (solo propina): 0;
--   * si no: f(p_prior_amount + p_amount) − p_prior_tax, con f(x) = (x × p_tax + p_total /
--     2) / p_total (acumulado; ver la cabecera).
-- Nulo si los datos no son coherentes (pasa del total o del impuesto, impuesto de la venta
-- mayor que su total, o un resultado fuera de [0, p_amount]): quien la llama lo trata como
-- `invalid` o `conflict`.
create or replace function public._refund_tax(
  p_total        integer,
  p_tax          integer,
  p_prior_amount bigint,
  p_prior_tax    bigint,
  p_amount       integer
)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_total is null or p_tax is null or p_prior_amount is null or p_prior_tax is null
         or p_amount is null or p_amount < 0 or p_prior_amount < 0 or p_prior_tax < 0
         or p_tax < 0 or p_tax > p_total
         or p_prior_amount + p_amount > p_total or p_prior_tax > p_tax then null
    when p_amount = 0 then 0
    else (
      select case when v.t between 0 and p_amount then v.t::integer end
        from (select ((p_prior_amount + p_amount) * p_tax + p_total / 2) / p_total - p_prior_tax as t) v
    )
  end;
$$;

revoke all on function public._refund_tax(integer, integer, bigint, bigint, integer) from public, anon, authenticated;
grant execute on function public._refund_tax(integer, integer, bigint, bigint, integer) to service_role;

-- `refunds_guard` (0028) no cambia: exige `tax_cents = _refund_tax(total, tax, Σ importes
-- previos, Σ impuestos previos, importe)`, ahora con la fórmula acumulada, y un nulo es
-- `invalid`. El check `refunds_tax_ck` (impuesto ≤ importe) se queda como última defensa.

-- ---------------------------------------------------------------------------
-- refund_order (create or replace; misma firma y privilegios que en la 0028) (I2, M2)
-- ---------------------------------------------------------------------------

-- Reembolsa por monto una venta cobrada (ver la cabecera de la 0028). Requiere
-- `payment.take` y, además, `sale.refund` o un comprobante de gerente de `sale.refund` cuyo
-- sujeto sea ESTA cuenta, de la versión de la venta cerrada, con el MISMO motivo y con el
-- importe `p_amount_cents + p_tip_cents`. Devuelve {refund_id, order_id, refunded_cents,
-- refunded_tip_cents, remaining_cents}.
create or replace function public.refund_order(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_amount_cents integer,
  p_tip_cents integer,
  p_method text,
  p_reason text,
  p_request_id uuid,
  p_authorization uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_reason     text := btrim(p_reason);
  v_can        boolean;
  v_authorizer uuid;
  v_shift      uuid;
  v_status     text;
  v_version    integer;
  v_total      integer;
  v_tax        integer;
  v_tip        integer;
  v_existing   public.refunds%rowtype;
  v_count      bigint;
  v_amount     bigint;
  v_tips       bigint;
  v_taxes      bigint;
  v_refund_tax integer;
  v_seen       bigint;
  v_id         uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'payment.take') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can := public.has_permission(p_org, 'sale.refund');
  if not v_can and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  -- Forma de la entrada (nada se toca todavía). M2: el motivo, sin caracteres de control.
  if p_order is null or p_request_id is null
     or p_amount_cents is null or p_tip_cents is null
     or p_method is null or p_method not in ('cash', 'card', 'transfer')
     or v_reason is null or length(v_reason) not between 1 and 200
     or v_reason ~ '[[:cntrl:]]' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Turno abierto de la sucursal `for share` (un cierre concurrente espera, o este ve el
  -- turno ya cerrado y no lo encuentra) y la cuenta `for update`, de ESTA sucursal.
  select s.id into v_shift
    from public.shifts s
   where s.org_id = p_org and s.branch_id = p_branch and s.status = 'open'
     for share;
  select o.status, o.version, o.total_cents, o.tax_cents, o.tip_cents
    into v_status, v_version, v_total, v_tax, v_tip
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Idempotencia: el MISMO reembolso repetido (doble clic, reintento de red) devuelve lo
  -- mismo, sin canjear comprobante; con otro importe, propina, método o motivo es conflict
  -- (I2); el identificador ya usado en otra venta es conflict.
  select r.* into v_existing
    from public.refunds r
   where r.org_id = p_org and r.request_id = p_request_id;
  if found then
    if v_existing.order_id = p_order
       and v_existing.amount_cents = p_amount_cents
       and v_existing.tip_cents = p_tip_cents
       and v_existing.method = p_method
       and v_existing.reason = v_reason then
      return public._refund_result(p_org, v_existing.id);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if v_shift is null then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_status <> 'closed' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if p_amount_cents < 0 or p_tip_cents < 0
     or p_amount_cents::bigint + p_tip_cents = 0 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Lo ya reembolsado (bajo el candado de la cuenta: un reembolso simultáneo ya terminó).
  select count(*), coalesce(sum(r.amount_cents), 0), coalesce(sum(r.tip_cents), 0), coalesce(sum(r.tax_cents), 0)
    into v_count, v_amount, v_tips, v_taxes
    from public.refunds r
   where r.org_id = p_org and r.order_id = p_order;
  if v_amount + p_amount_cents > v_total or v_tips + p_tip_cents > v_tip then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  v_refund_tax := public._refund_tax(v_total, v_tax, v_amount, v_taxes, p_amount_cents);
  if v_refund_tax is null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if not v_can then
    -- Importe que vio el gerente: importe + propina (cabe en `integer`: no pasa de lo cobrado,
    -- pero si no cabe, ningún comprobante puede casar).
    v_seen := p_amount_cents::bigint + p_tip_cents;
    if v_seen <= 2147483647 then
      v_authorizer := public._consume_subject_authorization(
        p_org, v_member, p_authorization, 'sale.refund', p_order, v_version, true, v_reason, v_seen::integer
      );
    end if;
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  begin
    insert into public.refunds (org_id, branch_id, shift_id, order_id, position, method, amount_cents, tip_cents,
                                tax_cents, reason, request_id, created_by, authorized_by)
    values (p_org, p_branch, v_shift, p_order, (v_count + 1)::integer, p_method, p_amount_cents, p_tip_cents,
            v_refund_tax, v_reason, p_request_id, v_member, v_authorizer)
    returning id into v_id;
  exception when unique_violation then
    -- El mismo identificador se acaba de usar para reembolsar otra venta del negocio.
    raise exception 'conflict' using errcode = 'P0001';
  end;

  return public._refund_result(p_org, v_id);
end;
$$;

revoke all on function public.refund_order(uuid, uuid, uuid, integer, integer, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.refund_order(uuid, uuid, uuid, integer, integer, text, text, uuid, uuid) to authenticated;
