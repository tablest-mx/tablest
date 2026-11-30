-- Impresión por estaciones, Etapa 1: estaciones (`print_stations`), cola de impresión
-- (`print_jobs`), fallas del disparador (`print_failures`), el gancho al enviar y las funciones
-- de la estación (latido, reclamo atómico, listo/falló, reintento), la reimpresión manual, el
-- estado por ronda que ve la cuenta y la administración de estaciones.
--
-- Reglas (spec 2026-11-30-impresion-por-estaciones-design.md y plan de la Etapa 1):
--   * Una estación es de un negocio y una sucursal; `kind` printer|screen (Etapa 1 solo usa
--     printer). Cada sucursal tiene EXACTAMENTE una estación por omisión, "Cocina": relleno de
--     las sucursales que ya existen y disparador al crear una sucursal. Una estación por omisión
--     inactiva no recibe trabajos automáticos ni reimpresiones y no reclama (latido sí).
--   * La cola guarda el IDENTIFICADOR de lo que se imprime (cuenta, ronda, estación), no el
--     texto: la estación abre `/imprimir/comanda/...` como hoy.
--   * Gancho: disparador AFTER UPDATE OF sent_at de `order_items` (mismo patrón que 0043 y
--     0054; cubre `send_to_kitchen` y el envío implícito de `pay_order` SIN reescribirlas).
--     Un trabajo por (cuenta, ronda, estación) salvo reimpresiones (índice único parcial y
--     `on conflict do nothing`: todas las líneas de un envío comparten cuenta y ronda).
--     Si la ronda va a la pantalla de cocina (modalidad `screen` del negocio o fila en
--     `kitchen_rounds`, lo mismo que decide `shouldPrintSentRound`) no se crea trabajo.
--     NUNCA lanza hacia el envío ni el cobro: todo va en un sub-bloque (savepoint) que captura
--     `others` y deja la falla en `print_failures` (en su propio sub-bloque, con `raise
--     warning` si también falla). Sucursal sin estación por omisión = falla registrada.
--   * Reclamo (`print_claim`): `for update skip locked`; dos estaciones o pestañas nunca se
--     llevan el mismo trabajo y un trabajo bloqueado por otro reclamo en curso se salta sin
--     esperar. Toma `pending` y `printing` con plazo vencido; cada reclamo suma `attempts`.
--     Un `printing` vencido con 3 intentos pasa a `failed` (error `timeout`): 1 intento más 2
--     reintentos automáticos; después, `print_retry` a mano. El reclamo NO toca la fila de la
--     estación (el latido es aparte): dos reclamos simultáneos no se esperan entre sí.
--   * En línea = `last_seen_at` en los últimos 45 s.
--   * La impresión nunca cambia ventas, cuentas ni cobros.
--
-- Aislamiento: `org_id` con FK a `orgs`; FK compuestas a branches, orders, memberships y
-- (org_id, branch_id, station_id) → print_stations: un trabajo siempre es de una estación de
-- SU sucursal. La guardia exige que la sucursal del trabajo sea la de la cuenta y que la
-- identidad del trabajo no cambie (vale también para el servidor). Las membresías no son por
-- sucursal: las funciones exigen que la sucursal sea del negocio; que el equipo esté vinculado
-- a la sucursal lo comprueba la aplicación (cookie del equipo, `device_exists`).
--
-- Lectura (RLS): trabajos y estaciones con `order.manage`, `payment.take` o `settings.manage`;
-- fallas solo con `settings.manage` (diagnóstico). Los clientes no escriben: solo funciones.
--
-- Funciones (security definer, search_path vacío; devuelven jsonb; errores con mensaje exacto):
--   forbidden (42501): sin membresía activa, sin el permiso o sucursal ajena.
--   invalid (P0001): entrada fuera de forma o de rango.
--   not_found (P0001): estación, trabajo, cuenta o ronda que no es del negocio/sucursal.
--   conflict (P0001): transición no permitida, nombre repetido o request_id ya usado con otros datos.
--
-- print_station_heartbeat(p_org, p_branch, p_station)  order.manage o payment.take.
--   → {station_id, name, kind, active, is_default, last_seen_at}
-- print_claim(p_org, p_branch, p_station, p_limit 1..20 = 5, p_lease_seconds 5..300 = 30)
--   order.manage o payment.take. → [{job_id, kind, order_id, round, reprint}] por antigüedad
--   ([] si la estación está inactiva).
-- print_done(p_org, p_job)  order.manage o payment.take. printing → printed (printed: igual).
--   → {job_id, status}
-- print_failed(p_org, p_job, p_error)  order.manage o payment.take. printing → failed (failed:
--   igual, actualiza el error). Error sin caracteres de control, recortado y ≤ 200 ('error' si
--   queda vacío). → {job_id, status}
-- print_retry(p_org, p_job)  order.manage o payment.take. failed|pending → pending, intentos 0.
--   → {job_id, status}
-- print_reprint_round(p_org, p_order, p_round, p_request_id)  order.manage. Ronda con líneas
--   enviadas; estación por omisión ACTIVA de la sucursal de la cuenta (conflict si inactiva,
--   not_found si no hay). Idempotente por (negocio, request_id).
--   → {job_id, order_id, round, reprint, status}
-- print_order_status(p_org, p_order)  order.manage o payment.take. Por ronda, el trabajo más
--   reciente: [{round, job_id, status, reprint, station_name, online}] por ronda.
-- print_station_save(p_org, p_branch, p_station, p_name, p_active)  settings.manage. Con
--   p_station nulo crea una estación de impresora (no por omisión). Nombre 1..40 sin control,
--   único por sucursal sin importar mayúsculas.
--   → {station_id, name, kind, active, is_default}

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.print_stations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  branch_id    uuid not null,
  name         text not null
    check (name = btrim(name) and length(name) between 1 and 40 and name !~ '[[:cntrl:]]'),
  kind         text not null default 'printer' check (kind in ('printer', 'screen')),
  is_default   boolean not null default false,
  active       boolean not null default true,
  last_seen_at timestamptz,
  created_at   timestamptz not null default clock_timestamp(),
  unique (org_id, id),
  unique (org_id, branch_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id) on delete cascade
);
create unique index print_stations_default_uq on public.print_stations (branch_id) where is_default;
create unique index print_stations_name_uq on public.print_stations (branch_id, lower(name));
create index print_stations_org_idx on public.print_stations (org_id, branch_id);

