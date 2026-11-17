-- Bloque 4, Tarea 2: correcciones de checadas con comprobante de gerente (`clock_correct`),
-- borrado de la foto de una checada (`clock_photo_forget`, `_clock_photo_failed`) y
-- presentes del corte de propinas según el reloj checador (`shift_clocked_members`).
--
-- Reglas (plan del Bloque 4, Global Constraints y Tarea 2):
--   * No redefine `pin_authorize`, `consume_pin_authorization` ni
--     `_consume_subject_authorization`: usa la de la 0030 tal cual (`clock_timestamp()`,
--     compara permiso, sujeto, versión, motivo e importe; un rechazo no escribe nada).
--   * Atadura del comprobante de corrección: permiso `clock.correct`, sujeto = la checada
--     que se corrige (`p_entry`, al reemplazar o anular) o la persona (`p_staff`, al agregar
--     con `p_entry` nulo), versión = código del tipo (`in` 1, `out` 2, `void` 3; exigida),
--     motivo recortado, importe = minuto Unix de la hora corregida (nulo para `void`). Así
--     el comprobante de una checada no sirve para otra, ni uno de "agregar" para reemplazar
--     (la checada implica a la persona: se exige que sea suya).
--   * `time_entries` sigue siendo solo inserción: una corrección es otra fila que apunta a la
--     original (`corrects_entry_id`); la original no se toca. Lo único que se actualiza es la
--     ruta de la foto (lo permite la guardia de la 0034).
--   * Funciones `security definer`, `search_path = ''`; las de sesión comprueban
--     `_caller_membership` + `has_permission` y la sucursal; `_clock_photo_failed` es solo
--     de `service_role`.
--   * Bloqueo: persona (`staff_members` `for update`) → registros. `clock_correct` no toma el
--     candado de sucursal; `clock_punch` toma sucursal → persona, así que el orden es
--     compatible (sin interbloqueos) y las dos se serializan por la persona.
--   * Errores (message exacto): forbidden (42501); invalid, not_found, conflict (P0001).

-- ---------------------------------------------------------------------------
-- Ayudante interno: forma pública de una corrección
-- ---------------------------------------------------------------------------

create function public._clock_correction_json(p public.time_entries)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'entry_id', p.id, 'staff_id', p.staff_id, 'kind', p.kind, 'occurred_at', p.occurred_at,
    'corrects_entry_id', p.corrects_entry_id, 'authorized_by', p.authorized_by)
$$;

revoke all on function public._clock_correction_json(public.time_entries) from public, anon, authenticated;
grant execute on function public._clock_correction_json(public.time_entries) to service_role;

-- ---------------------------------------------------------------------------
-- clock_correct (sesión; clock.view + comprobante de clock.correct)
-- ---------------------------------------------------------------------------

