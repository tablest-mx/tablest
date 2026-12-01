-- Clientes y sellos, Etapa 1 (sin tocar el dinero): clientes identificados por teléfono, ligados a
-- la cuenta, programa de sellos que configura el dueño, libro de sellos (solo inserción) y fallas
-- de la acumulación. No reescribe `_recalc_order`, `pay_order`, `refund_order`, `orders_guard`,
-- `order_adjustments_guard` ni `sales_report`.
--
-- Reglas (spec 2026-11-30-clientes-recompensas-design.md y plan de la Etapa 1):
--   * Cliente = teléfono E.164 (único por negocio) + nombre de pila opcional + constancia de
--     consentimiento (fecha, versión del aviso, quién). Nada más. No se borra: se anonimiza
--     (teléfono y nombre a nulo + `anonymized_at`), y eso no tiene vuelta atrás.
--   * Permisos nuevos: `customer.manage` (dueño y gerente; SOLO con correo, como `reports.view`:
--     no se puede dar a cajero, mesero ni cocina, y una cuenta interna `@staff.invalid` no lee
--     nada aunque lo tenga), `reward.redeem` (cajero sí, mesero no; lo usa la Etapa 2) y
--     `loyalty.adjust` (dueño y gerente; desde caja con PIN de gerente).
--   * Toda tabla lleva `org_id` y FK COMPUESTAS `(org_id, x)`: nada apunta a otro negocio. La
--     cuenta apunta a su cliente con `orders_customer_fk` (creada NOT VALID y validada aparte,
--     para no bloquear `orders` más de lo necesario).
--   * Lectura (RLS): `customer_access(org_id)` = has_permission('customer.manage') + cuenta con
--     correo. Cajero y mesero no listan clientes. Escritura: solo funciones security definer.
--   * `loyalty_ledger` es solo-inserción (ni `service_role` lo edita ni lo borra; solo la cascada
--     de `orgs`). Saldo = Σ delta; puede quedar negativo solo por reversas (en pantalla, 0).
--   * Sin fila en `loyalty_programs` = programa apagado con los valores por omisión de la tabla.
--   * El teléfono nunca va a `access_log`, reportes, recibo ni respuestas de caja.

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------

insert into public.permissions (key) values ('customer.manage'), ('reward.redeem'), ('loyalty.adjust');

-- Mismo cuerpo y propiedades que en 0042, más `cashier` → `reward.redeem`. Dueño y gerente
-- reciben los permisos nuevos por "todo el catálogo" (el gerente, todo menos settings.manage).
create or replace function public.seed_role_permissions()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.role_permissions (org_id, role, permission_key)
  select new.id, 'owner'::public.member_role, p.key
    from public.permissions p
  union all
  select new.id, 'manager'::public.member_role, p.key
    from public.permissions p
   where p.key <> 'settings.manage'
  union all
  select new.id, 'cashier'::public.member_role, k.key
    from (values ('order.manage'), ('shift.manage'), ('payment.take'), ('reward.redeem')) as k (key)
  union all
  select new.id, 'waiter'::public.member_role, 'order.manage'
  union all
  select new.id, 'cook'::public.member_role, 'kitchen.manage';
  return new;
end;
$$;

-- Relleno de los negocios que ya existen: una sola vez, aquí.
-- `tests/db/customers_schema.test.ts` ejecuta este bloque tal cual.
-- relleno:inicio
insert into public.role_permissions (org_id, role, permission_key)
select o.id, g.role, k.key
  from public.orgs o
 cross join (values ('owner'::public.member_role), ('manager'::public.member_role)) as g (role)
 cross join (values ('customer.manage'), ('reward.redeem'), ('loyalty.adjust')) as k (key)
union all
select o.id, 'cashier'::public.member_role, 'reward.redeem'
  from public.orgs o
on conflict do nothing;
-- relleno:fin

-- Mismo disparador que en 0053, con `customer.manage` entre los permisos solo-correo.
create or replace function public._role_permissions_email_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.permission_key in ('reports.view', 'inventory.view', 'inventory.manage', 'customer.manage')
     and new.role in ('cashier', 'waiter', 'cook') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public._role_permissions_email_only() from public, anon, authenticated;

delete from public.role_permissions
 where permission_key in ('reports.view', 'inventory.view', 'inventory.manage', 'customer.manage')
   and role in ('cashier', 'waiter', 'cook');

-- ---------------------------------------------------------------------------
-- ¿La sesión puede leer y administrar clientes y el programa? has_permission('customer.manage')
-- y cuenta con correo (no `@staff.invalid`). La usan las políticas con el rol de la sesión (por
-- eso authenticated la ejecuta); solo dice algo de la propia sesión.
-- ---------------------------------------------------------------------------

