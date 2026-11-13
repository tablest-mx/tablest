-- Bloque 3B, arreglos de la revisión de la Tarea 5 (`pay_order`, 0027). Se aplica después
-- de la 0030. No cambia firmas, privilegios ni errores nuevos.
--
-- I1. Repetición con el mismo `p_request_id`: antes devolvía el resultado guardado sin
--     mirar el cuerpo. Ahora compara los pagos validados del cuerpo nuevo (ya normalizados:
--     referencia recortada, vacía = nula) con los guardados, POR POSICIÓN: método, importe,
--     propina, recibido y referencia (y por tanto también el número de pagos). Si son
--     idénticos devuelve lo guardado como antes (también con el turno ya cerrado; la
--     versión esperada no se mira, porque la pantalla que reintenta tiene la vieja). Si
--     difieren → `conflict`, sin escribir nada: la pantalla recarga y muestra la venta real,
--     en lugar de un cambio que no corresponde al dinero recibido. El cliente debe generar un
--     `request_id` nuevo cada vez que cambia el borrador del cobro.
--
-- M1. La referencia (terminal o transferencia) no acepta caracteres de control (tabulador,
--     saltos de línea, etc., `[[:cntrl:]]`), ni en las orillas: `invalid` en `pay_order` y
--     check en la tabla. El recorte sigue siendo solo de espacios (`btrim`), como en el resto
--     de los textos del sistema.
--
-- M4. El `exception when unique_violation` del cierre solo convierte en `conflict` la del
--     índice `orders_payment_request_idx` (el mismo identificador usado a la vez en otra
--     cuenta). Cualquier otra violación (p. ej. `orders_branch_folio_idx`, que el contador y
--     sus disparadores hacen inalcanzable) se vuelve a lanzar tal cual (23505), para que un
--     defecto no se esconda como un conflicto normal.
--
-- Límites conocidos, documentados y aceptados (solo alcanzables con `service_role`, que no
-- es de la API; los clientes no escriben estas tablas):
--   * M2. `folio_counters_guard` deja avanzar el contador de uno en uno sin venta: un
--     `update folio_counters set last_folio = last_folio + 1` del servidor deja un hueco.
--     "Sin huecos" lo garantiza `pay_order` (toma el folio y cierra en la misma transacción),
--     no el disparador.
--   * M3. El cierre directo (`update orders set status = 'closed'`) pasa por `orders_guard`,
--     que exige que los importes, las líneas, los pagos y el folio cuadren, pero NO que el
--     turno siga abierto ni que la versión suba en uno: eso lo exige `pay_order`.
--   * M5. Si se metió a mano un pago en una cuenta abierta, `pay_order` falla al insertar su
--     propia posición con un 23505 crudo de `unique (org_id, order_id, position)`, no con
--     `conflict`; la capa de aplicación trata los 23xxx inesperados como error.

-- ---------------------------------------------------------------------------
-- payments.reference: sin caracteres de control (M1)
-- ---------------------------------------------------------------------------

alter table public.payments drop constraint payments_reference_check;
alter table public.payments
  add constraint payments_reference_check check (
    reference is null
    or (reference = btrim(reference)
        and length(reference) between 1 and 60
        and reference !~ '[[:cntrl:]]')
  );

-- ---------------------------------------------------------------------------
-- pay_order (create or replace; misma firma y privilegios que en la 0027)
-- ---------------------------------------------------------------------------