-- Agrega una checada olvidada (`p_entry` nulo, `in`/`out` a la hora `p_at`), reemplaza la
-- hora o el tipo de una (`p_entry` + `in`/`out` + `p_at`) o la anula (`p_entry` + `void`,
-- `p_at` nulo). Quien llama necesita `clock.view`; quien autoriza, `clock.correct` y ser
-- gerente o dueño (lo comprueba el canje del comprobante, pedido por quien llama).
--
-- Orden:
--   1. membresía y `clock.view` (forbidden); forma (invalid): motivo recortado de 1 a 200
--      sin caracteres de control; `p_at` en minuto exacto y no futuro; `void` solo con
--      `p_entry` y `p_at` nulo; sin `p_entry` solo `in`/`out`;
--   2. sucursal del negocio (forbidden);
--   3. persona de la sucursal `for update` (not_found);
--   4. mismo `p_request_id` ya usado: si es la misma corrección (persona, sucursal, quien la
--      hizo, tipo, original, hora y motivo) y `p_authorization` es un comprobante pedido por
--      quien llama con ese mismo alcance, se devuelve lo guardado SIN canjear nada; con otro
--      cuerpo, `conflict`; sin un comprobante de ese alcance, `forbidden`;
--   5. `p_entry` de otra persona o sucursal: not_found; ya corregida: conflict; una anulación
--      no se corrige: invalid; `|p_at − original| > 24 h`: invalid;
--   6. canje del comprobante, con sujeto = `p_entry` (reemplazar o anular) o `p_staff`
--      (agregar) (forbidden si no casa; un rechazo no lo gasta);
--   7. inserción (`void` toma `occurred_at` del original). Dos correcciones simultáneas de la
--      misma fila: la segunda espera la persona y responde `conflict` (la unicidad de
--      `corrects_entry_id` es la última defensa);
--   8. no deja dos entradas efectivas seguidas de la persona a menos de `stale_open_hours`
--      (las que cambian con esta corrección): conflict, y todo se revierte (también el canje).
--
-- Devuelve {entry_id, staff_id, kind, occurred_at, corrects_entry_id, authorized_by}.
create function public.clock_correct(
  p_org           uuid,
  p_branch        uuid,
  p_staff         uuid,
  p_entry         uuid,
  p_kind          text,
  p_at            timestamptz,
  p_reason        text,
  p_request_id    uuid,
  p_authorization uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member     uuid;
  v_subject    uuid := coalesce(p_entry, p_staff);
  v_reason     text := btrim(p_reason);
  v_code       integer;
  v_amount     integer;
  v_now        timestamptz;
  v_orig       public.time_entries%rowtype;
  v_existing   public.time_entries%rowtype;
  v_row        public.time_entries%rowtype;
  v_at         timestamptz;
  v_authorizer uuid;
  v_stale      interval;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'clock.view') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Forma (nada se toca todavía).
  v_now := clock_timestamp();
  if p_staff is null or p_request_id is null or p_kind is null
     or p_kind not in ('in', 'out', 'void')
     or v_reason is null or length(v_reason) not between 1 and 200 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  if p_kind = 'void' then
    if p_entry is null or p_at is not null then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  elsif p_at is null
        or mod(extract(epoch from p_at), 60) <> 0
        or p_at > v_now then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_code := case p_kind when 'in' then 1 when 'out' then 2 else 3 end;
  if p_at is not null then
    -- Minuto Unix: cabe en `integer` hasta el año 6053; fuera de eso ningún comprobante casa.
    if extract(epoch from p_at) / 60 not between -2147483648 and 2147483647 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    v_amount := floor(extract(epoch from p_at) / 60)::integer;
  end if;

  perform public._assert_branch_in_org(p_org, p_branch);

  -- La persona de esta sucursal, `for update`: serializa con `clock_punch` (que la toma tras
  -- el candado de sucursal) y con otra corrección de la misma persona.
  perform 1 from public.staff_members s
    where s.org_id = p_org and s.branch_id = p_branch and s.id = p_staff
      for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  -- Reintento del mismo intento.
  select e.* into v_existing
    from public.time_entries e
   where e.org_id = p_org and e.request_id = p_request_id;
  if found then
    if v_existing.source <> 'correction'
       or v_existing.branch_id <> p_branch
       or v_existing.staff_id <> p_staff
       or v_existing.corrected_by <> v_member
       or v_existing.kind <> p_kind
       or v_existing.corrects_entry_id is distinct from p_entry
       or v_existing.reason <> v_reason
       or (p_kind <> 'void' and v_existing.occurred_at <> p_at) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    -- Quien reintenta debe tener un comprobante de este mismo alcance que él pidió (gastado
    -- en la primera vez o uno nuevo, que no se gasta). No se vuelve a canjear.
    if p_authorization is null or not exists (
      select 1 from public.pin_authorizations a
       where a.id = p_authorization
         and a.org_id = p_org
         and a.requested_by = v_member
         and a.permission_key = 'clock.correct'
         and a.subject_id = v_subject
         and a.subject_version = v_code
         and a.subject_reason = v_reason
         and a.subject_amount_cents is not distinct from v_amount
    ) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    return public._clock_correction_json(v_existing);
  end if;

  -- La checada que se corrige: de esta persona y sucursal, no anulación, sin corregir.
  if p_entry is not null then
    select e.* into v_orig
      from public.time_entries e
     where e.org_id = p_org and e.id = p_entry
       and e.branch_id = p_branch and e.staff_id = p_staff;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
    if v_orig.kind = 'void' then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from public.time_entries c
       where c.org_id = p_org and c.corrects_entry_id = p_entry
    ) then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
    if p_kind <> 'void' and abs(extract(epoch from (p_at - v_orig.occurred_at))) > 24 * 3600 then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
  end if;

  v_authorizer := public._consume_subject_authorization(
    p_org, v_member, p_authorization, 'clock.correct', v_subject, v_code, true, v_reason, v_amount
  );
  if v_authorizer is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_at := case when p_kind = 'void' then v_orig.occurred_at else p_at end;
  begin
    insert into public.time_entries
      (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source,
       corrects_entry_id, reason, corrected_by, authorized_by, request_id)
    values
      (p_org, p_branch, p_staff, p_kind, v_at, 'none', 'correction',
       p_entry, v_reason, v_member, v_authorizer, p_request_id)
    returning * into v_row;
  exception when unique_violation then
    -- La original se acaba de corregir, o el `request_id` se acaba de usar en otra persona.
    raise exception 'conflict' using errcode = 'P0001';
  end;

  -- Sin dos entradas efectivas seguidas (a menos de `stale_open_hours`; una entrada más vieja
  -- sin salida es una salida olvidada, igual que en `clock_punch`). Solo se miran los pares
  -- que esta corrección crea: los que incluyen la fila nueva y los que quedan juntos al
  -- quitar la original.
  v_stale := make_interval(hours => (public._attendance_settings(p_org, p_branch)).stale_open_hours);
  if exists (
    with eff as (
      select e.id, e.kind, e.occurred_at,
             lag(e.id) over w as prev_id,
             lag(e.kind) over w as prev_kind,
             lag(e.occurred_at) over w as prev_at
        from public.time_entries e
       where e.org_id = p_org and e.staff_id = p_staff
         and e.kind <> 'void'
         and not exists (
           select 1 from public.time_entries c
            where c.org_id = e.org_id and c.corrects_entry_id = e.id)
      window w as (order by e.occurred_at, e.id)
    )
    select 1 from eff
     where eff.kind = 'in' and eff.prev_kind = 'in'
       and eff.occurred_at - eff.prev_at < v_stale
       and (eff.id = v_row.id or eff.prev_id = v_row.id
            or (p_entry is not null
                and eff.prev_at <= v_orig.occurred_at and v_orig.occurred_at <= eff.occurred_at))
  ) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  return public._clock_correction_json(v_row);
