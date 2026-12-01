-- Clientes y sellos, Etapa 2 (canje real): el cajero regala en la cuenta una pieza al cliente
-- ligado con una fila `reward` en `order_adjustments`; `_recalc_order` la calcula ANTES de las
-- promociones; el cobro descuenta los sellos (falla cerrada); el reembolso total los devuelve.
-- No reescribe `pay_order`, `refund_order`, `orders_guard`, `apply_discount`/`remove_promotion`
-- ni `set_order_customer_link`: todo entra por disparadores nuevos o por `create or replace` de
-- funciones listadas en el plan (cada copia dice de dónde sale y qué cambia).
--
-- Reglas (spec 2026-11-30-clientes-recompensas-design.md y plan 2026-12-01 de la Etapa 2):
--   * Todo sale de `loyalty_programs`: ningún número fijo en código. Canje antes de promociones;
--     pieza gratis = base + opciones de grupos obligatorios (extras se cobran); con
--     `reward_cap_cents` se cobra la diferencia (`least(unit, cap)`).
--   * Los sellos de la venta en curso NO canjean en ella: `same_sale_redeem` se ignora (su
--     interruptor queda deshabilitado en `/clientes/programa`).
--   * La fila `reward` es la reserva mientras la cuenta esté abierta; copia `stamps_cost` y
--     `cap_cents` del programa al canjear: cambiar el programa después no la afecta.
--   * `_recalc_order` no lee tablas de lealtad: solo `item_id` y `cap_cents` de las filas
--     `reward`, y nunca las borra (sin pieza válida quedan con importe 0).
--   * Producto cuya pieza vale $0 no se canjea. Quitar un canje solo pide `order.manage`.
--   * Varios canjes en una venta → una sola fila `redeem_reversal` con la suma. Una venta de
--     total $0 no se reembolsa por monto (corrección con `loyalty_adjust`); sí cuenta en reportes.
--   * Orden de candados: turno → cuenta → folio (solo cobro) → cliente. Nada que tenga el
--     candado del cliente pide después una cuenta.
--   * Falla cerrada solo para el débito del canje al cerrar; acumulación y reversas siguen en
--     falla abierta. Todo insert del libro desde disparador lleva `on conflict do nothing`.
--   * `access_log` nunca lleva teléfono.
--
-- Cada sección la escribe una tarea del plan; ninguna escribe fuera de la suya.

-- === Sección 1: esquema — columnas de canje, checks, guardia y bloqueo del cliente ===

-- Columnas del canje. Nacen nulas: las filas existentes (también las de cuentas cerradas,
-- inmutables) cumplen las ramas viejas del check sin relleno ni desactivar guardias.
--   * `item_id`: la línea regalada. Borrar la línea sin enviar (`remove_item`) borra el canje.
--   * `customer_id`: el cliente al que se le reservan los sellos.
--   * `stamps_cost`: sellos que costó, copiados del programa al canjear.
alter table public.order_adjustments
  add column item_id     uuid,
  add column customer_id uuid,
  add column stamps_cost integer check (stamps_cost between 1 and 100),
  add constraint order_adjustments_item_fk foreign key (org_id, item_id)
    references public.order_items (org_id, id) on delete cascade,
  add constraint order_adjustments_customer_fk foreign key (org_id, customer_id)
    references public.customers (org_id, id);