create table public.print_jobs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  branch_id     uuid not null,
  station_id    uuid not null,
  kind          text not null default 'comanda' check (kind = 'comanda'),
  order_id      uuid not null,
  round         integer not null check (round >= 1),
  reprint       boolean not null default false,
  request_id    uuid,
  status        text not null default 'pending'
    check (status in ('pending', 'printing', 'printed', 'failed', 'cancelled')),
  attempts      integer not null default 0 check (attempts >= 0),
  claimed_by    uuid,
  claimed_until timestamptz,
  last_error    text check (last_error is null or (length(last_error) between 1 and 200 and last_error !~ '[[:cntrl:]]')),
  created_by    uuid,
  created_at    timestamptz not null default clock_timestamp(),
  printed_at    timestamptz,
  unique (org_id, id),
  foreign key (org_id, branch_id) references public.branches (org_id, id) on delete cascade,
  foreign key (org_id, branch_id, station_id)
    references public.print_stations (org_id, branch_id, id) on delete cascade,
  foreign key (org_id, order_id) references public.orders (org_id, id) on delete cascade,
  foreign key (org_id, claimed_by) references public.memberships (org_id, id) on delete set null (claimed_by),
  foreign key (org_id, created_by) references public.memberships (org_id, id) on delete set null (created_by),
  -- Una reimpresión siempre lleva su request_id (idempotencia); el disparador no lo usa.
  constraint print_jobs_reprint_ck check (not reprint or request_id is not null),
  constraint print_jobs_status_ck check (
    (status <> 'printing' or claimed_until is not null)
    and (status <> 'printed' or printed_at is not null)
  )
);
-- Un trabajo por (cuenta, ronda, estación), salvo reimpresiones.
create unique index print_jobs_round_uq on public.print_jobs (order_id, round, station_id) where not reprint;
create unique index print_jobs_request_uq on public.print_jobs (org_id, request_id) where request_id is not null;
create index print_jobs_claim_idx on public.print_jobs (station_id, status, created_at);
create index print_jobs_order_idx on public.print_jobs (org_id, order_id);

