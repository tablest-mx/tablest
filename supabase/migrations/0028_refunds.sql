-- Bloque 3B, Tarea 6: reembolsos por monto de ventas cobradas (`refunds`, `refund_order`).
--
-- Reembolso (especificación del Bloque 3B, sección 2.5). Parcial o total, POR MONTO: no
-- devuelve productos. La venta no cambia (sigue `closed`, inmutable); "reembolsada parcial
-- o totalmente" se deriva de `refunds`. El dinero sale del turno ABIERTO de la sucursal en
-- ese momento, que puede no ser el de la venta (se puede reembolsar una venta de un turno ya
-- cerrado, sin límite de días), y resta de su esperado en el corte (Tarea 7). El método de
-- devolución es libre: se puede devolver en efectivo lo cobrado con terminal.
--
-- Orden, dentro de `refund_order` (bloqueo del bloque: turno → cuenta):
--   1. `payment.take` (forbidden); `sale.refund` o un comprobante (sin ninguno: forbidden);
--      sucursal del negocio (forbidden); forma de la entrada (invalid), sin tocar nada;
--   2. turno abierto de la sucursal `for share` y la cuenta `for update` (de esa sucursal:
--      not_found). Bloquear una venta cerrada no la modifica: solo serializa sus reembolsos;
--   3. IDEMPOTENCIA: el mismo `p_request_id` en esta cuenta devuelve el mismo reembolso, sin
--      escribir (aunque ya no haya turno abierto); en otra cuenta del negocio, conflict
--      (también ante dos a la vez: índice único);
--   4. sin turno abierto → no_open_shift; cuenta no `closed` → conflict; importes negativos
--      o ambos 0 → invalid; más que lo que queda por devolver (`total − reembolsado`, `tip −
--      propina reembolsada`) → conflict;
--   5. canje del comprobante (si no hay `sale.refund`) atado a la cuenta, a la versión de la
--      venta cerrada, al motivo y a `importe + propina`; es lo último antes de escribir, así
--      que un rechazo no lo gasta;
--   6. inserta el reembolso en el turno abierto.
--
-- Impuesto del reembolso (`_refund_tax`): proporcional, `(importe × tax + total / 2) /
-- total` (mitades hacia arriba), TOPADO a lo que queda del impuesto de la venta; el que
-- completa el total se lleva el residuo. El tope evita que muchos reembolsos chicos
-- redondeados hacia arriba sumen más impuesto que la venta (y dejen el último negativo):
-- una venta reembolsada entera devuelve EXACTAMENTE su `tax_cents`.
--
-- Invariantes EN LA BASE (`refunds_guard`, valen también para `service_role`): solo
-- inserción; sobre una cuenta `closed` de la misma sucursal; en un turno abierto de esa
-- sucursal; `position` = siguiente de la cuenta; los acumulados no pasan de lo cobrado; el
-- impuesto es el de `_refund_tax`. Nunca se edita ni se borra (salvo la cascada de `orgs`).
--
-- Errores (message exacto, ninguno nuevo): forbidden (42501); invalid, not_found, conflict,
-- no_open_shift (P0001).

-- ---------------------------------------------------------------------------
-- refunds
-- ---------------------------------------------------------------------------

-- Un reembolso de una venta. `amount_cents` es lo devuelto de la venta y `tip_cents` lo
-- devuelto de la propina (van aparte, como en `payments`); `tax_cents` es el impuesto que
-- contiene `amount_cents`. `shift_id` es el turno en el que SALE el dinero. `position` es el
-- lugar del reembolso en su venta (1, 2, ...): ordena sin depender de la hora.
create table public.refunds (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  branch_id     uuid not null,
  shift_id      uuid not null,
  order_id      uuid not null,
  position      integer not null check (position >= 1),
  method        text not null check (method in ('cash', 'card', 'transfer')),
  amount_cents  integer not null check (amount_cents >= 0),
  tip_cents     integer not null default 0 check (tip_cents >= 0),
  tax_cents     integer not null default 0 check (tax_cents >= 0),
  reason        text not null
    check (reason = btrim(reason) and length(reason) between 1 and 200),
  request_id    uuid not null,
  created_by    uuid not null,
  authorized_by uuid,
  created_at    timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  unique (org_id, request_id),
  unique (org_id, order_id, position),
  foreign key (org_id, branch_id)     references public.branches (org_id, id),
  foreign key (org_id, shift_id)      references public.shifts (org_id, id),
  -- Cuelga de su venta como los pagos (la cuenta solo se borra en la cascada de `orgs`).
  foreign key (org_id, order_id)      references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, created_by)    references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  constraint refunds_positive_ck check (amount_cents::bigint + tip_cents > 0),
  constraint refunds_tax_ck check (tax_cents <= amount_cents)
);
create index refunds_org_shift_idx on public.refunds (org_id, shift_id, created_at);

-- ---------------------------------------------------------------------------
-- Impuesto del reembolso (interna)
-- ---------------------------------------------------------------------------

