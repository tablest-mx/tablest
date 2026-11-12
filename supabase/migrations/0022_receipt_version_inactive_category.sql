-- Bloque 3A, revisión final (hallazgos I1 y M1).
--
-- I1. El comprobante de gerente para CANCELAR UNA CUENTA queda atado, en la base, a la
--     versión de la cuenta que el gerente vio. Antes solo lo ataba el navegador: un
--     cajero sin `sale.cancel` podía pedir el comprobante con la cuenta en $35, agregar
--     y enviar productos caros llamando a las acciones directamente y cancelar todo con
--     ese comprobante (quedaba registrado que el gerente autorizó lo que nunca vio).
--       * `pin_authorizations.subject_version` (entero, opcional): la versión de la
--         cuenta al autorizar. Solo puede existir junto a un sujeto.
--       * `pin_authorize` recibe `p_subject_version` y lo guarda. Cambia la lista de
--         argumentos: se borra la firma vieja y se crea la nueva con lo mismo de siempre
--         (`security definer`, `search_path` vacío, solo `service_role`).
--       * `cancel_order` exige que el comprobante lleve `subject_version` igual a la
--         versión de la cuenta ya bloqueada (que a su vez es `p_expected_version`). Uno
--         sin versión o de otra versión: `forbidden`.
--       * `void_item`, por uniformidad: un comprobante que TRAE versión solo sirve en
--         esa versión; uno sin versión sigue valiendo (una línea enviada es inmutable,
--         así que el id de la línea ya fija lo que el gerente vio).
--     El rechazo NO gasta el comprobante, por dos motivos: (1) las funciones rechazan
--     con `raise exception`, que deshace la transacción entera, de modo que marcarlo
--     como usado ahí no persistiría sin una transacción aparte; (2) no hace falta: las
--     versiones de una cuenta solo suben, así que un comprobante de una versión pasada
--     no puede volver a coincidir jamás y muere solo a los 2 minutos. Además se conserva
--     el contrato de la 0019: un rechazo nunca gasta nada ni da pistas.
--
-- M1. `add_item` (y `update_item` cuando cambian las opciones) rechaza con `invalid` un
--     producto activo cuya CATEGORÍA está desactivada. El menú ya lo ocultaba; una caja
--     con el menú viejo todavía podía agregarlo. Cambiar solo cantidad o nota de una
--     línea que ya estaba se sigue permitiendo (igual que con un producto desactivado).
--
-- Las funciones que conservan su firma se redefinen con `create or replace` (mismo
-- propietario y mismos privilegios).

alter table public.pin_authorizations
  add column subject_version integer,
  add constraint pin_authorizations_subject_version_check
    check (subject_version is null or (subject_id is not null and subject_version >= 1));

-- ---------------------------------------------------------------------------
-- pin_authorize: igual que en 0019, más `p_subject_version`
-- ---------------------------------------------------------------------------

drop function public.pin_authorize(uuid, uuid, uuid, text, text, uuid);

