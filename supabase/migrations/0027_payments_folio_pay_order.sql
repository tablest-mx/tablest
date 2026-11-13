-- Bloque 3B, Tarea 5: pagos (`payments`), folio consecutivo por sucursal (`folio_counters`)
-- y cobro atómico e idempotente (`pay_order`).
--
-- Cobro (especificación del Bloque 3B, sección 2.4). `pay_order` cobra y CIERRA la cuenta
-- en una sola transacción: no existe el pago parcial guardado. El pago dividido llega
-- completo, de 1 a 20 pagos (ninguno solo si el total es 0), y la suma de sus importes
-- debe ser EXACTAMENTE `orders.total_cents` (el total congelado de la versión que el cajero
-- vio; aquí no se recalcula nada). La propina va aparte en cada pago y no entra en el total;
-- `orders.tip_cents` es la suma de las propinas de los pagos. Pagar de más solo existe en
-- efectivo y sale como cambio.
--
-- Orden, dentro de `pay_order` (bloqueo del bloque: turno → cuenta → contador de folio):
--   1. permiso `payment.take` (forbidden) y sucursal del negocio (forbidden);
--   2. forma de la entrada (invalid), sin tocar nada;
--   3. turno de la cuenta `for share` y la cuenta `for update` (de esa sucursal: not_found);
--   4. IDEMPOTENCIA: cuenta ya `closed` con el mismo `p_request_id` → el mismo resultado,
--      sin escribir, aunque su turno ya se haya cerrado; `closed` con otro identificador o
--      `cancelled` → conflict; identificador ya usado en OTRA cuenta del negocio → conflict
--      (también ante dos cuentas cobradas a la vez con el mismo: índice único);
--   5. turno no abierto → no_open_shift; versión distinta → stale; sin líneas activas →
--      conflict (se cancela, no se cobra); Σ importes ≠ total → invalid;
--   6. envía a cocina las líneas activas pendientes con la ronda siguiente (como
--      `send_to_kitchen`: una venta cerrada ya no se puede enviar), inserta los pagos con el
--      turno de la cuenta, toma el folio y cierra con versión + 1.
--
-- Folio: `insert ... on conflict (org_id, branch_id) do update set last_folio = last_folio
-- + 1`, dentro de la transacción. Consecutivo por sucursal desde 1, sin duplicados (el
-- candado de la fila serializa los cobros de la sucursal; es lo último que se bloquea) y
-- sin huecos (si el cobro falla, el contador se deshace con él). Las cuentas canceladas no
-- consumen folio.
--
-- Invariantes EN LA BASE (valen también para `service_role`):
--   * `orders_status_ck`: `closed` exige `folio`, `closed_at`, `closed_by` y
--     `payment_request_id`; `open` y `cancelled` los llevan nulos y `tip_cents = 0`.
--   * `orders_guard`, transición `open → closed`: no cambia ningún importe ni el cliente;
--     hay al menos una línea activa y ninguna pendiente de cocina; cada línea activa lleva
--     el impuesto de su neto y Σ de las líneas activas = `gross_cents`, `discount_cents` y
--     `tax_cents` de la cuenta (verificación pedida por la revisión de la Tarea 3, M2);
--     `subtotal = total − tax`; Σ importes de los pagos = `total_cents`; Σ propinas =
--     `tip_cents`; y el folio es el último que dio el contador de su sucursal.
--     `open → cancelled` exige que la cuenta no tenga pagos.
--   * `payments_guard`: solo inserción, sobre una cuenta `open`, con el turno y la sucursal
--     de la cuenta y el turno abierto; nunca se edita ni se borra (salvo la cascada de
--     `orgs`). Las reglas por método son checks de la tabla.
--   * `folio_counters_guard`: nace en 1, solo avanza de uno en uno y no se borra.
-- Tras cerrar, la cuenta, sus líneas, opciones y ajustes ya eran inmutables por sus propios
-- disparadores (estado distinto de `open`); los pagos lo son por el suyo.
--
-- Errores (message exacto, ninguno nuevo): forbidden (42501); invalid, not_found, stale,
-- conflict, no_open_shift (P0001).

-- ---------------------------------------------------------------------------
-- orders: columnas del cierre
-- ---------------------------------------------------------------------------

