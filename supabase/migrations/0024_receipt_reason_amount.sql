-- Bloque 3B, Tarea 2: el comprobante de gerente queda atado, EN LA BASE, al motivo y
-- al importe que el gerente vio (cierra el pendiente de docs/PRE_PRODUCCION.md: "el
-- motivo de una anulación solo lo compara la pantalla").
--
-- Hasta la 0022 el comprobante ataba quién lo pidió, el permiso, el sujeto (línea o
-- cuenta) y la versión de la cuenta. Un cajero que llamara a la acción directamente
-- podía guardar un motivo distinto del que el gerente leyó al teclear su PIN; y las
-- operaciones de este bloque (descuento manual, quitar una promoción, reembolso)
-- necesitan además que el gerente autorice UN IMPORTE concreto, no "un descuento".
--
--   * `pin_authorizations.subject_reason` (texto recortado, 1 a 200) y
--     `subject_amount_cents` (entero, 0 o más): opcionales y solo junto a un sujeto.
--   * `pin_authorize` recibe `p_subject_reason` y `p_subject_amount_cents` y los
--     guarda (el motivo, con `btrim`). Cambia la lista de argumentos: se borra la firma
--     de la 0022 y se crea la nueva con lo mismo de siempre (`security definer`,
--     `search_path` vacío, solo `service_role`). El resto del cuerpo no cambia.
--   * `_consume_subject_authorization` se generaliza: ya no fija `sale.cancel`, recibe
--     el permiso; y exige, además del sujeto y la versión (como en la 0022), que el
--     motivo guardado sea `btrim(p_reason)` y que el importe guardado sea el mismo
--     (`is not distinct from`: sin importe solo casa con sin importe; 0 no es "sin
--     importe"). Un comprobante emitido sin motivo ya no sirve para ninguna operación
--     de cuenta. Devuelve la membresía que autorizó, o null sin distinguir la causa.
--     Todo se comprueba y se canjea en UNA sola sentencia `update`: dos canjes
--     simultáneos compiten por el candado de la fila y solo uno la encuentra sin usar.
--     Un rechazo no gasta el comprobante (no escribe nada), y si la operación que la
--     llama falla después, su transacción entera se deshace y el canje con ella.
--     Las Tareas 3, 4 y 6 la llaman con esta firma y su propio permiso.
--   * `void_item` y `cancel_order` conservan su firma pública (`create or replace`:
--     mismo propietario y mismos privilegios) y pasan `sale.cancel`, su motivo ya
--     recortado e importe nulo.
--
-- `consume_pin_authorization` (la genérica de la 0019, solo `service_role`) no cambia:
-- ninguna operación de cuentas pasa por ella.

alter table public.pin_authorizations
  add column subject_reason text,
  add column subject_amount_cents integer,
  add constraint pin_authorizations_subject_reason_check
    check (
      subject_reason is null
      or (subject_id is not null
          and subject_reason = btrim(subject_reason)
          and char_length(subject_reason) between 1 and 200)
    ),
  add constraint pin_authorizations_subject_amount_check
    check (
      subject_amount_cents is null
      or (subject_id is not null and subject_amount_cents >= 0)
    );

-- ---------------------------------------------------------------------------
-- pin_authorize: igual que en 0022, más `p_subject_reason` y `p_subject_amount_cents`
-- ---------------------------------------------------------------------------

drop function public.pin_authorize(uuid, uuid, uuid, text, text, uuid, integer);

create function public.pin_authorize(
  p_org        uuid,
  p_requester  uuid,
  p_membership uuid,
  p_pin_hash   text,
  p_permission text,
  p_subject    uuid default null,
  p_subject_version integer default null,
  p_subject_reason text default null,
  p_subject_amount_cents integer default null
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
  v_reason    text := btrim(p_subject_reason);
begin
  -- Una versión solo tiene sentido junto a un sujeto y las versiones de cuenta empiezan
  -- en 1. Mal formada: no se mira el PIN ni se gasta un intento (el servidor ya lo
  -- filtra antes; esto es la segunda barrera).
  if p_subject_version is not null and (p_subject is null or p_subject_version < 1) then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;

  -- Motivo e importe (0024): solo junto a un sujeto. El motivo se guarda recortado y mide
  -- de 1 a 200 (el mismo límite que el motivo de las operaciones); el importe son centavos
  -- enteros, 0 o más. Mal formados: igual que la versión, ni se mira el PIN ni se gasta
  -- un intento.
  if (p_subject_reason is not null
      and (p_subject is null or char_length(v_reason) not between 1 and 200))
     or (p_subject_amount_cents is not null
         and (p_subject is null or p_subject_amount_cents < 0)) then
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
      (org_id, authorized_by, requested_by, permission_key, subject_id, subject_version,
       subject_reason, subject_amount_cents, expires_at)
    values (m.org_id, m.id, v_requester, p_permission, p_subject, p_subject_version,
            v_reason, p_subject_amount_cents, now() + interval '2 minutes')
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

revoke all on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid, integer, text, integer) from public, anon, authenticated;
grant execute on function public.pin_authorize(uuid, uuid, uuid, text, text, uuid, integer, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- _consume_subject_authorization: permiso, sujeto, versión, motivo e importe
-- ---------------------------------------------------------------------------

drop function public._consume_subject_authorization(uuid, uuid, uuid, uuid, integer, boolean);

-- Canje estricto de un comprobante atado a un sujeto. Solo lo encuentra si TODO coincide:
--   * es del negocio `p_org`, lo pidió `p_requester` (que sigue activo) y es del permiso
--     `p_permission`;
--   * su sujeto es EXACTAMENTE `p_subject` (uno sin sujeto no sirve);
--   * versión: si el comprobante la trae, es `p_version`; si no la trae, solo vale
--     cuando `p_version_required` es falso;
--   * su motivo es `btrim(p_reason)` (uno sin motivo no sirve);
--   * su importe es `p_amount_cents` (nulo solo con nulo);
--   * no está usado ni vencido;
--   * quien lo firmó sigue siendo gerente o dueño activo del negocio y su rol conserva
--     ese permiso.
-- Devuelve la membresía que autorizó, o null (sin distinguir la causa). Hay que llamarla
-- dentro de la transacción de la operación, lo último antes de escribir.
create function public._consume_subject_authorization(
  p_org              uuid,
  p_requester        uuid,
  p_authorization    uuid,
  p_permission       text,
  p_subject          uuid,
  p_version          integer,
  p_version_required boolean,
  p_reason           text,
  p_amount_cents     integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(p_reason);
  v_by     uuid;
begin
  if p_org is null or p_requester is null or p_authorization is null
     or p_permission is null or p_subject is null
     or p_version is null or p_version_required is null
     or v_reason is null or v_reason = '' then
    return null;
  end if;

  update public.pin_authorizations a
     set used_at = now()
   where a.id = p_authorization
     and a.org_id = p_org
     and a.requested_by = p_requester
     and a.permission_key = p_permission
     and a.subject_id = p_subject
     and (a.subject_version = p_version
          or (a.subject_version is null and not p_version_required))
     and a.subject_reason = v_reason
     and a.subject_amount_cents is not distinct from p_amount_cents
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

revoke all on function public._consume_subject_authorization(uuid, uuid, uuid, text, uuid, integer, boolean, text, integer) from public, anon, authenticated;
grant execute on function public._consume_subject_authorization(uuid, uuid, uuid, text, uuid, integer, boolean, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- void_item (misma firma que en 0019/0022; el canje lleva permiso, motivo e importe nulo)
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
  -- (y si algo de abajo falla, esta transacción entera se deshace y tampoco). El
  -- comprobante debe ser de 'sale.cancel', de ESTA línea, con el MISMO motivo que se va
  -- a guardar (ya recortado) y sin importe.
  if not v_can_cancel then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'sale.cancel', p_item, v_version, false, v_reason, null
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
-- cancel_order (misma firma que en 0016/0019/0021/0022; el canje lleva permiso, motivo
-- e importe nulo)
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
  -- gerente vio es exactamente lo que se anula, con el motivo que vio (0024) y sin importe.
  if exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order
       and i.status = 'active' and i.sent_at is not null
  ) and not public.has_permission(p_org, 'sale.cancel') then
    v_authorizer := public._consume_subject_authorization(
      p_org, v_member, p_authorization, 'sale.cancel', p_order, v_version, true, v_reason, null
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