-- Impuesto de un reembolso de `p_amount` sobre una venta de total `p_total` e impuesto
-- `p_tax`, cuando ya se reembolsaron `p_prior_amount` con impuesto `p_prior_tax`:
--   * importe 0 (solo propina): 0;
--   * completa el total: el residuo, `p_tax − p_prior_tax`;
--   * si no: `(p_amount × p_tax + p_total / 2) / p_total`, topado a `p_tax − p_prior_tax`.
-- Nulo si los datos no son coherentes (pasa del total o del impuesto): quien la llama lo
-- trata como `invalid` o `conflict`.
create function public._refund_tax(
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
         or p_amount is null or p_amount < 0
         or p_prior_amount + p_amount > p_total or p_prior_tax > p_tax then null
    when p_amount = 0 then 0
    when p_prior_amount + p_amount = p_total then (p_tax - p_prior_tax)::integer
    else least((p_amount::bigint * p_tax + p_total / 2) / p_total, p_tax - p_prior_tax)::integer
  end;
$$;

revoke all on function public._refund_tax(integer, integer, bigint, bigint, integer) from public, anon, authenticated;
grant execute on function public._refund_tax(integer, integer, bigint, bigint, integer) to service_role;

-- ---------------------------------------------------------------------------
-- refunds_guard
-- ---------------------------------------------------------------------------

-- Solo inserción, sobre una venta CERRADA de la misma sucursal, en un turno ABIERTO de esa
-- sucursal, en la posición siguiente, sin pasar de lo cobrado y con el impuesto de
-- `_refund_tax`. Bloquea el turno (`for share`, como los pagos y los movimientos: un cierre
-- de turno concurrente espera) y la venta (`for update`: dos reembolsos de la misma venta,
-- también directos con `service_role`, se hacen uno tras otro y el segundo ve al primero).
-- Nunca se edita ni se borra; borrar solo en la cascada de `orgs`.
create function public.refunds_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift_status text;
  v_shift_branch uuid;
  v_status       text;
  v_branch       uuid;
  v_total        integer;
  v_tax          integer;
  v_tip          integer;
  v_count        bigint;
  v_amount       bigint;
  v_tips         bigint;
  v_taxes        bigint;
begin
  if tg_op = 'INSERT' then
    select s.status, s.branch_id into v_shift_status, v_shift_branch
      from public.shifts s
     where s.org_id = new.org_id and s.id = new.shift_id
       for share;
    if found then
      if v_shift_status <> 'open' then
        raise exception 'no_open_shift' using errcode = 'P0001';
      end if;
      if v_shift_branch <> new.branch_id then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    end if;  -- turno inexistente: lo rechaza la clave foránea

    select o.status, o.branch_id, o.total_cents, o.tax_cents, o.tip_cents
      into v_status, v_branch, v_total, v_tax, v_tip
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id
       for update;
    if not found then
      return new;  -- cuenta inexistente: la rechaza la clave foránea
    end if;
    if v_status <> 'closed' then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    if v_branch <> new.branch_id then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    select count(*), coalesce(sum(r.amount_cents), 0), coalesce(sum(r.tip_cents), 0), coalesce(sum(r.tax_cents), 0)
      into v_count, v_amount, v_tips, v_taxes
      from public.refunds r
     where r.org_id = new.org_id and r.order_id = new.order_id;
    if new.position <> v_count + 1
       or v_amount + new.amount_cents > v_total
       or v_tips + new.tip_cents > v_tip then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    if new.tax_cents is distinct from public._refund_tax(v_total, v_tax, v_amount, v_taxes, new.amount_cents) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger refunds_guard
  before insert or update or delete on public.refunds
  for each row execute function public.refunds_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.refunds from public, anon, authenticated;
grant all on table public.refunds to service_role;
grant select on public.refunds to authenticated;

alter table public.refunds enable row level security;

create policy refunds_select on public.refunds
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- Resultado de un reembolso (interna)
-- ---------------------------------------------------------------------------

-- Lo devuelven el reembolso y su repetición con el mismo identificador, leído de lo
-- guardado, así que son idénticos: los acumulados de la venta HASTA este reembolso
-- (incluido), aunque después haya otros.
create function public._refund_result(p_org uuid, p_refund uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'refund_id', r.id,
           'order_id', r.order_id,
           'refunded_cents', sum(p.amount_cents),
           'refunded_tip_cents', sum(p.tip_cents),
           'remaining_cents', o.total_cents - sum(p.amount_cents)
         )
    from public.refunds r
    join public.orders o on o.org_id = r.org_id and o.id = r.order_id
    join public.refunds p on p.org_id = r.org_id and p.order_id = r.order_id and p.position <= r.position
   where r.org_id = p_org and r.id = p_refund
   group by r.id, r.order_id, o.total_cents;
$$;

revoke all on function public._refund_result(uuid, uuid) from public, anon, authenticated;
grant execute on function public._refund_result(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- refund_order
-- ---------------------------------------------------------------------------

-- Reembolsa por monto una venta cobrada (ver la cabecera). Requiere `payment.take` y,
-- además, `sale.refund` o un comprobante de gerente de `sale.refund` cuyo sujeto sea ESTA
-- cuenta, de la versión de la venta cerrada, con el MISMO motivo y con el importe
-- `p_amount_cents + p_tip_cents` (lo que la pantalla le mostró al gerente).
-- Devuelve {refund_id, order_id, refunded_cents, refunded_tip_cents, remaining_cents}.
create function public.refund_order(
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
  v_existing   uuid;
  v_ex_order   uuid;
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

  -- Forma de la entrada (nada se toca todavía).
  if p_order is null or p_request_id is null
     or p_method is null or p_method not in ('cash', 'card', 'transfer')
     or v_reason is null or length(v_reason) not between 1 and 200 then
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

  -- Idempotencia: el mismo reembolso repetido (doble clic, reintento de red) devuelve lo
  -- mismo; el identificador ya usado en otra venta es conflict.
  select r.id, r.order_id into v_existing, v_ex_order
    from public.refunds r
   where r.org_id = p_org and r.request_id = p_request_id;
  if found then
    if v_ex_order = p_order then
      return public._refund_result(p_org, v_existing);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if v_shift is null then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_status <> 'closed' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_tip_cents is null
     or p_amount_cents < 0 or p_tip_cents < 0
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