-- Fallas del disparador (el envío o el cobro siguió; esa ronda quedó sin trabajo).
create table public.print_failures (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  order_id   uuid not null,
  round      integer not null check (round >= 1),
  message    text not null check (length(message) between 1 and 500),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (org_id, order_id) references public.orders (org_id, id) on delete cascade
);
create index print_failures_org_idx on public.print_failures (org_id, created_at desc);
create index print_failures_order_idx on public.print_failures (org_id, order_id);

-- ---------------------------------------------------------------------------
-- Guardias (valen para service_role)
-- ---------------------------------------------------------------------------

create function public.print_stations_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.id <> old.id or new.org_id <> old.org_id or new.branch_id <> old.branch_id
     or new.created_at <> old.created_at then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger print_stations_guard
  before update on public.print_stations
  for each row execute function public.print_stations_guard();

-- Al insertar: la sucursal es la de la cuenta (`invalid` si no). Al cambiar: la identidad del
-- trabajo no cambia (`conflict`); `created_by` solo puede quedar en nulo (borrado de membresía).
create function public.print_jobs_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch uuid;
begin
  if tg_op = 'INSERT' then
    select o.branch_id into v_branch
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id;
    if found and v_branch <> new.branch_id then
      raise exception 'invalid' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if new.id <> old.id
     or new.org_id <> old.org_id
     or new.branch_id <> old.branch_id
     or new.station_id <> old.station_id
     or new.kind <> old.kind
     or new.order_id <> old.order_id
     or new.round <> old.round
     or new.reprint <> old.reprint
     or new.request_id is distinct from old.request_id
     or new.created_at <> old.created_at
     or (new.created_by is not null and new.created_by is distinct from old.created_by) then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger print_jobs_guard
  before insert or update on public.print_jobs
  for each row execute function public.print_jobs_guard();

revoke all on function public.print_stations_guard() from public, anon, authenticated;
revoke all on function public.print_jobs_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilegios y RLS: los clientes solo leen
-- ---------------------------------------------------------------------------

revoke all on table public.print_stations, public.print_jobs, public.print_failures
  from public, anon, authenticated;
grant all on table public.print_stations, public.print_jobs, public.print_failures to service_role;
grant select on public.print_stations, public.print_jobs, public.print_failures to authenticated;

alter table public.print_stations enable row level security;
alter table public.print_jobs     enable row level security;
alter table public.print_failures enable row level security;

create policy print_stations_select on public.print_stations
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'settings.manage'))
  );

create policy print_jobs_select on public.print_jobs
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'settings.manage'))
  );

create policy print_failures_select on public.print_failures
  for select to authenticated
  using ((select public.has_permission(org_id, 'settings.manage')));

-- ---------------------------------------------------------------------------
-- Estación por omisión "Cocina": relleno y disparador al crear sucursales
-- ---------------------------------------------------------------------------

insert into public.print_stations (org_id, branch_id, name, is_default)
select b.org_id, b.id, 'Cocina', true
  from public.branches b
 where not exists (select 1 from public.print_stations s where s.branch_id = b.id and s.is_default)
on conflict do nothing;

create function public.print_default_station_on_branch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.print_stations (org_id, branch_id, name, is_default)
  values (new.org_id, new.id, 'Cocina', true)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.print_default_station_on_branch() from public, anon, authenticated;

create trigger branches_print_default_station
  after insert on public.branches
  for each row execute function public.print_default_station_on_branch();

-- ---------------------------------------------------------------------------
-- Gancho: el trabajo nace cuando una línea se envía (send_to_kitchen o pay_order). Nunca lanza.
-- ---------------------------------------------------------------------------

create function public.print_enqueue_on_send()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch  uuid;
  v_station uuid;
  v_active  boolean;