alter table public.orders
  add column tip_cents          integer not null default 0 check (tip_cents >= 0),
  add column folio              integer check (folio >= 1),
  add column closed_by          uuid,
  add column payment_request_id uuid,
  add constraint orders_closed_by_fk
    foreign key (org_id, closed_by) references public.memberships (org_id, id);

-- Cada estado lleva exactamente sus datos (amplía la regla de la 0016). Ninguna cuenta
-- existente está cerrada (no había cómo cerrarla), así que todas la cumplen sin relleno.
alter table public.orders drop constraint orders_status_ck;
alter table public.orders
  add constraint orders_status_ck check (
    (status = 'open'
      and closed_at is null and cancelled_by is null and cancelled_at is null
      and cancel_reason is null
      and folio is null and closed_by is null and payment_request_id is null and tip_cents = 0)
    or
    (status = 'cancelled'
      and closed_at is null and cancelled_by is not null and cancelled_at is not null
      and cancel_reason is not null
      and folio is null and closed_by is null and payment_request_id is null and tip_cents = 0)
    or
    (status = 'closed'
      and closed_at is not null and cancelled_by is null and cancelled_at is null
      and cancel_reason is null
      and folio is not null and closed_by is not null and payment_request_id is not null)
  );

create unique index orders_branch_folio_idx
  on public.orders (org_id, branch_id, folio) where folio is not null;
create unique index orders_payment_request_idx
  on public.orders (org_id, payment_request_id) where payment_request_id is not null;

-- ---------------------------------------------------------------------------
-- payments
-- ---------------------------------------------------------------------------

-- Un pago de un cobro. `amount_cents` es lo aplicado a la venta; la propina va aparte en la
-- misma fila. Efectivo: `received_cents >= amount + tip` y `change = received − amount −
-- tip`, sin referencia. Terminal y transferencia: sin recibido, cambio 0 y referencia
-- opcional (autorización de la terminal o clave de rastreo, hasta 60 caracteres).
-- `position` es el lugar del pago en su cobro (1 a 20): el orden en que el cajero lo capturó.
create table public.payments (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs (id) on delete cascade,
  branch_id      uuid not null,
  shift_id       uuid not null,
  order_id       uuid not null,
  position       integer not null check (position between 1 and 20),
  method         text not null check (method in ('cash', 'card', 'transfer')),
  amount_cents   integer not null check (amount_cents >= 0),
  tip_cents      integer not null default 0 check (tip_cents >= 0),
  received_cents integer check (received_cents >= 0),
  change_cents   integer not null default 0 check (change_cents >= 0),
  reference      text
    check (reference is null or (reference = btrim(reference) and length(reference) between 1 and 60)),
  created_by     uuid not null,
  created_at     timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  unique (org_id, order_id, position),
  foreign key (org_id, branch_id)  references public.branches (org_id, id),
  foreign key (org_id, shift_id)   references public.shifts (org_id, id),
  -- Cuelga de su cuenta como las líneas (la cuenta solo se borra en la cascada de `orgs`).
  foreign key (org_id, order_id)   references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, created_by) references public.memberships (org_id, id),
  constraint payments_positive_ck check (amount_cents::bigint + tip_cents > 0),
  constraint payments_method_ck check (
    (method = 'cash'
      and received_cents is not null
      and received_cents::bigint >= amount_cents::bigint + tip_cents
      and change_cents::bigint = received_cents::bigint - amount_cents - tip_cents
      and reference is null)
    or
    (method in ('card', 'transfer')
      and received_cents is null and change_cents = 0)
  )
);
create index payments_org_order_idx on public.payments (org_id, order_id, position);
create index payments_org_shift_idx on public.payments (org_id, shift_id, created_at);

-- Solo inserción, sobre una cuenta ABIERTA, con el turno y la sucursal de esa cuenta y con
-- el turno abierto. Nunca se edita ni se borra; borrar solo en la cascada de `orgs`.
create function public.payments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status       text;
  v_branch       uuid;
  v_shift        uuid;
  v_shift_status text;
begin
  if tg_op = 'INSERT' then
    select o.status, o.branch_id, o.shift_id into v_status, v_branch, v_shift
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id
       for share;
    -- Cuenta inexistente: la rechaza la clave foránea.
    if found then
      if v_status <> 'open' then
        raise exception 'conflict' using errcode = 'P0001';
      end if;
      if v_branch <> new.branch_id or v_shift <> new.shift_id then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    end if;
    select s.status into v_shift_status
      from public.shifts s
     where s.org_id = new.org_id and s.id = new.shift_id
       for share;
    if found and v_shift_status <> 'open' then
      raise exception 'no_open_shift' using errcode = 'P0001';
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

