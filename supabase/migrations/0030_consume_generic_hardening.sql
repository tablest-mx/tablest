-- Bloque 3B, Tarea 2 (arreglos de la revisión).
--
--   * I1: `consume_pin_authorization` (la genérica de la 0019, solo `service_role`)
--     rechaza ahora cualquier comprobante con motivo, importe o versión. Esos solo se
--     canjean por `_consume_subject_authorization`, que compara todo lo atado; si no,
--     `redeemManagerAuthorization` permitiría saltarse la atadura de la 0024. Rechazar es
--     devolver null (como un comprobante inválido) sin escribir nada: no se gasta.
--   * M1: `_consume_subject_authorization` usa `clock_timestamp()` y no `now()`: `now()`
--     es el inicio de la transacción, y la operación puede esperar el candado de la
--     cuenta antes de canjear; así un comprobante vencido ya no se canjea.
--   * M4: el motivo se normaliza en el servidor con `trim` de JavaScript (todo el
--     espacio en blanco) y la base solo compara con `btrim` (solo espacios). Falla
--     cerrado: un motivo con tabuladores o saltos en los bordes dado directamente a la
--     base no casa con el guardado; nunca casa de más.

create or replace function public.consume_pin_authorization(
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
     -- Los atados a motivo, importe o versión solo los canjea la interna.
     and a.subject_reason is null
     and a.subject_amount_cents is null
     and a.subject_version is null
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

create or replace function public._consume_subject_authorization(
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
     set used_at = clock_timestamp()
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
     and a.expires_at > clock_timestamp()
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