begin
  begin
    -- Ronda de la pantalla de cocina: no se imprime (lo mismo que `shouldPrintSentRound`).
    if exists (select 1 from public.kitchen_settings k where k.org_id = new.org_id and k.mode = 'screen')
       or exists (select 1 from public.kitchen_rounds kr where kr.order_id = new.order_id and kr.round = new.round) then
      return null;
    end if;
    -- Las demás líneas del mismo envío: el trabajo ya existe.
    if exists (
      select 1 from public.print_jobs j
       where j.order_id = new.order_id and j.round = new.round and not j.reprint
    ) then
      return null;
    end if;

    select o.branch_id into v_branch
      from public.orders o
     where o.org_id = new.org_id and o.id = new.order_id;
    select s.id, s.active into v_station, v_active
      from public.print_stations s
     where s.org_id = new.org_id and s.branch_id = v_branch and s.is_default;
    if v_station is null then
      raise exception 'print: la sucursal % no tiene estación por omisión', v_branch;
    end if;
    if not v_active then
      return null;
    end if;

    insert into public.print_jobs (org_id, branch_id, station_id, order_id, round)
    values (new.org_id, v_branch, v_station, new.order_id, new.round)
    on conflict (order_id, round, station_id) where not reprint do nothing;
  exception when others then
    begin
      insert into public.print_failures (org_id, order_id, round, message)
      values (new.org_id, new.order_id, new.round, left(coalesce(nullif(sqlerrm, ''), 'error'), 500));
    exception when others then
      raise warning 'print_enqueue_on_send: cuenta % ronda %: %', new.order_id, new.round, sqlerrm;
    end;
  end;
  return null;
end;
$$;

revoke all on function public.print_enqueue_on_send() from public, anon, authenticated;

-- El nombre ordena el disparador DESPUÉS de `order_items_kitchen_round` (0043): la fila de
-- `kitchen_rounds` ya existe cuando este corre.
create trigger order_items_print_enqueue
  after update of sent_at on public.order_items
  for each row
  when (old.sent_at is null and new.sent_at is not null)
  execute function public.print_enqueue_on_send();

-- ---------------------------------------------------------------------------
-- Funciones internas
-- ---------------------------------------------------------------------------