create function public.pin_authorize(
  p_org        uuid,
  p_requester  uuid,
  p_membership uuid,
  p_pin_hash   text,
  p_permission text,
  p_subject    uuid default null,
  p_subject_version integer default null
)
returns table (status text, authorized_by uuid, authorization_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  m           public.memberships%rowtype;
  v_requester uuid;
  v_internal  boolean;
  v_until     timestamptz;
  v_id        uuid;
  v_newest    timestamptz;
  v_tenth     timestamptz;
  v_detail    text := left(coalesce(p_permission, ''), 100);
begin
  -- Una versión solo tiene sentido junto a un sujeto y las versiones de cuenta empiezan
  -- en 1. Mal formada: no se mira el PIN ni se gasta un intento (el servidor ya lo
  -- filtra antes; esto es la segunda barrera).
  if p_subject_version is not null and (p_subject is null or p_subject_version < 1) then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  select r.id into v_requester
    from public.memberships r
   where r.id = p_requester and r.org_id = p_org and r.active;
  if v_requester is null then
    insert into public.access_log (org_id, event, detail)
    select o.id, 'pin_authorize_bad_requester', v_detail from public.orgs o where o.id = p_org;
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('pin-authorize-requester:' || v_requester::text, 0));

  select max(f.created_at), min(f.created_at) into v_newest, v_tenth
    from (
      select x.created_at
        from public.pin_authorize_failures x
       where x.requester_id = v_requester
       order by x.created_at desc
       limit 10
    ) f
  having count(*) = 10;
  if v_newest is not null
     and v_newest - v_tenth <= interval '15 minutes'
     and v_newest > now() - interval '15 minutes' then
    insert into public.access_log (org_id, actor_membership_id, event, detail)
    values (p_org, v_requester, 'pin_authorize_requester_locked', v_detail);
    return query select 'locked'::text, null::uuid, null::uuid;
    return;
  end if;

  select * into m
    from public.memberships x
   where x.id = p_membership and x.org_id = p_org
     for update;

  if not found then
    insert into public.access_log (org_id, actor_membership_id, event, detail)
    values (p_org, v_requester, 'pin_authorize_unknown', v_detail);
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  if not m.active then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_inactive', v_detail);
    return query select 'inactive'::text, null::uuid, null::uuid;
    return;
  end if;

  if m.role not in ('manager', 'owner')
     or not exists (
       select 1 from public.role_permissions rp
        where rp.org_id = m.org_id and rp.role = m.role and rp.permission_key = p_permission
     ) then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_no_permission', v_detail);
    return query select 'no_permission'::text, null::uuid, null::uuid;
    return;
  end if;

  select public.is_staff_email(u.email)
    into v_internal
    from auth.users u where u.id = m.user_id;

  if m.pin_hash is null or coalesce(m.pin_length, 0) <> 6 or coalesce(v_internal, true) then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_not_allowed', v_detail);
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  if m.pin_locked_until is not null and m.pin_locked_until > now() then
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_while_locked', v_detail);
    return query select 'locked'::text, null::uuid, null::uuid;
    return;
  end if;

  if p_pin_hash is not null and m.pin_hash = p_pin_hash then
    update public.memberships x
       set pin_failed_attempts = 0,
           pin_locked_until = null,
           pin_lock_level = case
             when x.pin_last_failure_at is null or x.pin_last_failure_at < now() - interval '1 hour' then 0
             else x.pin_lock_level
           end
     where x.id = m.id;
    delete from public.pin_authorizations a
     where a.org_id = m.org_id and a.expires_at < now() - interval '1 day';
    insert into public.pin_authorizations
      (org_id, authorized_by, requested_by, permission_key, subject_id, subject_version, expires_at)
    values (m.org_id, m.id, v_requester, p_permission, p_subject, p_subject_version,
            now() + interval '2 minutes')
    returning id into v_id;
    insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
    values (m.org_id, m.id, v_requester, 'pin_authorize_ok', v_detail);
    return query select 'ok'::text, m.id, v_id;
    return;
  end if;

  v_until := public.register_authorize_failure(m.id, v_requester, v_detail);
  return query
    select case when v_until is not null then 'locked' else 'invalid' end, null::uuid, null::uuid;
end;
$$;

revoke all on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- _consume_subject_authorization: además del sujeto exacto, la versión
-- ---------------------------------------------------------------------------

drop function public._consume_subject_authorization(uuid, uuid, uuid, uuid);

