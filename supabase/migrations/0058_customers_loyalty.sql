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