-- Membresía de quien llama si tiene `order.manage` o `payment.take`; forbidden si no.
create function public._print_member(p_org uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member uuid;
begin
  v_member := public._caller_membership(p_org);
  if not (public.has_permission(p_org, 'order.manage') or public.has_permission(p_org, 'payment.take')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return v_member;
end;
$$;

-- Estación de esa sucursal del negocio; not_found si no.
create function public._print_station(p_org uuid, p_branch uuid, p_station uuid)
returns public.print_stations
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_s public.print_stations%rowtype;
begin
  select * into v_s
    from public.print_stations s
   where s.org_id = p_org and s.branch_id = p_branch and s.id = p_station;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_s;
end;
$$;

revoke all on function public._print_member(uuid) from public, anon, authenticated;
revoke all on function public._print_station(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Funciones públicas
-- ---------------------------------------------------------------------------

create function public.print_station_heartbeat(p_org uuid, p_branch uuid, p_station uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.print_stations%rowtype;
begin
  perform public._print_member(p_org);
  perform public._assert_branch_in_org(p_org, p_branch);
  perform public._print_station(p_org, p_branch, p_station);
  update public.print_stations s
     set last_seen_at = clock_timestamp()
   where s.id = p_station
  returning * into v_s;
  return jsonb_build_object('station_id', v_s.id, 'name', v_s.name, 'kind', v_s.kind, 'active', v_s.active,
                            'is_default', v_s.is_default, 'last_seen_at', v_s.last_seen_at);
end;
$$;

create function public.print_claim(
  p_org           uuid,
  p_branch        uuid,
  p_station       uuid,
  p_limit         integer default 5,
  p_lease_seconds integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_s      public.print_stations%rowtype;
  v_now    timestamptz := clock_timestamp();
  v_out    jsonb;
begin
  v_member := public._print_member(p_org);
  perform public._assert_branch_in_org(p_org, p_branch);
  if p_limit is null or p_limit not between 1 and 20
     or p_lease_seconds is null or p_lease_seconds not between 5 and 300 then
    raise exception 'invalid' using errcode = 'P0001';
  end if;
  v_s := public._print_station(p_org, p_branch, p_station);
  if not v_s.active then
    return '[]'::jsonb;
  end if;

  -- Vencidos sin intentos restantes: failed (los bloqueados por otro reclamo se saltan).
  update public.print_jobs j
     set status = 'failed', last_error = 'timeout', claimed_until = null
   where j.id in (
     select x.id from public.print_jobs x
      where x.org_id = p_org and x.station_id = p_station
        and x.status = 'printing' and x.claimed_until < v_now and x.attempts >= 3
        for update skip locked
   );

  with c as (
    select x.id
      from public.print_jobs x
     where x.org_id = p_org and x.station_id = p_station
       and (x.status = 'pending'
            or (x.status = 'printing' and x.claimed_until < v_now and x.attempts < 3))
     order by x.created_at, x.id
     limit p_limit
       for update skip locked
  ),
  u as (
    update public.print_jobs j
       set status = 'printing',
           attempts = j.attempts + 1,
           claimed_by = v_member,
           claimed_until = v_now + make_interval(secs => p_lease_seconds)
      from c
     where j.id = c.id
    returning j.id, j.kind, j.order_id, j.round, j.reprint, j.created_at
  )
  select coalesce(jsonb_agg(jsonb_build_object('job_id', u.id, 'kind', u.kind, 'order_id', u.order_id,
                                               'round', u.round, 'reprint', u.reprint)
                            order by u.created_at, u.id), '[]'::jsonb)
    into v_out
    from u;
  return v_out;
end;
$$;

create function public.print_done(p_org uuid, p_job uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform public._print_member(p_org);
  select j.status into v_status
    from public.print_jobs j
   where j.org_id = p_org and j.id = p_job
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status = 'printing' then
    update public.print_jobs j
       set status = 'printed', printed_at = clock_timestamp(), claimed_until = null, last_error = null
     where j.id = p_job;
  elsif v_status <> 'printed' then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  return jsonb_build_object('job_id', p_job, 'status', 'printed');
end;
$$;

create function public.print_failed(p_org uuid, p_job uuid, p_error text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_error  text;
begin
  perform public._print_member(p_org);
  v_error := left(btrim(regexp_replace(coalesce(p_error, ''), '[[:cntrl:]]+', ' ', 'g')), 200);
  v_error := coalesce(nullif(btrim(v_error), ''), 'error');
  select j.status into v_status
    from public.print_jobs j
   where j.org_id = p_org and j.id = p_job
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status not in ('printing', 'failed') then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  update public.print_jobs j
     set status = 'failed', last_error = v_error, claimed_until = null
   where j.id = p_job;
  return jsonb_build_object('job_id', p_job, 'status', 'failed');
end;
$$;

create function public.print_retry(p_org uuid, p_job uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform public._print_member(p_org);
  select j.status into v_status
    from public.print_jobs j
   where j.org_id = p_org and j.id = p_job
     for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_status not in ('failed', 'pending') then
    raise exception 'conflict' using errcode = 'P0001';
  end if;
  update public.print_jobs j
     set status = 'pending', attempts = 0, claimed_by = null, claimed_until = null, last_error = null
   where j.id = p_job;
  return jsonb_build_object('job_id', p_job, 'status', 'pending');
end;
$$;

create function public.print_reprint_round(p_org uuid, p_order uuid, p_round integer, p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member  uuid;
  v_branch  uuid;
  v_station uuid;
  v_active  boolean;
  v_job     public.print_jobs%rowtype;
begin
  v_member := public._caller_membership(p_org);
  if not public.has_permission(p_org, 'order.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_order is null or p_round is null or p_round < 1 or p_request_id is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  -- Repetición del mismo request_id: el mismo trabajo, sin escribir.
  select * into v_job from public.print_jobs j where j.org_id = p_org and j.request_id = p_request_id;
  if found then
    if v_job.order_id = p_order and v_job.round = p_round then
      return jsonb_build_object('job_id', v_job.id, 'order_id', v_job.order_id, 'round', v_job.round,
                                'reprint', v_job.reprint, 'status', v_job.status);
    end if;
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  select o.branch_id into v_branch from public.orders o where o.org_id = p_org and o.id = p_order;
  if not found or not exists (
    select 1 from public.order_items i
     where i.org_id = p_org and i.order_id = p_order and i.round = p_round and i.sent_at is not null
  ) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select s.id, s.active into v_station, v_active
    from public.print_stations s
   where s.org_id = p_org and s.branch_id = v_branch and s.is_default;
  if v_station is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not v_active then
    raise exception 'conflict' using errcode = 'P0001';
  end if;

  begin
    insert into public.print_jobs (org_id, branch_id, station_id, order_id, round, reprint, request_id, created_by)
    values (p_org, v_branch, v_station, p_order, p_round, true, p_request_id, v_member)
    returning * into v_job;
  exception when unique_violation then
    -- Otra llamada concurrente con el mismo request_id ganó: su resultado, si es lo mismo.
    select * into v_job from public.print_jobs j where j.org_id = p_org and j.request_id = p_request_id;
    if not found or v_job.order_id <> p_order or v_job.round <> p_round then
      raise exception 'conflict' using errcode = 'P0001';
    end if;
  end;
  return jsonb_build_object('job_id', v_job.id, 'order_id', v_job.order_id, 'round', v_job.round,
                            'reprint', v_job.reprint, 'status', v_job.status);
end;
$$;

create function public.print_order_status(p_org uuid, p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public._print_member(p_org);
  if p_order is null or not exists (select 1 from public.orders o where o.org_id = p_org and o.id = p_order) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'round', x.round,
             'job_id', x.id,
             'status', x.status,
             'reprint', x.reprint,
             'station_name', x.name,
             'online', coalesce(x.last_seen_at > clock_timestamp() - interval '45 seconds', false)
           ) order by x.round)
      from (
        select distinct on (j.round) j.round, j.id, j.status, j.reprint, s.name, s.last_seen_at
          from public.print_jobs j
          join public.print_stations s on s.id = j.station_id
         where j.org_id = p_org and j.order_id = p_order
         order by j.round, j.created_at desc, j.id desc
      ) x
  ), '[]'::jsonb);
end;
$$;

create function public.print_station_save(
  p_org     uuid,
  p_branch  uuid,
  p_station uuid,
  p_name    text,
  p_active  boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_s    public.print_stations%rowtype;
begin
  perform public._caller_membership(p_org);
  if not public.has_permission(p_org, 'settings.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public._assert_branch_in_org(p_org, p_branch);
  v_name := btrim(p_name);
  if v_name is null or length(v_name) not between 1 and 40 or v_name ~ '[[:cntrl:]]' or p_active is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  if p_station is null then
    insert into public.print_stations (org_id, branch_id, name, active)
    values (p_org, p_branch, v_name, p_active)
    returning * into v_s;
  else
    perform public._print_station(p_org, p_branch, p_station);
    update public.print_stations s
       set name = v_name, active = p_active
     where s.id = p_station
    returning * into v_s;
  end if;
  return jsonb_build_object('station_id', v_s.id, 'name', v_s.name, 'kind', v_s.kind,
                            'active', v_s.active, 'is_default', v_s.is_default);
exception when unique_violation then
  raise exception 'conflict' using errcode = 'P0001';
end;
$$;

revoke all on function public.print_station_heartbeat(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.print_claim(uuid, uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.print_done(uuid, uuid) from public, anon, authenticated;
revoke all on function public.print_failed(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.print_retry(uuid, uuid) from public, anon, authenticated;
revoke all on function public.print_reprint_round(uuid, uuid, integer, uuid) from public, anon, authenticated;
revoke all on function public.print_order_status(uuid, uuid) from public, anon, authenticated;
revoke all on function public.print_station_save(uuid, uuid, uuid, text, boolean) from public, anon, authenticated;

grant execute on function public.print_station_heartbeat(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.print_claim(uuid, uuid, uuid, integer, integer) to authenticated, service_role;
grant execute on function public.print_done(uuid, uuid) to authenticated, service_role;
grant execute on function public.print_failed(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.print_retry(uuid, uuid) to authenticated, service_role;
grant execute on function public.print_reprint_round(uuid, uuid, integer, uuid) to authenticated, service_role;
grant execute on function public.print_order_status(uuid, uuid) to authenticated, service_role;
grant execute on function public.print_station_save(uuid, uuid, uuid, text, boolean) to authenticated, service_role;