create function public.customer_access(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_permission(p_org, 'customer.manage')
     and exists (
       select 1
         from public.memberships m
         join auth.users u on u.id = m.user_id
        where m.user_id = (select auth.uid())
          and m.org_id = p_org
          and m.active
          and not public.is_staff_email(u.email)
     )
$$;

revoke all on function public.customer_access(uuid) from public, anon;
grant execute on function public.customer_access(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

-- Cliente del negocio. `consent_*`: constancia del aviso de privacidad (versión = fecha del aviso).
create table public.customers (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null references public.orgs (id) on delete cascade,
  phone_e164             text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  display_name           text
    check (display_name is null
           or (display_name = btrim(display_name) and length(display_name) between 1 and 60
               and display_name !~ '[[:cntrl:]]')),
  is_staff               boolean not null default false,
  consent_at             timestamptz not null,
  consent_notice_version text not null check (consent_notice_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  consent_by             uuid not null,
  created_by             uuid not null,
  created_at             timestamptz not null default clock_timestamp(),
  last_visit_at          timestamptz,
  anonymized_at          timestamptz,
  unique (org_id, id),
  unique (org_id, phone_e164),
  foreign key (org_id, consent_by) references public.memberships (org_id, id),
  foreign key (org_id, created_by) references public.memberships (org_id, id),
  -- Anonimizado ⇔ sin teléfono; anonimizado ⇒ sin nombre.
  constraint customers_anonymized_ck check ((anonymized_at is null) = (phone_e164 is not null)),
  constraint customers_anonymized_name_ck check (anonymized_at is null or display_name is null)
);

-- La cuenta apunta a su cliente (la columna existe desde 0016). NOT VALID + VALIDATE: la
-- validación no toma el candado exclusivo de `orders`.
alter table public.orders
  add constraint orders_customer_fk foreign key (org_id, customer_id)
  references public.customers (org_id, id) on delete restrict not valid;
alter table public.orders validate constraint orders_customer_fk;

create index orders_customer_closed_idx
  on public.orders (org_id, customer_id, closed_at desc) where customer_id is not null;

-- Programa de sellos del negocio (una fila por negocio; sin fila = apagado con estos valores).
create table public.loyalty_programs (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null unique references public.orgs (id) on delete cascade,
  active                boolean not null default false,
  stamps_required       integer not null default 10 check (stamps_required between 1 and 100),
  reward_cap_cents      integer check (reward_cap_cents between 1 and 10000000),
  max_rewards_per_order integer not null default 1 check (max_rewards_per_order between 1 and 10),
  max_stamps_per_order  integer not null default 10 check (max_stamps_per_order between 1 and 100),
  stamps_expire_days    integer check (stamps_expire_days between 1 and 3650),
  promo_items_earn      boolean not null default true,
  reward_items_earn     boolean not null default false,
  same_sale_redeem      boolean not null default false,
  updated_by            uuid,
  updated_at            timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, updated_by) references public.memberships (org_id, id)
);

-- Qué suma sello (`earn`) y qué se regala (`reward`): un producto o una categoría por fila.
create table public.loyalty_targets (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  program_id  uuid not null,
  role        text not null check (role in ('earn', 'reward')),
  product_id  uuid,
  category_id uuid,
  constraint loyalty_targets_one_ck check (num_nonnulls(product_id, category_id) = 1),
  constraint loyalty_targets_uq unique nulls not distinct (program_id, role, product_id, category_id),
  foreign key (org_id, program_id)  references public.loyalty_programs (org_id, id) on delete cascade,
  foreign key (org_id, product_id)  references public.products (org_id, id),
  foreign key (org_id, category_id) references public.categories (org_id, id)
);
create index loyalty_targets_org_program_idx on public.loyalty_targets (org_id, program_id, role);

-- Libro de sellos (solo inserción). `adjustment_id` sin FK: la pone la Etapa 2 (canje).
create table public.loyalty_ledger (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  customer_id   uuid not null,
  kind          text not null
    check (kind in ('earn', 'redeem', 'earn_reversal', 'redeem_reversal', 'adjust')),
  delta         integer not null check (delta <> 0 and delta between -1000 and 1000),
  order_id      uuid,
  refund_id     uuid,
  adjustment_id uuid,
  reason        text
    check (reason is null
           or (reason = btrim(reason) and length(reason) between 1 and 200 and reason !~ '[[:cntrl:]]')),
  request_id    uuid,
  created_by    uuid,
  authorized_by uuid,
  created_at    timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  foreign key (org_id, customer_id)   references public.customers (org_id, id) on delete restrict,
  foreign key (org_id, order_id)      references public.orders (org_id, id),
  foreign key (org_id, refund_id)     references public.refunds (org_id, id),
  foreign key (org_id, created_by)    references public.memberships (org_id, id),
  foreign key (org_id, authorized_by) references public.memberships (org_id, id),
  -- Cada tipo lleva exactamente sus datos.
  constraint loyalty_ledger_kind_ck check (
    (kind = 'earn' and delta > 0 and order_id is not null and refund_id is null
      and adjustment_id is null and request_id is null)
    or
    (kind = 'earn_reversal' and delta < 0 and order_id is not null and refund_id is not null
      and adjustment_id is null)
    or
    (kind = 'redeem' and delta < 0 and order_id is not null and adjustment_id is not null
      and refund_id is null)
    or
    (kind = 'redeem_reversal' and delta > 0 and order_id is not null and refund_id is not null)
    or
    (kind = 'adjust' and reason is not null and created_by is not null and request_id is not null
      and order_id is null and refund_id is null and adjustment_id is null)
  )
);
create index loyalty_ledger_customer_idx on public.loyalty_ledger (org_id, customer_id, created_at);
-- Idempotencia: un earn por venta, un redeem por ajuste, una reversa de cada tipo por venta y un
-- ajuste por request_id.
create unique index loyalty_ledger_earn_uq
  on public.loyalty_ledger (org_id, order_id) where kind = 'earn';
create unique index loyalty_ledger_redeem_uq
  on public.loyalty_ledger (org_id, adjustment_id) where kind = 'redeem';
create unique index loyalty_ledger_reversal_uq
  on public.loyalty_ledger (org_id, order_id, kind) where kind in ('earn_reversal', 'redeem_reversal');
create unique index loyalty_ledger_adjust_uq
  on public.loyalty_ledger (org_id, request_id) where kind = 'adjust';

-- Fallas de la acumulación o la reversa (el cobro o el reembolso siguieron; `loyalty_reconcile`
-- las recupera).
create table public.loyalty_failures (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  stage      text not null check (stage in ('earn', 'reversal')),
  order_id   uuid,
  refund_id  uuid,
  message    text not null check (length(message) between 1 and 500),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (org_id, order_id)  references public.orders (org_id, id),
  foreign key (org_id, refund_id) references public.refunds (org_id, id)
);
create index loyalty_failures_org_idx on public.loyalty_failures (org_id, created_at desc);

-- Límite de búsquedas por membresía (lo usa `_customer_rate_check`).
create index access_log_member_recent_idx on public.access_log (org_id, membership_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Guardias
-- ---------------------------------------------------------------------------

-- Libro: ni UPDATE ni DELETE (salvo la cascada del negocio). Copia de `inventory_ledger_guard`.
create function public.loyalty_ledger_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;  -- cascada del negocio
    end if;
  end if;
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

revoke all on function public.loyalty_ledger_guard() from public, anon, authenticated;

create trigger loyalty_ledger_guard
  before update or delete on public.loyalty_ledger
  for each row execute function public.loyalty_ledger_guard();

-- Cliente: identidad, alta y consentimiento inmutables; anonimizar no tiene vuelta atrás; solo
-- se borra en la cascada del negocio.
create function public.customers_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.orgs o where o.id = old.org_id) then
      return old;  -- cascada del negocio
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.created_by <> old.created_by
     or new.created_at <> old.created_at
     or new.consent_at <> old.consent_at
     or new.consent_notice_version <> old.consent_notice_version
     or new.consent_by <> old.consent_by
     or (old.anonymized_at is not null and new.anonymized_at is distinct from old.anonymized_at) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.customers_guard() from public, anon, authenticated;

create trigger customers_guard
  before update or delete on public.customers
  for each row execute function public.customers_guard();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS (lectura con customer_access; escritura solo por funciones)
-- ---------------------------------------------------------------------------

revoke all on table public.customers, public.loyalty_programs, public.loyalty_targets,
  public.loyalty_ledger, public.loyalty_failures
  from public, anon, authenticated;
grant all on table public.customers, public.loyalty_programs, public.loyalty_targets,
  public.loyalty_ledger, public.loyalty_failures
  to service_role;
grant select on public.customers, public.loyalty_programs, public.loyalty_targets,
  public.loyalty_ledger, public.loyalty_failures
  to authenticated;

alter table public.customers        enable row level security;
alter table public.loyalty_programs enable row level security;
alter table public.loyalty_targets  enable row level security;
alter table public.loyalty_ledger   enable row level security;
alter table public.loyalty_failures enable row level security;

create policy customers_select on public.customers
  for select to authenticated using ((select public.customer_access(org_id)));
create policy loyalty_programs_select on public.loyalty_programs
  for select to authenticated using ((select public.customer_access(org_id)));
create policy loyalty_targets_select on public.loyalty_targets
  for select to authenticated using ((select public.customer_access(org_id)));
create policy loyalty_ledger_select on public.loyalty_ledger
  for select to authenticated using ((select public.customer_access(org_id)));
create policy loyalty_failures_select on public.loyalty_failures
  for select to authenticated using ((select public.customer_access(org_id)));

-- ---------------------------------------------------------------------------
-- Caja: búsqueda, alta, vínculo a la cuenta abierta y estado de lealtad de la cuenta
-- ---------------------------------------------------------------------------
--   * La caja ve del cliente solo `phone_last4`, nunca el teléfono completo, y nunca lo anota
--     en `access_log` (los eventos llevan el id del cliente o nada).
--   * Límite por membresía (`rate_limited`, P0001): ≥ 20 búsquedas fallidas o altas duplicadas,
--     o ≥ 120 búsquedas en total, en los últimos 10 minutos.

-- Saldo del cliente = Σ delta del libro (puede ser negativo por reversas).
create function public._loyalty_balance(p_org uuid, p_customer uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(l.delta), 0)::integer
    from public.loyalty_ledger l
   where l.org_id = p_org and l.customer_id = p_customer
$$;

-- Lo que la caja ve de un cliente: sin teléfono, solo sus últimos 4 dígitos. Con los valores del
-- programa (o los de omisión de la tabla si el negocio no tiene fila).
create function public._loyalty_customer_json(p_org uuid, p_customer uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', c.id,
           'display_name', c.display_name,
           'phone_last4', right(c.phone_e164, 4),
           'is_staff', c.is_staff,
           'balance', b.balance,
           'stamps', greatest(0, b.balance),
           'stamps_required', coalesce(p.stamps_required, 10),
           'program_active', coalesce(p.active, false)
         )
    from public.customers c
   cross join lateral (select public._loyalty_balance(c.org_id, c.id) as balance) b
    left join public.loyalty_programs p on p.org_id = c.org_id
   where c.org_id = p_org and c.id = p_customer
$$;

-- Límite de búsquedas y altas por membresía (contadas en `access_log`).
create function public._customer_rate_check(p_org uuid, p_member uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_misses integer;
  v_total  integer;
begin
  select count(*) filter (where l.event in ('customer_lookup_miss', 'customer_register_duplicate')),
         count(*)
    into v_misses, v_total
    from public.access_log l
   where l.org_id = p_org
     and l.membership_id = p_member
     and l.created_at > clock_timestamp() - interval '10 minutes'
     and l.event in ('customer_lookup', 'customer_lookup_miss', 'customer_register_duplicate');
  if v_misses >= 20 or v_total >= 120 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
end;
$$;

-- Busca un cliente por teléfono E.164 ya normalizado. Siempre devuelve un objeto:
-- {found: true, customer} o {found: false}.
create function public.customer_lookup(p_org uuid, p_branch uuid, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member   uuid;
  v_customer uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  perform public._customer_rate_check(p_org, v_member);

  select c.id into v_customer
    from public.customers c
   where c.org_id = p_org and c.phone_e164 = p_phone and c.anonymized_at is null;

  if v_customer is null then
    insert into public.access_log (org_id, membership_id, event)
    values (p_org, v_member, 'customer_lookup_miss');
    return jsonb_build_object('found', false);
  end if;

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'customer_lookup', v_customer::text);
  return jsonb_build_object('found', true, 'customer', public._loyalty_customer_json(p_org, v_customer));
end;
$$;

-- Alta con constancia de consentimiento. Teléfono ya registrado: {created: false} SIN el cliente
-- (y sin `raise`, para que el evento quede y cuente para el límite). Si no: {created: true, customer}.
create function public.customer_register(
  p_org            uuid,
  p_branch         uuid,
  p_phone          text,
  p_display_name   text,
  p_notice_version text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_name   text := nullif(btrim(p_display_name), '');
  v_id     uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$'
     or (v_name is not null and (length(v_name) > 60 or v_name ~ '[[:cntrl:]]'))
     or p_notice_version is null or p_notice_version !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  perform public._customer_rate_check(p_org, v_member);

  if exists (select 1 from public.customers c where c.org_id = p_org and c.phone_e164 = p_phone) then
    insert into public.access_log (org_id, membership_id, event)
    values (p_org, v_member, 'customer_register_duplicate');
    return jsonb_build_object('created', false);
  end if;

  begin
    insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version,
                                  consent_by, created_by)
    values (p_org, p_phone, v_name, now(), p_notice_version, v_member, v_member)
    returning id into v_id;
  exception when unique_violation then
    -- Alta simultánea del mismo teléfono.
    raise exception 'conflict' using errcode = 'P0001';
  end;

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'customer_registered', v_id::text);
  return jsonb_build_object('created', true, 'customer', public._loyalty_customer_json(p_org, v_id));
end;
$$;

-- Liga (o con `p_customer` nulo desliga) un cliente a una cuenta ABIERTA de la sucursal. Si la
-- cuenta no tiene nombre y el cliente sí, se lo copia. Devuelve {version, customer_id, customer_name}.
create function public.set_order_customer_link(
  p_org              uuid,
  p_branch           uuid,
  p_order            uuid,
  p_expected_version integer,
  p_customer         uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_out  public.orders%rowtype;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_order is null or p_expected_version is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  perform public._lock_open_order(p_org, p_branch, p_order, p_expected_version);

  if p_customer is not null then
    select c.display_name into v_name
      from public.customers c
     where c.org_id = p_org and c.id = p_customer and c.anonymized_at is null;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
  end if;

  update public.orders o
     set customer_id = p_customer,
         customer_name = coalesce(o.customer_name, v_name),
         version = p_expected_version + 1
   where o.org_id = p_org and o.id = p_order
  returning o.* into v_out;

  return jsonb_build_object('version', v_out.version, 'customer_id', v_out.customer_id,
                            'customer_name', v_out.customer_name);
end;
$$;

-- Programa y cliente ligado de una cuenta de la sucursal (abierta o no):
-- {program_active, stamps_required, customer | null}.
create function public.loyalty_order_state(p_org uuid, p_branch uuid, p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
begin
  perform public._caller_membership(p_org);
  if not (public.has_permission(p_org, 'order.manage') or public.has_permission(p_org, 'payment.take')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  select o.customer_id into v_customer
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_customer is not null and not exists (
    select 1 from public.customers c
     where c.org_id = p_org and c.id = v_customer and c.anonymized_at is null
  ) then
    v_customer := null;
  end if;

  return (
    select jsonb_build_object(
             'program_active', coalesce(p.active, false),
             'stamps_required', coalesce(p.stamps_required, 10),
             'customer', case when v_customer is null then null
                              else public._loyalty_customer_json(p_org, v_customer) end
           )
      from (select 1) x
      left join public.loyalty_programs p on p.org_id = p_org
  );
end;
$$;

revoke all on function public._loyalty_balance(uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_customer_json(uuid, uuid) from public, anon, authenticated;
revoke all on function public._customer_rate_check(uuid, uuid) from public, anon, authenticated;
revoke all on function public.customer_lookup(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.customer_register(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.set_order_customer_link(uuid, uuid, uuid, integer, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_order_state(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_lookup(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.customer_register(uuid, uuid, text, text, text) to authenticated, service_role;
grant execute on function public.set_order_customer_link(uuid, uuid, uuid, integer, uuid) to authenticated, service_role;
grant execute on function public.loyalty_order_state(uuid, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Sellos: acumulación al cobrar, reversa por reembolso total, ajuste, sellos de una venta y
-- reconciliación
-- ---------------------------------------------------------------------------
--   * Los disparadores NUNCA lanzan hacia `pay_order` ni `refund_order` (falla abierta): todo va
--     en un sub-bloque `exception when others` que anota en `loyalty_failures` y, si eso también
--     falla, `raise warning` (patrón de `inventory_consume_on_send`, 0054). Todo insert del libro
--     lleva `on conflict do nothing`: corren dentro de los sub-bloques `exception when
--     unique_violation` de `pay_order` (0031) y `refund_order` (0032).
--   * Orden de candados: turno → cuenta → folio (los toma quien cobra o reembolsa) → cliente.
--   * Los sellos se calculan con el programa vigente AL COBRAR; cambiarlo después no mueve lo ya
--     ganado. Reembolso parcial no toca sellos; el total revierte lo ganado en esa venta.

-- Sellos que gana una venta: 0 sin programa activo; si no, Σ qty de las líneas ACTIVAS cuyo
-- producto (o su categoría vigente) es objetivo `earn`; con `promo_items_earn = false` se excluyen
-- las líneas de un producto objetivo de una promoción aplicada en esa cuenta (las filas de
-- promoción no guardan piezas: aproximación por producto). Topado por `max_stamps_per_order`.
create function public._loyalty_earned_stamps(p_org uuid, p_order uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_program public.loyalty_programs%rowtype;
  v_qty     bigint;
begin
  select * into v_program from public.loyalty_programs p where p.org_id = p_org and p.active;
  if not found then
    return 0;
  end if;
  select coalesce(sum(i.qty), 0) into v_qty
    from public.order_items i
    join public.products pr on pr.org_id = i.org_id and pr.id = i.product_id
   where i.org_id = p_org and i.order_id = p_order and i.status = 'active'
     and exists (
       select 1 from public.loyalty_targets t
        where t.org_id = p_org and t.program_id = v_program.id and t.role = 'earn'
          and (t.product_id = i.product_id or t.category_id = pr.category_id)
     )
     and (v_program.promo_items_earn or not exists (
       select 1
         from public.order_adjustments a
         join public.promotion_targets pt on pt.org_id = a.org_id and pt.promotion_id = a.promotion_id
        where a.org_id = p_org and a.order_id = p_order and a.kind = 'promotion' and a.amount_cents > 0
          and pt.product_id = i.product_id
     ));
  return least(v_qty, v_program.max_stamps_per_order)::integer;
end;
$$;

-- Inserta el `earn` de una venta cobrada con cliente (si gana algo). Devuelve 1 si insertó.
-- El llamador ya bloqueó al cliente.
create function public._loyalty_insert_earn(p_org uuid, p_order uuid, p_customer uuid, p_by uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stamps integer := public._loyalty_earned_stamps(p_org, p_order);
  v_n      integer;
begin
  if v_stamps <= 0 then
    return 0;
  end if;
  insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id, created_by)
  values (p_org, p_customer, 'earn', v_stamps, p_order, p_by)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Inserta el `earn_reversal` de una venta con reembolso TOTAL (Σ reembolsos ≥ total > 0) que tuvo
-- `earn`. Devuelve 1 si insertó. El llamador ya bloqueó al cliente.
create function public._loyalty_insert_reversal(p_org uuid, p_order uuid, p_refund uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
  v_earn  public.loyalty_ledger%rowtype;
  v_by    uuid;
  v_auth  uuid;
  v_n     integer;
begin
  select o.total_cents into v_total from public.orders o where o.org_id = p_org and o.id = p_order;
  if v_total is null or v_total <= 0
     or (select coalesce(sum(r.amount_cents), 0) from public.refunds r
          where r.org_id = p_org and r.order_id = p_order) < v_total then
    return 0;
  end if;
  select * into v_earn from public.loyalty_ledger l
   where l.org_id = p_org and l.order_id = p_order and l.kind = 'earn';
  if not found then
    return 0;
  end if;
  select r.created_by, r.authorized_by into v_by, v_auth
    from public.refunds r where r.org_id = p_org and r.id = p_refund;
  insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id, refund_id, created_by, authorized_by)
  values (p_org, v_earn.customer_id, 'earn_reversal', -v_earn.delta, p_order, p_refund, v_by, v_auth)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Disparador: sellos al cerrar (cobrar) una cuenta con cliente. Nunca lanza.
create function public.loyalty_on_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform 1 from public.customers c
     where c.org_id = new.org_id and c.id = new.customer_id and c.anonymized_at is null
       for update;
    if found then
      perform public._loyalty_insert_earn(new.org_id, new.id, new.customer_id, new.closed_by);
      update public.customers c
         set last_visit_at = new.closed_at
       where c.org_id = new.org_id and c.id = new.customer_id;
    end if;
  exception when others then
    begin
      insert into public.loyalty_failures (org_id, stage, order_id, message)
      values (new.org_id, 'earn', new.id, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'loyalty_on_close: cuenta %: %', new.id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

create trigger orders_loyalty_on_close
  after update of status on public.orders
  for each row
  when (old.status = 'open' and new.status = 'closed' and new.customer_id is not null)
  execute function public.loyalty_on_close();

-- Disparador: reversa de los sellos ganados cuando un reembolso completa el total. Nunca lanza.
create function public.loyalty_on_refund()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
begin
  begin
    select o.customer_id into v_customer
      from public.orders o where o.org_id = new.org_id and o.id = new.order_id;
    if v_customer is not null then
      perform 1 from public.customers c
       where c.org_id = new.org_id and c.id = v_customer
         for update;
      perform public._loyalty_insert_reversal(new.org_id, new.order_id, new.id);
    end if;
  exception when others then
    begin
      insert into public.loyalty_failures (org_id, stage, order_id, refund_id, message)
      values (new.org_id, 'reversal', new.order_id, new.id, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'loyalty_on_refund: reembolso %: %', new.id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

create trigger refunds_loyalty_on_refund
  after insert on public.refunds
  for each row
  execute function public.loyalty_on_refund();

-- Ajuste manual de sellos. Pide `order.manage` (caja) o `customer_access` (administración), y
-- además `loyalty.adjust` o un comprobante de gerente (sujeto = cliente, sin versión, motivo e
-- importe que codifica el signo: delta si es positivo, 100000 + |delta| si es negativo). Idempotente por `p_request_id`. Devuelve {ledger_id, balance, stamps}.
create function public.loyalty_adjust(
  p_org           uuid,
  p_customer      uuid,
  p_delta         integer,
  p_reason        text,
  p_request_id    uuid,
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
  v_anonymized timestamptz;
  v_existing   public.loyalty_ledger%rowtype;
  v_authorizer uuid;
  v_id         uuid;
  v_balance    integer;
begin
  v_member := public._caller_membership(p_org);
  if not (public.has_permission(p_org, 'order.manage') or public.customer_access(p_org)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can := public.has_permission(p_org, 'loyalty.adjust');
  if not v_can and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_customer is null or p_request_id is null or p_delta is null
     or p_delta = 0 or p_delta not between -100 and 100
     or v_reason is null or length(v_reason) not between 1 and 200 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select c.anonymized_at into v_anonymized
    from public.customers c
   where c.org_id = p_org and c.id = p_customer
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_anonymized is not null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  -- Idempotencia: el mismo ajuste repetido devuelve la misma fila (sin canjear comprobante).
  select * into v_existing
    from public.loyalty_ledger l
   where l.org_id = p_org and l.request_id = p_request_id and l.kind = 'adjust';
  if found then
    if v_existing.customer_id = p_customer and v_existing.delta = p_delta and v_existing.reason = v_reason then
      v_balance := public._loyalty_balance(p_org, p_customer);
      return jsonb_build_object('ledger_id', v_existing.id, 'balance', v_balance, 'stamps', greatest(0, v_balance));
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  if not v_can then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'loyalty.adjust', p_customer, 0, false, v_reason,
      -- El importe codifica el signo (como `stampAdjustAuthAmount`): +n → n, −n → 100000 + n.
      -- Con |delta| un comprobante para −10 serviría para +10.
      case when p_delta < 0 then 100000 - p_delta else p_delta end
    );
    if v_authorizer is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  begin
    insert into public.loyalty_ledger (org_id, customer_id, kind, delta, reason, request_id, created_by, authorized_by)
    values (p_org, p_customer, 'adjust', p_delta, v_reason, p_request_id, v_member, v_authorizer)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'conflict' using errcode = 'P0001';
  end;

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'loyalty_adjusted', v_id::text);

  v_balance := public._loyalty_balance(p_org, p_customer);
  return jsonb_build_object('ledger_id', v_id, 'balance', v_balance, 'stamps', greatest(0, v_balance));
end;
$$;

-- Sellos del cliente tras una venta cobrada (para el recibo): saldo con los movimientos hasta el
-- `earn` de esa venta (o hasta su cierre si no ganó), para que reimprimir dé el mismo número.
-- {customer: false} o {customer: true, stamps, required}.
create function public.loyalty_sale_stamps(p_org uuid, p_branch uuid, p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_customer uuid;
  v_closed   timestamptz;
  v_cutoff   timestamptz;
  v_balance  integer;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'payment.take') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  select o.customer_id, o.closed_at into v_customer, v_closed
    from public.orders o
   where o.org_id = p_org and o.branch_id = p_branch and o.id = p_order and o.status = 'closed';
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_customer is null then
    return jsonb_build_object('customer', false);
  end if;

  select l.created_at into v_cutoff
    from public.loyalty_ledger l
   where l.org_id = p_org and l.order_id = p_order and l.kind = 'earn';
  v_cutoff := coalesce(v_cutoff, v_closed);
  select coalesce(sum(l.delta), 0)::integer into v_balance
    from public.loyalty_ledger l
   where l.org_id = p_org and l.customer_id = v_customer and l.created_at <= v_cutoff;

  return jsonb_build_object(
    'customer', true,
    'stamps', greatest(0, v_balance),
    'required', coalesce((select p.stamps_required from public.loyalty_programs p where p.org_id = p_org), 10)
  );
end;
$$;

-- Recupera lo que la falla abierta dejó pendiente: por cada cuenta citada en `loyalty_failures`,
-- inserta el `earn` faltante (venta cobrada con cliente; programa vigente al reconciliar) y el
-- `earn_reversal` faltante (venta con reembolso total). Con los mismos índices únicos:
-- idempotente. Borra las fallas que quedaron resueltas. Devuelve {earned, reversed}.
create function public.loyalty_reconcile(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member   uuid;
  r          record;
  v_order    public.orders%rowtype;
  v_refund   uuid;
  v_earned   integer := 0;
  v_reversed integer := 0;
begin
  v_member := public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  for r in
    select f.order_id, bool_or(f.stage = 'earn') as earn, bool_or(f.stage = 'reversal') as reversal
      from public.loyalty_failures f
     where f.org_id = p_org and f.order_id is not null
     group by f.order_id
     order by f.order_id
  loop
    select * into v_order from public.orders o where o.org_id = p_org and o.id = r.order_id;
    if v_order.status = 'closed' and v_order.customer_id is not null then
      perform 1 from public.customers c
       where c.org_id = p_org and c.id = v_order.customer_id
         for update;
      if r.earn and not exists (
        select 1 from public.customers c
         where c.org_id = p_org and c.id = v_order.customer_id and c.anonymized_at is not null
      ) then
        v_earned := v_earned
          + public._loyalty_insert_earn(p_org, v_order.id, v_order.customer_id, v_order.closed_by);
        update public.customers c
           set last_visit_at = greatest(c.last_visit_at, v_order.closed_at)
         where c.org_id = p_org and c.id = v_order.customer_id and c.anonymized_at is null;
      end if;
      -- La reversa también se revisa tras recuperar un earn (el reembolso total pudo llegar antes).
      select rf.id into v_refund
        from public.refunds rf
       where rf.org_id = p_org and rf.order_id = v_order.id
       order by rf.position desc
       limit 1;
      if v_refund is not null then
        v_reversed := v_reversed + public._loyalty_insert_reversal(p_org, v_order.id, v_refund);
      end if;
    end if;
    delete from public.loyalty_failures f where f.org_id = p_org and f.order_id = r.order_id;
  end loop;

  if v_earned + v_reversed > 0 then
    insert into public.access_log (org_id, membership_id, event, detail)
    values (p_org, v_member, 'loyalty_reconciled', format('earned=%s reversed=%s', v_earned, v_reversed));
  end if;
  return jsonb_build_object('earned', v_earned, 'reversed', v_reversed);
end;
$$;

revoke all on function public._loyalty_earned_stamps(uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_insert_earn(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public._loyalty_insert_reversal(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_on_close() from public, anon, authenticated;
revoke all on function public.loyalty_on_refund() from public, anon, authenticated;
revoke all on function public.loyalty_adjust(uuid, uuid, integer, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_sale_stamps(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.loyalty_reconcile(uuid) from public, anon, authenticated;
grant execute on function public.loyalty_adjust(uuid, uuid, integer, text, uuid, uuid) to authenticated, service_role;
grant execute on function public.loyalty_sale_stamps(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.loyalty_reconcile(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Administración: programa, lista, ficha y edición de clientes
-- ---------------------------------------------------------------------------
--   * Todo exige `customer_access` (customer.manage + cuenta con correo): cajero, mesero, cocina
--     y cuentas internas `@staff.invalid` reciben `forbidden`.
--   * Aquí sí se devuelve el teléfono completo (lo ve el dueño o el gerente), nunca a la bitácora.

-- Entero de un valor jsonb (nulo si no es un número entero que quepa en `integer`).
create function public._loyalty_json_int(p jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  -- CASE anidado: el cast a numeric solo se evalúa si el valor es un número.
  select case when jsonb_typeof(p) = 'number' then
           case when (p #>> '{}')::numeric = trunc((p #>> '{}')::numeric)
                     and abs((p #>> '{}')::numeric) <= 2147483647
                then (p #>> '{}')::integer
           end
         end
$$;

-- Lista de uuid de un valor jsonb: arreglo de textos uuid, ≤ 500, sin repetidos. Nulo si no.
create function public._loyalty_json_uuids(p jsonb)
returns uuid[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out uuid[];
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 500 then
    return null;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p) e
     where jsonb_typeof(e) <> 'string'
        or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    return null;
  end if;
  select coalesce(array_agg((e #>> '{}')::uuid order by (e #>> '{}')::uuid), '{}') into v_out
    from jsonb_array_elements(p) e;
  if cardinality(v_out) <> (select count(distinct x) from unnest(v_out) x) then
    return null;
  end if;
  return v_out;
end;
$$;

-- Guarda la configuración del programa (lo crea si no existe) y REEMPLAZA sus objetivos.
-- p_config = {active, stamps_required, reward_cap_cents|null, max_rewards_per_order,
-- max_stamps_per_order, stamps_expire_days|null, promo_items_earn, reward_items_earn,
-- same_sale_redeem, earn: {products, categories}, reward: {products, categories}}.
-- Devuelve el mismo objeto normalizado (listas ordenadas por id).
create function public.loyalty_program_save(p_org uuid, p_config jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member      uuid;
  c             jsonb := p_config;
  v_active      boolean;
  v_required    integer;
  v_cap         integer;
  v_max_rewards integer;
  v_max_stamps  integer;
  v_expire      integer;
  v_promo       boolean;
  v_reward_earn boolean;
  v_same_sale   boolean;
  v_earn_p      uuid[];
  v_earn_c      uuid[];
  v_reward_p    uuid[];
  v_reward_c    uuid[];
  v_program     uuid;
begin
  v_member := public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if c is null or jsonb_typeof(c) <> 'object'
     or jsonb_typeof(c -> 'active') is distinct from 'boolean'
     or jsonb_typeof(c -> 'promo_items_earn') is distinct from 'boolean'
     or jsonb_typeof(c -> 'reward_items_earn') is distinct from 'boolean'
     or jsonb_typeof(c -> 'same_sale_redeem') is distinct from 'boolean'
     or not (c ? 'reward_cap_cents') or not (c ? 'stamps_expire_days')
     or jsonb_typeof(c -> 'earn') is distinct from 'object'
     or jsonb_typeof(c -> 'reward') is distinct from 'object' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_active      := (c ->> 'active')::boolean;
  v_promo       := (c ->> 'promo_items_earn')::boolean;
  v_reward_earn := (c ->> 'reward_items_earn')::boolean;
  v_same_sale   := (c ->> 'same_sale_redeem')::boolean;
  v_required    := public._loyalty_json_int(c -> 'stamps_required');
  v_max_rewards := public._loyalty_json_int(c -> 'max_rewards_per_order');
  v_max_stamps  := public._loyalty_json_int(c -> 'max_stamps_per_order');
  v_cap         := public._loyalty_json_int(c -> 'reward_cap_cents');
  v_expire      := public._loyalty_json_int(c -> 'stamps_expire_days');
  v_earn_p      := public._loyalty_json_uuids(c -> 'earn' -> 'products');
  v_earn_c      := public._loyalty_json_uuids(c -> 'earn' -> 'categories');
  v_reward_p    := public._loyalty_json_uuids(c -> 'reward' -> 'products');
  v_reward_c    := public._loyalty_json_uuids(c -> 'reward' -> 'categories');

  if v_required is null or v_required not between 1 and 100
     or v_max_rewards is null or v_max_rewards not between 1 and 10
     or v_max_stamps is null or v_max_stamps not between 1 and 100
     or (jsonb_typeof(c -> 'reward_cap_cents') <> 'null'
         and (v_cap is null or v_cap not between 1 and 10000000))
     or (jsonb_typeof(c -> 'stamps_expire_days') <> 'null'
         and (v_expire is null or v_expire not between 1 and 3650))
     or v_earn_p is null or v_earn_c is null or v_reward_p is null or v_reward_c is null
     or (v_active and cardinality(v_earn_p) + cardinality(v_earn_c) = 0) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  -- Productos y categorías del negocio.
  if (select count(*) from public.products p where p.org_id = p_org and p.id = any (v_earn_p || v_reward_p))
       <> (select count(distinct x) from unnest(v_earn_p || v_reward_p) x)
     or (select count(*) from public.categories k where k.org_id = p_org and k.id = any (v_earn_c || v_reward_c))
       <> (select count(distinct x) from unnest(v_earn_c || v_reward_c) x) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.loyalty_programs as p (org_id, active, stamps_required, reward_cap_cents,
                                            max_rewards_per_order, max_stamps_per_order, stamps_expire_days,
                                            promo_items_earn, reward_items_earn, same_sale_redeem,
                                            updated_by, updated_at)
  values (p_org, v_active, v_required, v_cap, v_max_rewards, v_max_stamps, v_expire,
          v_promo, v_reward_earn, v_same_sale, v_member, clock_timestamp())
  on conflict (org_id) do update
     set active = excluded.active,
         stamps_required = excluded.stamps_required,
         reward_cap_cents = excluded.reward_cap_cents,
         max_rewards_per_order = excluded.max_rewards_per_order,
         max_stamps_per_order = excluded.max_stamps_per_order,
         stamps_expire_days = excluded.stamps_expire_days,
         promo_items_earn = excluded.promo_items_earn,
         reward_items_earn = excluded.reward_items_earn,
         same_sale_redeem = excluded.same_sale_redeem,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at
  returning p.id into v_program;

  delete from public.loyalty_targets t where t.org_id = p_org and t.program_id = v_program;
  insert into public.loyalty_targets (org_id, program_id, role, product_id, category_id)
  select p_org, v_program, 'earn', x, null from unnest(v_earn_p) x
  union all
  select p_org, v_program, 'earn', null, x from unnest(v_earn_c) x
  union all
  select p_org, v_program, 'reward', x, null from unnest(v_reward_p) x
  union all
  select p_org, v_program, 'reward', null, x from unnest(v_reward_c) x;

  insert into public.access_log (org_id, membership_id, event)
  values (p_org, v_member, 'loyalty_program_saved');

  return jsonb_build_object(
    'active', v_active,
    'stamps_required', v_required,
    'reward_cap_cents', v_cap,
    'max_rewards_per_order', v_max_rewards,
    'max_stamps_per_order', v_max_stamps,
    'stamps_expire_days', v_expire,
    'promo_items_earn', v_promo,
    'reward_items_earn', v_reward_earn,
    'same_sale_redeem', v_same_sale,
    'earn', jsonb_build_object('products', to_jsonb(v_earn_p), 'categories', to_jsonb(v_earn_c)),
    'reward', jsonb_build_object('products', to_jsonb(v_reward_p), 'categories', to_jsonb(v_reward_c))
  );
end;
$$;

-- Lista paginada de clientes (sin anonimizados). `p_query`: nulo o vacío = todos; solo dígitos
-- (≥ 4) = teléfono que los contiene; otro texto = nombre que lo contiene (sin comodines).
-- {total, rows: [{id, display_name, phone_e164, is_staff, balance, stamps, last_visit_at, created_at}]}.
create function public.customer_list(p_org uuid, p_query text, p_limit integer, p_offset integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q      text := nullif(btrim(p_query), '');
  v_digits text;
  v_like   text;
  v_total  integer;
  v_rows   jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0
     or length(v_q) > 100 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if v_q ~ '^[0-9]{4,}$' then
    v_digits := v_q;
  elsif v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select count(*)::integer into v_total
    from public.customers c
   where c.org_id = p_org and c.anonymized_at is null
     and (v_digits is null or strpos(c.phone_e164, v_digits) > 0)
     and (v_like is null or c.display_name ilike v_like escape '\');

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'display_name', x.display_name,
           'phone_e164', x.phone_e164,
           'is_staff', x.is_staff,
           'balance', x.balance,
           'stamps', greatest(0, x.balance),
           'last_visit_at', x.last_visit_at,
           'created_at', x.created_at
         ) order by x.last_visit_at desc nulls last, x.created_at desc, x.id), '[]'::jsonb)
    into v_rows
    from (
      select c.id, c.display_name, c.phone_e164, c.is_staff, c.last_visit_at, c.created_at,
             public._loyalty_balance(p_org, c.id) as balance
        from public.customers c
       where c.org_id = p_org and c.anonymized_at is null
         and (v_digits is null or strpos(c.phone_e164, v_digits) > 0)
         and (v_like is null or c.display_name ilike v_like escape '\')
       order by c.last_visit_at desc nulls last, c.created_at desc, c.id
       limit p_limit offset p_offset
    ) x;

  return jsonb_build_object('total', v_total, 'rows', v_rows);
end;
$$;

-- Ficha de un cliente: datos y constancia, últimos 200 movimientos del libro (con folio de la
-- venta y nombres de quién lo hizo y quién autorizó) y últimas 100 ventas cobradas. Anota
-- `customer_viewed`.
create function public.customer_detail(p_org uuid, p_customer uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member  uuid;
  v_c       public.customers%rowtype;
  v_balance integer;
begin
  v_member := public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_c
    from public.customers c
   where c.org_id = p_org and c.id = p_customer and c.anonymized_at is null;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  v_balance := public._loyalty_balance(p_org, p_customer);

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'customer_viewed', p_customer::text);

  return jsonb_build_object(
    'customer', jsonb_build_object(
      'id', v_c.id,
      'display_name', v_c.display_name,
      'phone_e164', v_c.phone_e164,
      'is_staff', v_c.is_staff,
      'consent_at', v_c.consent_at,
      'consent_notice_version', v_c.consent_notice_version,
      'created_at', v_c.created_at,
      'last_visit_at', v_c.last_visit_at,
      'balance', v_balance,
      'stamps', greatest(0, v_balance)
    ),
    'ledger', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id, 'kind', x.kind, 'delta', x.delta, 'order_id', x.order_id, 'folio', x.folio,
               'reason', x.reason, 'created_at', x.created_at,
               'created_by_name', x.created_by_name, 'authorized_by_name', x.authorized_by_name
             ) order by x.created_at desc, x.id desc), '[]'::jsonb)
        from (
          select l.id, l.kind, l.delta, l.order_id, o.folio, l.reason, l.created_at,
                 mc.display_name as created_by_name, ma.display_name as authorized_by_name
            from public.loyalty_ledger l
            left join public.orders o on o.org_id = l.org_id and o.id = l.order_id
            left join public.memberships mc on mc.org_id = l.org_id and mc.id = l.created_by
            left join public.memberships ma on ma.org_id = l.org_id and ma.id = l.authorized_by
           where l.org_id = p_org and l.customer_id = p_customer
           order by l.created_at desc, l.id desc
           limit 200
        ) x
    ),
    'sales', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'order_id', x.id, 'folio', x.folio, 'closed_at', x.closed_at, 'total_cents', x.total_cents
             ) order by x.closed_at desc, x.id desc), '[]'::jsonb)
        from (
          select o.id, o.folio, o.closed_at, o.total_cents
            from public.orders o
           where o.org_id = p_org and o.customer_id = p_customer and o.status = 'closed'
           order by o.closed_at desc, o.id desc
           limit 100
        ) x
    )
  );
end;
$$;

-- Cambia el nombre de pila (vacío = sin nombre) y la marca de personal. {id, display_name, is_staff}.
create function public.customer_update(p_org uuid, p_customer uuid, p_display_name text, p_is_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_name       text := nullif(btrim(p_display_name), '');
  v_anonymized timestamptz;
begin
  v_member := public._caller_membership(p_org);
  if not public.customer_access(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_customer is null or p_is_staff is null
     or (v_name is not null and (length(v_name) > 60 or v_name ~ '[[:cntrl:]]')) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  select c.anonymized_at into v_anonymized
    from public.customers c
   where c.org_id = p_org and c.id = p_customer
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_anonymized is not null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  update public.customers c
     set display_name = v_name, is_staff = p_is_staff
   where c.org_id = p_org and c.id = p_customer;

  insert into public.access_log (org_id, membership_id, event, detail)
  values (p_org, v_member, 'customer_updated', p_customer::text);

  return jsonb_build_object('id', p_customer, 'display_name', v_name, 'is_staff', p_is_staff);
end;
$$;

revoke all on function public._loyalty_json_int(jsonb) from public, anon, authenticated;
revoke all on function public._loyalty_json_uuids(jsonb) from public, anon, authenticated;
revoke all on function public.loyalty_program_save(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.customer_list(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.customer_detail(uuid, uuid) from public, anon, authenticated;
revoke all on function public.customer_update(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.loyalty_program_save(uuid, jsonb) to authenticated, service_role;
grant execute on function public.customer_list(uuid, text, integer, integer) to authenticated, service_role;
grant execute on function public.customer_detail(uuid, uuid) to authenticated, service_role;
grant execute on function public.customer_update(uuid, uuid, text, boolean) to authenticated, service_role;