-- Cobra y cierra una cuenta abierta (ver la cabecera de la 0027). `p_payments`: arreglo de
-- 0 a 20 objetos con EXACTAMENTE las llaves `{method, amount_cents, tip_cents,
-- received_cents, reference}` (`received_cents` y `reference` pueden faltar o ser nulos; una
-- llave desconocida es `invalid`). Devuelve {order_id, folio, version, total_cents,
-- tip_cents, change_cents, sent_round, closed_at}.
create or replace function public.pay_order(
  p_org uuid,
  p_branch uuid,
  p_order uuid,
  p_expected_version integer,
  p_payments jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member       uuid;
  v_n            integer;
  v_e            jsonb;
  v_method       text;
  v_amount       integer;
  v_tip          integer;
  v_received     integer;
  v_reference    text;
  v_methods      text[] := '{}';
  v_amounts      integer[] := '{}';
  v_tipss        integer[] := '{}';
  v_receiveds    integer[] := '{}';
  v_changes      integer[] := '{}';
  v_references   text[] := '{}';
  v_sum          bigint := 0;
  v_tips         bigint := 0;
  v_shift        uuid;
  v_shift_status text;
  v_status       text;
  v_version      integer;
  v_request      uuid;
  v_total        integer;
  v_round        integer;
  v_now          timestamptz;
  v_folio        integer;
  v_constraint   text;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'payment.take') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);

  -- Forma de la entrada (nada se toca todavía).
  if p_order is null or p_expected_version is null or p_request_id is null
     or p_payments is null or jsonb_typeof(p_payments) <> 'array' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_n := jsonb_array_length(p_payments);
  if v_n > 20 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  for i in 0 .. v_n - 1 loop
    v_e := p_payments -> i;
    if jsonb_typeof(v_e) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_e) k
                   where k not in ('method', 'amount_cents', 'tip_cents', 'received_cents', 'reference'))
       or jsonb_typeof(v_e -> 'method') is distinct from 'string' then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_method := v_e ->> 'method';
    v_amount := public._cents_arg(v_e -> 'amount_cents');
    v_tip := public._cents_arg(v_e -> 'tip_cents');
    v_received := public._cents_arg(v_e -> 'received_cents');
    if v_e -> 'reference' is null or jsonb_typeof(v_e -> 'reference') = 'null' then
      v_reference := null;
    elsif jsonb_typeof(v_e -> 'reference') = 'string' then
      v_reference := nullif(btrim(v_e ->> 'reference'), '');
      -- M1: sin tabuladores, saltos de línea ni otros caracteres de control.
      if v_reference ~ '[[:cntrl:]]' then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    else
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    if v_method not in ('cash', 'card', 'transfer')
       or v_amount is null or v_tip is null
       or v_amount::bigint + v_tip = 0
       or length(v_reference) > 60
       or (v_method = 'cash'
           and (v_received is null or v_received::bigint < v_amount::bigint + v_tip or v_reference is not null))
       or (v_method <> 'cash' and v_received is not null) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_methods := v_methods || v_method;
    v_amounts := v_amounts || v_amount;
    v_tipss := v_tipss || v_tip;
    v_receiveds := v_receiveds || v_received;
    v_changes := v_changes || case when v_method = 'cash' then v_received - v_amount - v_tip else 0 end;
    v_references := v_references || v_reference;
    v_sum := v_sum + v_amount;
    v_tips := v_tips + v_tip;
  end loop;

  -- Turno `for share` y cuenta `for update`, de ESTA sucursal. `shift_id` es inmutable:
  -- leerlo antes de bloquear la cuenta es seguro.
  select o.shift_id into v_shift
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s
   where s.org_id = p_org and s.id = v_shift
     for share;
  select o.status, o.version, o.payment_request_id, o.total_cents
    into v_status, v_version, v_request, v_total
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Idempotencia: el MISMO cobro repetido (doble clic, reintento de red) devuelve lo mismo;
  -- el mismo identificador con otros pagos es conflict (I1).
  if v_status = 'closed' then
    if v_request = p_request_id then
      if (select coalesce(jsonb_agg(jsonb_build_array(p.method, p.amount_cents, p.tip_cents,
                                                      p.received_cents, p.reference)
                                    order by p.position), '[]'::jsonb)
            from public.payments p
           where p.org_id = p_org and p.order_id = p_order)
         is distinct from
         (select coalesce(jsonb_agg(jsonb_build_array(u.method, u.amount, u.tip, u.received, u.reference)
                                    order by u.pos), '[]'::jsonb)
            from unnest(v_methods, v_amounts, v_tipss, v_receiveds, v_references)
                   with ordinality as u(method, amount, tip, received, reference, pos)) then
        raise exception 'conflict' using errcode = 'P0001';
      end if;
      return public._paid_result(p_org, p_order);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.orders o
     where o.org_id = p_org and o.payment_request_id = p_request_id
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order and i.status = 'active'
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if v_sum <> v_total then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Una sola hora para el envío y el cierre: así la repetición sabe qué ronda mandó el cobro.
  v_now := clock_timestamp();

  -- Lo pendiente va a cocina con la ronda siguiente (la regla de `send_to_kitchen`).
  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order and i.status = 'active' and i.sent_at is null
  ) then
    select coalesce(max(i.round), 0) + 1 into v_round
      from public.order_items i
     where i.org_id = p_org and i.order_id = p_order;
    update public.order_items i
       set sent_at = v_now, round = v_round
     where i.org_id = p_org and i.order_id = p_order
       and i.status = 'active' and i.sent_at is null;
  end if;

  insert into public.payments (org_id, branch_id, shift_id, order_id, position, method, amount_cents,
                               tip_cents, received_cents, change_cents, reference, created_by, created_at)
  select p_org, p_branch, v_shift, p_order, u.pos::integer, u.method, u.amount, u.tip, u.received, u.change,
         u.reference, v_member, v_now
    from unnest(v_methods, v_amounts, v_tipss, v_receiveds, v_changes, v_references)
           with ordinality as u(method, amount, tip, received, change, reference, pos);

  -- El contador de folio es lo último que se bloquea.
  insert into public.folio_counters as c (org_id, branch_id, last_folio)
  values (p_org, p_branch, 1)
  on conflict (org_id, branch_id) do update set last_folio = c.last_folio + 1
  returning c.last_folio into v_folio;

  begin
    update public.orders
       set status = 'closed',
           folio = v_folio,
           closed_at = v_now,
           closed_by = v_member,
           tip_cents = v_tips::integer,
           payment_request_id = p_request_id,
           version = v_version + 1
     where org_id = p_org and id = p_order;
  exception when unique_violation then
    -- M4: solo el índice del identificador es una repetición en otra cuenta; cualquier otra
    -- violación (folio duplicado, por ejemplo) es un defecto y sale tal cual.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'orders_payment_request_idx' then
      -- El mismo identificador se acaba de usar para cobrar otra cuenta del negocio.
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    raise;
  end;

  return public._paid_result(p_org, p_order);
end;
$$;

revoke all on function public.pay_order(uuid, uuid, uuid, integer, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.pay_order(uuid, uuid, uuid, integer, jsonb, uuid) to authenticated;