-- Canje estricto para `void_item` y `cancel_order`: el comprobante debe ser de
-- `sale.cancel` y traer EXACTAMENTE el sujeto pedido. Sobre la versión:
--   * si el comprobante trae versión, debe ser `p_version` (la de la cuenta bloqueada);
--   * si no trae, solo vale cuando `p_version_required` es falso (anular una línea).
-- `subject_id` y `subject_version` no cambian después de emitirse (el único cambio a
-- un comprobante es `used_at`), así que comprobar y canjear en dos pasos es seguro.
-- Devuelve la membresía que autorizó, o null (sin distinguir el motivo). Hay que
-- llamarla dentro de la transacción de la operación.
create function public._consume_subject_authorization(
  p_org              uuid,
  p_requester        uuid,
  p_authorization    uuid,
  p_subject          uuid,
  p_version          integer,
  p_version_required boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_authorization is null or p_subject is null or p_version is null
     or p_version_required is null
     or not exists (
       select 1 from public.pin_authorizations a
        where a.id = p_authorization and a.org_id = p_org and a.subject_id = p_subject
          and (a.subject_version = p_version
               or (a.subject_version is null and not p_version_required))
     ) then
    return null;
  end if;
  return public.consume_pin_authorization(p_org, p_requester, p_authorization, 'sale.cancel', p_subject);
end;
$$;

revoke all on function public._consume_subject_authorization(uuid, uuid, uuid, uuid, integer, boolean) from public, anon, authenticated;
grant execute on function public._consume_subject_authorization(uuid, uuid, uuid, uuid, integer, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- void_item (misma firma que en 0019; solo cambia el canje)
-- ---------------------------------------------------------------------------

create or replace function public.void_item(
  p_org uuid,
  p_order uuid,
  p_item uuid,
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
  v_can_cancel boolean;
  v_authorizer uuid;
  v_status text;
  v_version integer;
  v_shift uuid;
  v_shift_status text;
  v_i_status text;
  v_i_sent timestamptz;
  v_totals jsonb;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_can_cancel := public.has_permission(p_org, 'sale.cancel');
  if not v_can_cancel and p_authorization is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_expected_version is null or p_item is null
     or v_reason is null or length(v_reason) not between 1 and 200 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select o.status, o.version, o.shift_id into v_status, v_version, v_shift
    from public.orders o
   where o.org_id = p_org and o.id = p_order
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  select s.status into v_shift_status
    from public.shifts s where s.org_id = p_org and s.id = v_shift;
  if v_shift_status is distinct from 'open' then
    raise exception 'no_open_shift' using errcode = 'P0001';
  end if;
  if v_version <> p_expected_version then
    raise exception 'stale' using errcode = 'P0001';
  end if;

  select i.status, i.sent_at into v_i_status, v_i_sent
    from public.order_items i
   where i.org_id = p_org and i.order_id = p_order and i.id = p_item
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_i_status <> 'active' or v_i_sent is null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  -- Lo último antes de escribir: si algo de arriba falló, el comprobante no se tocó
  -- (y si algo de abajo falla, esta transacción entera se deshace y tampoco).
  if not v_can_cancel then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, p_item, v_version, false
    );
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
   where org_id = p_org and id = p_item;

  v_totals := public._recalc_order(p_org, p_order, v_version + 1);
  return jsonb_build_object('item_id', p_item, 'version', v_version + 1) || v_totals;
end;
$$;

-- ---------------------------------------------------------------------------
-- cancel_order (misma firma que en 0016/0019/0021; solo cambia el canje)
-- ---------------------------------------------------------------------------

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

  -- Solo lo ya enviado a cocina exige autorización. El comprobante debe ser de ESTA
  -- cuenta y de ESTA versión (la que se acaba de bloquear y comparar): lo que el
  -- gerente vio es exactamente lo que se anula.
  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order
       and i.status = 'active' and i.sent_at is not null
  ) and not public.has_permission(p_org, 'sale.cancel') then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, p_order, v_version, true
    );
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

-- ---------------------------------------------------------------------------
-- _price_line (misma firma que en 0017): la categoría del producto debe estar activa
-- ---------------------------------------------------------------------------