create trigger payments_guard
  before insert or update or delete on public.payments
  for each row execute function public.payments_guard();

-- ---------------------------------------------------------------------------
-- folio_counters
-- ---------------------------------------------------------------------------

-- Último folio dado en cada sucursal. Solo lo escribe `pay_order`.
create table public.folio_counters (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  branch_id  uuid not null,
  last_folio integer not null check (last_folio >= 1),
  primary key (org_id, branch_id),
  foreign key (org_id, branch_id) references public.branches (org_id, id)
);

-- Nace en 1 y solo avanza de uno en uno (también para `service_role`): nadie salta, repite
-- ni reinicia una serie. No se borra salvo en la cascada de `orgs`.
create function public.folio_counters_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.last_folio <> 1 then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if new.org_id <> old.org_id
       or new.branch_id <> old.branch_id
       or new.last_folio <> old.last_folio + 1 then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if not exists (select 1 from public.orgs o where o.id = old.org_id) then
    return old;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

create trigger folio_counters_guard
  before insert or update or delete on public.folio_counters
  for each row execute function public.folio_counters_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.payments, public.folio_counters from public, anon, authenticated;
grant all on table public.payments, public.folio_counters to service_role;
grant select on public.payments, public.folio_counters to authenticated;

alter table public.payments enable row level security;
alter table public.folio_counters enable row level security;

create policy payments_select on public.payments
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

create policy folio_counters_select on public.folio_counters
  for select to authenticated
  using (org_id in (select public.auth_org_ids()));

-- ---------------------------------------------------------------------------
-- orders_guard: el cierre solo con pagos que cuadran
-- ---------------------------------------------------------------------------

-- Igual que en la 0016 (identidad, cuenta cerrada o cancelada inmutable, versión que no
-- baja), más las dos transiciones de estado:
--   * `open → closed`: ver la cabecera. Todo lo que se compara ya está escrito en esta
--     transacción (pagos, envío a cocina, contador), y el que cierra tiene la cuenta
--     bloqueada.
--   * `open → cancelled`: sin pagos.
create or replace function public.orders_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status       text;
  v_branch       uuid;
  v_table_branch uuid;
  v_lines        bigint;
  v_pending      bigint;
  v_bad_tax      bigint;
  v_gross        bigint;
  v_discount     bigint;
  v_tax          bigint;
  v_paid         bigint;
  v_tips         bigint;
  v_folio        integer;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'open' or new.version <> 1 then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- `for share`: un cierre de turno concurrente espera a este insert (o al revés).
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
    if new.table_id is not null then
      select t.branch_id into v_table_branch
        from public.dining_tables t
       where t.org_id = new.org_id and t.id = new.table_id;
      if found and v_table_branch <> new.branch_id then
        raise exception 'invalid' using errcode = 'P0001';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  if old.status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.shift_id <> old.shift_id
     or new.kind <> old.kind
     or new.table_id is distinct from old.table_id
     or new.takeout_number is distinct from old.takeout_number
     or new.split_from_order_id is distinct from old.split_from_order_id
     or new.opened_by <> old.opened_by
     or new.opened_at <> old.opened_at
     or new.version < old.version then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if new.status = 'cancelled' then
    if exists (select 1 from public.payments p where p.org_id = old.org_id and p.order_id = old.id) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
  elsif new.status = 'closed' then
    -- Los importes de la venta y el cliente no cambian en el cierre.
    if new.gross_cents <> old.gross_cents
       or new.discount_cents <> old.discount_cents
       or new.subtotal_cents <> old.subtotal_cents
       or new.tax_cents <> old.tax_cents
       or new.total_cents <> old.total_cents
       or new.subtotal_cents <> new.total_cents - new.tax_cents
       or new.customer_name is distinct from old.customer_name
       or new.customer_id is distinct from old.customer_id
       or new.authorized_by is distinct from old.authorized_by then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- Las líneas activas cuadran con la cuenta y ya están todas en cocina.
    select count(*),
           count(*) filter (where i.sent_at is null),
           count(*) filter (where i.tax_cents
                                  <> public._line_tax((i.line_total_cents - i.discount_cents)::bigint,
                                                      i.tax_rate_bps, i.tax_kind)),
           coalesce(sum(i.line_total_cents), 0),
           coalesce(sum(i.discount_cents), 0),
           coalesce(sum(i.tax_cents), 0)
      into v_lines, v_pending, v_bad_tax, v_gross, v_discount, v_tax
      from public.order_items i
     where i.org_id = old.org_id and i.order_id = old.id and i.status = 'active';
    if v_lines = 0 or v_pending > 0 or v_bad_tax > 0
       or v_gross <> new.gross_cents
       or v_discount <> new.discount_cents
       or v_tax <> new.tax_cents then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- Los pagos suman el total y sus propinas, la propina de la cuenta.
    select coalesce(sum(p.amount_cents), 0), coalesce(sum(p.tip_cents), 0)
      into v_paid, v_tips
      from public.payments p
     where p.org_id = old.org_id and p.order_id = old.id;
    if v_paid <> new.total_cents or v_tips <> new.tip_cents then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- El folio es el último que dio el contador de la sucursal.
    select c.last_folio into v_folio
      from public.folio_counters c
     where c.org_id = old.org_id and c.branch_id = old.branch_id;
    if v_folio is null or v_folio <> new.folio then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Funciones internas (sin `execute` para anon ni authenticated)