end;
$$;

revoke all on function public.clock_correct(uuid, uuid, uuid, uuid, text, timestamptz, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.clock_correct(uuid, uuid, uuid, uuid, text, timestamptz, text, uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Fotos de checada
-- ---------------------------------------------------------------------------

-- Olvida la foto de una checada de esta sucursal (`clock.correct`): pone `photo_path` a
-- nulo (`photo_status` queda `taken`: sí se tomó). El servidor borra después el objeto de
-- Storage con la ruta devuelta. Sin foto: conflict. Deja en `access_log` quién la borró
-- (`clock_photo_forgotten`, membresía = quien llama, detalle = id de la checada).
-- Devuelve {entry_id, old_path}.
create function public.clock_photo_forget(p_org uuid, p_branch uuid, p_entry uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_path   text;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'clock.correct') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_entry is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  select e.photo_path into v_path
    from public.time_entries e
   where e.org_id = p_org and e.branch_id = p_branch and e.id = p_entry
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_path is null then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  update public.time_entries
     set photo_path = null
   where org_id = p_org and id = p_entry;

  insert into public.access_log (org_id, membership_id, actor_membership_id, event, detail)
  values (p_org, v_member, v_member, 'clock_photo_forgotten', p_entry::text);

  return jsonb_build_object('entry_id', p_entry, 'old_path', v_path);
end;
$$;

revoke all on function public.clock_photo_forget(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.clock_photo_forget(uuid, uuid, uuid) to authenticated;

-- La subida de la foto falló después de registrar la checada (solo el servidor): ruta nula
-- y `photo_status` `failed`. Sin ruta ya (olvidada o marcada antes), no hace nada.
-- Checada inexistente en el negocio: not_found.
create function public._clock_photo_failed(p_org uuid, p_entry uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_org is null or p_entry is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  perform 1 from public.time_entries e
    where e.org_id = p_org and e.id = p_entry
      for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  update public.time_entries
     set photo_path = null, photo_status = 'failed'
   where org_id = p_org and id = p_entry and photo_path is not null;
end;
$$;

revoke all on function public._clock_photo_failed(uuid, uuid) from public, anon, authenticated;
grant execute on function public._clock_photo_failed(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- shift_clocked_members (sesión; shift.manage)
-- ---------------------------------------------------------------------------

-- Presentes de un turno de caja según el reloj checador, para proponer el reparto de
-- propinas. `uses_clock`: la sucursal tiene alguna persona activa enlazada a una cuenta.
-- `membership_ids` (orden por id): membresías activas enlazadas a una persona activa de la
-- sucursal que tiene un registro efectivo (no anulado ni sustituido) dentro de
-- `[opened_at, coalesce(closed_at, ahora)]`, o cuyo último registro efectivo anterior a
-- `opened_at` es una entrada de menos de `stale_open_hours` antes de abrir. Turno de otra
-- sucursal: not_found. Devuelve {uses_clock, membership_ids}. `volatile` (por omisión):
-- usa `clock_timestamp()` para el fin de un turno abierto.
create function public.shift_clocked_members(p_org uuid, p_branch uuid, p_shift uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_opened timestamptz;
  v_closed timestamptz;
  v_stale  interval;
  v_uses   boolean;
  v_ids    jsonb;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'shift.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  select s.opened_at, coalesce(s.closed_at, clock_timestamp())
    into v_opened, v_closed
    from public.shifts s
   where s.org_id = p_org and s.branch_id = p_branch and s.id = p_shift;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  v_stale := make_interval(hours => (public._attendance_settings(p_org, p_branch)).stale_open_hours);

  select exists (
    select 1 from public.staff_members p
     where p.org_id = p_org and p.branch_id = p_branch and p.active and p.membership_id is not null
  ) into v_uses;

  with eff as (
    select e.id, e.staff_id, e.kind, e.occurred_at
      from public.time_entries e
     where e.org_id = p_org and e.branch_id = p_branch
       and e.kind <> 'void'
       and not exists (
         select 1 from public.time_entries c
          where c.org_id = e.org_id and c.corrects_entry_id = e.id)
  )
  select coalesce(jsonb_agg(m.id order by m.id), '[]'::jsonb)
    into v_ids
    from public.staff_members p
    join public.memberships m on m.org_id = p.org_id and m.id = p.membership_id and m.active
   where p.org_id = p_org and p.branch_id = p_branch and p.active
     and (
       exists (
         select 1 from eff
          where eff.staff_id = p.id and eff.occurred_at between v_opened and v_closed)
       or (
         select eff.kind = 'in' and eff.occurred_at > v_opened - v_stale
           from eff
          where eff.staff_id = p.id and eff.occurred_at < v_opened
          order by eff.occurred_at desc, eff.id desc
          limit 1
       )
     );

  return jsonb_build_object('uses_clock', v_uses, 'membership_ids', v_ids);
end;
$$;

revoke all on function public.shift_clocked_members(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.shift_clocked_members(uuid, uuid, uuid) to authenticated;