create or replace function public._price_line(p_org uuid, p_product uuid, p_modifier_ids uuid[])
returns table (
  o_product_name  text,
  o_base_cents    integer,
  o_rate_bps      integer,
  o_tax_kind      text,
  o_options_cents bigint,
  o_options       jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name   text;
  v_base   integer;
  v_active boolean;
  v_cat_active boolean;
  v_rate   integer;
  v_kind   text;
  v_found  bigint;
  v_sum    bigint;
  v_opts   jsonb;
begin
  if p_modifier_ids is null
     or cardinality(p_modifier_ids) > 50
     or exists (select 1 from unnest(p_modifier_ids) x where x is null)
     or (select count(distinct x) from unnest(p_modifier_ids) x) <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select p.name, p.base_price_cents, p.active, c.active, t.rate_bps, t.kind
    into v_name, v_base, v_active, v_cat_active, v_rate, v_kind
    from public.products p
    join public.categories c on c.org_id = p.org_id and c.id = p.category_id
    join public.taxes t on t.org_id = p.org_id and t.id = p.tax_id
   where p.org_id = p_org and p.id = p_product;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- Un producto activo de una categoría desactivada tampoco se vende (el menú ya lo oculta).
  if not v_active or not v_cat_active then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if v_kind = 'exempt' then
    v_rate := 0;
  end if;

  -- Cada opción: del negocio, activa y de un grupo que el producto ofrece.
  select count(*) into v_found
    from public.modifiers m
   where m.org_id = p_org
     and m.id = any (p_modifier_ids)
     and m.active
     and exists (
       select 1 from public.product_modifier_groups pg
        where pg.org_id = p_org and pg.product_id = p_product and pg.group_id = m.group_id
     );
  if v_found <> cardinality(p_modifier_ids) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Cada grupo del producto: min_select <= elegidas <= max_select (un grupo
  -- obligatorio sin elegir también falla).
  if exists (
    select 1
      from public.product_modifier_groups pg
      join public.modifier_groups g on g.org_id = pg.org_id and g.id = pg.group_id
     where pg.org_id = p_org and pg.product_id = p_product
       and (select count(*) from public.modifiers m
             where m.org_id = p_org and m.group_id = g.id and m.id = any (p_modifier_ids))
           not between g.min_select and g.max_select
  ) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Cada opción con sección necesita su precio de sección para ESTE producto.
  if exists (
    select 1 from public.modifiers m
     where m.org_id = p_org and m.id = any (p_modifier_ids) and m.section_id is not null
       and not exists (
         select 1 from public.section_prices sp
          where sp.org_id = p_org and sp.product_id = p_product and sp.section_id = m.section_id
       )
  ) then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select coalesce(sum(x.price), 0),
         coalesce(jsonb_agg(
           jsonb_build_object(
             'modifier_id', x.id, 'name', x.name,
             'section_name', x.section_name, 'price_cents', x.price
           ) order by x.group_sort, x.mod_sort, x.name, x.id
         ), '[]'::jsonb)
    into v_sum, v_opts
    from (
      select m.id, m.name, s.name as section_name,
             (case when m.section_id is null then m.price_cents else sp.price_cents end)::bigint as price,
             g.sort_order as group_sort, m.sort_order as mod_sort
        from public.modifiers m
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
        left join public.modifier_sections s on s.org_id = m.org_id and s.id = m.section_id
        left join public.section_prices sp
               on sp.org_id = m.org_id and sp.product_id = p_product and sp.section_id = m.section_id
       where m.org_id = p_org and m.id = any (p_modifier_ids)
    ) x;

  return query select v_name, v_base, v_rate, v_kind, v_sum, v_opts;
end;
$$;


-- ---------------------------------------------------------------------------
-- _reprice_item (misma firma que en 0020): si cambian las opciones, categoría activa
-- ---------------------------------------------------------------------------

create or replace function public._reprice_item(
  p_org           uuid,
  p_item          uuid,
  p_product       uuid,
  p_modifier_ids  uuid[]
)
returns table (o_options_cents bigint, o_options jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_existing uuid[];
  v_added    uuid[];
  v_kept     integer;
  v_changed  boolean;
  v_active   boolean;
  v_sum      bigint;
  v_opts     jsonb;
begin
  select coalesce(array_agg(m.modifier_id), '{}'::uuid[]) into v_existing
    from public.order_item_modifiers m
   where m.org_id = p_org and m.item_id = p_item;
  select coalesce(array_agg(x), '{}'::uuid[]) into v_added
    from unnest(p_modifier_ids) x
   where x <> all (v_existing);
  v_kept := cardinality(p_modifier_ids) - cardinality(v_added);
  v_changed := cardinality(v_added) > 0 or cardinality(v_existing) <> v_kept;

  if v_changed then
    -- Producto activo Y de una categoría activa (como `_price_line`).
    select p.active and c.active into v_active
      from public.products p
      join public.categories c on c.org_id = p.org_id and c.id = p.category_id
     where p.org_id = p_org and p.id = p_product;
    if v_active is distinct from true then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    -- Cada opción nueva: del negocio, activa y de un grupo que el producto ofrece.
    if (select count(*)
          from public.modifiers m
         where m.org_id = p_org
           and m.id = any (v_added)
           and m.active
           and exists (
             select 1 from public.product_modifier_groups pg
              where pg.org_id = p_org and pg.product_id = p_product and pg.group_id = m.group_id
           )) <> cardinality(v_added) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    -- Cada grupo del producto: min_select <= elegidas <= max_select, sobre la
    -- selección final (las que se conservan cuentan por su grupo en el catálogo).
    if exists (
      select 1
        from public.product_modifier_groups pg
        join public.modifier_groups g on g.org_id = pg.org_id and g.id = pg.group_id
       where pg.org_id = p_org and pg.product_id = p_product
         and (select count(*) from public.modifiers m
               where m.org_id = p_org and m.group_id = g.id and m.id = any (p_modifier_ids))
             not between g.min_select and g.max_select
    ) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;

    -- Cada opción nueva con sección necesita su precio de sección para ESTE producto.
    if exists (
      select 1 from public.modifiers m
       where m.org_id = p_org and m.id = any (v_added) and m.section_id is not null
         and not exists (
           select 1 from public.section_prices sp
            where sp.org_id = p_org and sp.product_id = p_product and sp.section_id = m.section_id
         )
    ) then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  end if;

  select coalesce(sum(x.price), 0),
         coalesce(jsonb_agg(
           jsonb_build_object(
             'modifier_id', x.id, 'name', x.name,
             'section_name', x.section_name, 'price_cents', x.price
           ) order by x.group_sort, x.mod_sort, x.name, x.id
         ), '[]'::jsonb)
    into v_sum, v_opts
    from (
      -- Conservadas: lo guardado en la línea.
      select om.modifier_id as id, om.name_snapshot as name,
             om.section_name_snapshot as section_name, om.price_cents::bigint as price,
             g.sort_order as group_sort, m.sort_order as mod_sort
        from public.order_item_modifiers om
        join public.modifiers m on m.org_id = om.org_id and m.id = om.modifier_id
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
       where om.org_id = p_org and om.item_id = p_item and om.modifier_id = any (p_modifier_ids)
      union all
      -- Nuevas: el catálogo vigente.
      select m.id, m.name, s.name,
             (case when m.section_id is null then m.price_cents else sp.price_cents end)::bigint,
             g.sort_order, m.sort_order
        from public.modifiers m
        join public.modifier_groups g on g.org_id = m.org_id and g.id = m.group_id
        left join public.modifier_sections s on s.org_id = m.org_id and s.id = m.section_id
        left join public.section_prices sp
               on sp.org_id = m.org_id and sp.product_id = p_product and sp.section_id = m.section_id
       where m.org_id = p_org and m.id = any (v_added)
    ) x;

  return query select v_sum, v_opts;
end;
$$;