-- ---------------------------------------------------------------------------

-- Un importe en centavos dentro de un objeto JSON de pago: nulo si falta o es `null`; si
-- no, debe ser un número entero entre 0 y 100,000,000 (tope de cualquier importe contado).
-- Cualquier otra cosa (texto, decimales, negativo, enorme) es `invalid`.
create function public._cents_arg(p_value jsonb)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v numeric;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_value) <> 'number' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v := (p_value #>> '{}')::numeric;
  if v <> trunc(v) or v < 0 or v > 100000000 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  return v::integer;
end;
$$;

-- Resultado de una cuenta cobrada, leído de lo guardado: lo devuelven el cobro y su
-- repetición con el mismo identificador, así que son idénticos. `change_cents` es la suma
-- del cambio de sus pagos; `sent_round` la ronda que el cobro mandó a cocina (las líneas
-- enviadas a la misma hora del cierre), nula si no había pendientes.
create function public._paid_result(p_org uuid, p_order uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'order_id', o.id,
           'folio', o.folio,
           'version', o.version,
           'total_cents', o.total_cents,
           'tip_cents', o.tip_cents,
           'change_cents', (select coalesce(sum(p.change_cents), 0)
                              from public.payments p
                             where p.org_id = o.org_id and p.order_id = o.id),
           'sent_round', (select max(i.round)
                            from public.order_items i
                           where i.org_id = o.org_id and i.order_id = o.id and i.sent_at = o.closed_at),
           'closed_at', o.closed_at
         )
    from public.orders o
   where o.org_id = p_org and o.id = p_order and o.status = 'closed';
$$;

revoke all on function public._cents_arg(jsonb) from public, anon, authenticated;
revoke all on function public._paid_result(uuid, uuid) from public, anon, authenticated;
grant execute on function public._cents_arg(jsonb) to service_role;
grant execute on function public._paid_result(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- pay_order
-- ---------------------------------------------------------------------------

-- Cobra y cierra una cuenta abierta (ver la cabecera). `p_payments`: arreglo de 0 a 20
-- objetos con EXACTAMENTE las llaves `{method, amount_cents, tip_cents, received_cents,
-- reference}` (`received_cents` y `reference` pueden faltar o ser nulos; una llave
-- desconocida es `invalid`, para que un error de escritura nunca se ignore en silencio).
-- Devuelve {order_id, folio, version, total_cents, tip_cents, change_cents, sent_round,
-- closed_at}.
create function public.pay_order(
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

  -- Idempotencia: el mismo cobro repetido (doble clic, reintento de red) devuelve lo mismo.
  if v_status = 'closed' then
    if v_request = p_request_id then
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
    -- El mismo identificador se acaba de usar para cobrar otra cuenta del negocio.
    raise exception 'conflict' using errcode = 'P0001';
  end;

  return public._paid_result(p_org, p_order);
end;
$$;

revoke all on function public.pay_order(uuid, uuid, uuid, integer, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.pay_order(uuid, uuid, uuid, integer, jsonb, uuid) to authenticated;
