-- Bloque 3A, Tarea 6: comprobante de autorización atado al objetivo, anular una línea
-- enviada (`void_item`) y cancelar una cuenta con líneas enviadas (`cancel_order`).
--
-- Comprobante atado al objetivo (cierra el pendiente "recibo no atado a la venta
-- objetivo" de docs/PRE_PRODUCCION.md):
--   * `pin_authorizations.subject_id` (uuid, opcional, sin clave foránea: el sujeto es
--     una línea o una cuenta, y mañana puede ser otra cosa). `pin_authorize` lo guarda
--     y `consume_pin_authorization` lo exige: un comprobante CON sujeto solo sirve para
--     ese sujeto; uno SIN sujeto se comporta exactamente como antes (los llamadores
--     del Bloque 1 no cambian). Un sujeto distinto no se distingue de un comprobante
--     inexistente, vencido o ya canjeado: devuelve null, sin pistas.
--   * `void_item` y `cancel_order` son más estrictos: exigen que el comprobante traiga
--     el sujeto exacto (la línea o la cuenta). Un comprobante de `sale.cancel` sin
--     sujeto no sirve para anular una línea concreta (si no, un gerente que autorizó
--     una cosa autorizaría cualquier otra durante 2 minutos).
--   * El canje ocurre DENTRO de la transacción de la operación: si cualquier otra cosa
--     falla, todo se deshace y el comprobante NO queda gastado.
--
-- Cambiar la lista de argumentos exige borrar la firma vieja y crear la nueva: se
-- conservan `security definer`, `search_path` vacío, nombres calificados y el reparto
-- de privilegios (solo `service_role`).

alter table public.pin_authorizations add column subject_id uuid;

-- ---------------------------------------------------------------------------
-- pin_authorize: igual que en 0008, más `p_subject`
-- ---------------------------------------------------------------------------

drop function public.pin_authorize(uuid, uuid, uuid, text, text);

create function public.pin_authorize(
  p_org        uuid,
  p_requester  uuid,
  p_membership uuid,
  p_pin_hash   text,
  p_permission text,
  p_subject    uuid default null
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
      (org_id, authorized_by, requested_by, permission_key, subject_id, expires_at)
    values (m.org_id, m.id, v_requester, p_permission, p_subject, now() + interval '2 minutes')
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


revoke all on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- consume_pin_authorization: igual que en 0007, más `p_subject`
-- ---------------------------------------------------------------------------

drop function public.consume_pin_authorization(uuid, uuid, uuid, text);

create function public.consume_pin_authorization(
  p_org           uuid,
  p_requester     uuid,
  p_authorization uuid,
  p_permission    text,
  p_subject       uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_by uuid;
begin
  update public.pin_authorizations a
     set used_at = now()
   where a.id = p_authorization
     and a.org_id = p_org
     and a.requested_by = p_requester
     and a.permission_key = p_permission
     -- Con sujeto, solo para ese sujeto (`x = null` nunca es verdadero: sin
     -- `p_subject`, un comprobante con sujeto no sirve). Sin sujeto, como antes.
     and (a.subject_id is null or a.subject_id = p_subject)
     and a.used_at is null
     and a.expires_at > now()
     and exists (
       select 1 from public.memberships r
        where r.id = a.requested_by and r.org_id = a.org_id and r.active
     )
     and exists (
       select 1
         from public.memberships m
         join public.role_permissions rp
           on rp.org_id = m.org_id and rp.role = m.role and rp.permission_key = a.permission_key
        where m.id = a.authorized_by
          and m.org_id = a.org_id
          and m.active
          and m.role in ('manager', 'owner')
     )
  returning a.authorized_by into v_by;
  if v_by is null then
    return null;
  end if;
  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (p_org, v_by, p_requester, 'pin_authorization_used', left(p_permission, 100));
  return v_by;
end;
$$;

revoke all on function public.consume_pin_authorization(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_pin_authorization(uuid, uuid, uuid, text, uuid) to service_role;

-- Canje estricto para `void_item` y `cancel_order`: el comprobante debe traer
-- EXACTAMENTE el sujeto pedido (no basta uno sin sujeto) y ser de `sale.cancel`.
-- Devuelve la membresía que autorizó, o null (sin distinguir el motivo). Hay que
-- llamarla dentro de la transacción de la operación.
create function public._consume_subject_authorization(
  p_org           uuid,
  p_requester     uuid,
  p_authorization uuid,
  p_subject       uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_authorization is null or p_subject is null
     or not exists (
       select 1 from public.pin_authorizations a
        where a.id = p_authorization and a.org_id = p_org and a.subject_id = p_subject
     ) then
    return null;
  end if;
  return public.consume_pin_authorization(p_org, p_requester, p_authorization, 'sale.cancel', p_subject);
end;
$$;

revoke all on function public._consume_subject_authorization(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public._consume_subject_authorization(uuid, uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- void_item
-- ---------------------------------------------------------------------------

-- Anula una línea ACTIVA y YA ENVIADA (una sin enviar se quita con `remove_item`:
-- `conflict`). Exige que quien llama tenga `sale.cancel` o un comprobante de
-- `sale.cancel` cuyo sujeto sea esta línea, canjeado en esta misma transacción.
-- Solo cambia status, voided_by, void_reason, authorized_by y voided_at (la transición
-- que permite el disparador de la 0016); recalcula los totales desde las líneas
-- activas y sube la versión. Devuelve {item_id, version, subtotal_cents, tax_cents,
-- total_cents}. Errores: forbidden (42501), invalid, not_found, stale, conflict,
-- no_open_shift (P0001).
create function public.void_item(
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
    v_authorizer := public._consume_subject_authorization(p_org, v_member, p_authorization, p_item);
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

revoke all on function public.void_item(uuid, uuid, uuid, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.void_item(uuid, uuid, uuid, integer, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- cancel_order completa
-- ---------------------------------------------------------------------------

-- Misma firma que en 0016 (`create or replace` conserva propietario y privilegios).
--   * Sin líneas activas enviadas: se cancela como siempre, sin autorización. Las
--     líneas sin enviar se dejan como están (la cuenta cancelada queda congelada con
--     ellas); sus totales no cambian.
--   * Con líneas activas enviadas: exige `sale.cancel` o un comprobante de `sale.cancel`
--     cuyo sujeto sea ESTA cuenta (canjeado en esta transacción). Primero se anulan
--     todas esas líneas (con quien cancela, el motivo, quien autoriza y la hora),
--     mientras la cuenta sigue abierta (en cuanto está cancelada es inmutable);
--     después se recalculan los totales desde las líneas activas y SOLO ENTONCES la
--     cuenta pasa a `cancelled`.
-- Devuelve {order_id, version, status, voided_items}.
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

  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order
       and i.status = 'active' and i.sent_at is not null
  ) then
    if not public.has_permission(p_org, 'sale.cancel') then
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
     where org_id = p_org and order_id = p_order
       and status = 'active' and sent_at is not null;
    get diagnostics v_voided = row_count;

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