-- Tipos: los tres de 0025 (sin columnas de canje) más `reward`. El check en línea de `kind` de
-- 0025 (`order_adjustments_kind_check`) se borra: `order_adjustments_kind_ck` ya enumera los tipos.
alter table public.order_adjustments
  drop constraint order_adjustments_kind_check,
  drop constraint order_adjustments_kind_ck,
  add constraint order_adjustments_kind_ck check (
    (kind = 'promotion'
      and promotion_id is not null and name_snapshot is not null
      and percent_bps is null and value_cents is null and reason is null
      and created_by is null and authorized_by is null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    (kind = 'discount'
      and promotion_id is null and name_snapshot is null
      and ((percent_bps is null) <> (value_cents is null))
      and reason is not null and created_by is not null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    (kind = 'promotion_removed'
      and promotion_id is not null and name_snapshot is not null
      and amount_cents = 0
      and percent_bps is null and value_cents is null
      and reason is not null and created_by is not null
      and item_id is null and customer_id is null and stamps_cost is null)
    or
    -- Motivo opcional (lo pide el canje con PIN de gerente).
    (kind = 'reward'
      and item_id is not null and customer_id is not null and stamps_cost is not null
      and name_snapshot is not null and created_by is not null
      and promotion_id is null and percent_bps is null and value_cents is null)
  );

-- Tope: el del descuento como en 0026:90-96; el canje lleva el tope del programa copiado al
-- canjear (o nulo), con o sin autorizador; los demás tipos, sin tope.
alter table public.order_adjustments
  drop constraint order_adjustments_cap_ck,
  add constraint order_adjustments_cap_ck check (
    case when kind = 'discount' then (cap_cents is null) = (authorized_by is null)
         when kind = 'reward' then true
         else cap_cents is null
    end
  );

create index order_adjustments_reward_customer_idx
  on public.order_adjustments (org_id, customer_id) where kind = 'reward';
create index order_adjustments_reward_item_idx
  on public.order_adjustments (order_id, item_id) where kind = 'reward';

-- Copia de 0026:100-155; cambios: `item_id`, `customer_id` y `stamps_cost` entre las columnas
-- que no cambian (con la cuenta abierta lo único que cambia de una fila es `amount_cents`).
create or replace function public.order_adjustments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;
    end if;
    select o.status into v_status
      from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
    if v_status is distinct from 'open' then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select o.status into v_status
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id
       for share;
    -- Cuenta inexistente: la rechaza la clave foránea.
    if found and v_status <> 'open' then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    return new;
  end if;

  -- UPDATE
  select o.status into v_status
    from public.orders o where o.org_id = old.org_id and o.id = old.order_id;
  if v_status is distinct from 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.order_id <> old.order_id
     or new.kind <> old.kind
     or new.promotion_id is distinct from old.promotion_id
     or new.name_snapshot is distinct from old.name_snapshot
     or new.percent_bps is distinct from old.percent_bps
     or new.value_cents is distinct from old.value_cents
     or new.cap_cents is distinct from old.cap_cents
     or new.reason is distinct from old.reason
     or new.created_by is distinct from old.created_by
     or new.authorized_by is distinct from old.authorized_by
     or new.created_at <> old.created_at
     or new.item_id is distinct from old.item_id
     or new.customer_id is distinct from old.customer_id
     or new.stamps_cost is distinct from old.stamps_cost then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- El `redeem` del libro apunta a la fila de su canje (la columna y su índice único vienen de
-- 0058). Acción por omisión: la fila de una venta cobrada es inmutable y no se borra.
alter table public.loyalty_ledger
  add constraint loyalty_ledger_adjustment_fk foreign key (org_id, adjustment_id)
  references public.order_adjustments (org_id, id);

-- Una cuenta con canjes no cambia de cliente (ni a otro ni a ninguno): el canje se cargaría a
-- quien no reservó los sellos. Vale para `set_order_customer_link`, `service_role` y cualquier
-- otro camino; religar al mismo cliente no dispara (old = new). Para cambiar de cliente se
-- quita antes el canje.
create function public.orders_reward_customer_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.order_adjustments j
     where j.org_id = old.org_id and j.order_id = old.id and j.kind = 'reward'
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.orders_reward_customer_lock() from public, anon, authenticated;

create trigger orders_reward_customer_lock
  before update of customer_id on public.orders
  for each row
  when (old.customer_id is distinct from new.customer_id)
  execute function public.orders_reward_customer_lock();

-- === Sección 2: _recalc_order con el paso 1b (canje antes de promociones) ===

-- === Sección 3: redeem_reward, remove_reward y estado de canje de la cuenta ===

-- === Sección 4: débito al cobrar, devolución en reembolso total, reconciliación y recibo ===

-- === Sección 5: canjes en reportes y CSV ===
