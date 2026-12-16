-- ════════════════════════════════════════════════════════════════════════
-- El registro gira alrededor de "¿qué sigue?"
--
-- Embudo de cambaceo (los ids no cambian, solo lo que significan):
--   prospeccion  = Por volver      hay que regresar, con fecha
--   presentacion = Cita            con fecha y hora
--   cotizacion   = Por cotizar     la pidió y aún no se le manda
--   negociacion  = Cotizado        ya la tiene; toca darle seguimiento
--   cierre       = Vendido
--   repositorio  = No le interesó
-- ════════════════════════════════════════════════════════════════════════

update public.pipeline_stages p
   set label = n.label, color = n.color, min_visits = n.min, sort_order = n.ord
  from (values
    ('prospeccion',  'Por volver',     '#EF9F27', 1, 0),
    ('presentacion', 'Cita',           '#8F7BEA', 1, 1),
    ('cotizacion',   'Por cotizar',    '#378ADD', 1, 2),
    ('negociacion',  'Cotizado',       '#185FA5', 1, 3),
    ('cierre',       'Vendido',        '#1D9E75', 1, 4),
    ('repositorio',  'No le interesó', '#6B7280', 0, 99)
  ) as n(id, label, color, min, ord)
 where p.id = n.id;

-- ── El próximo paso vive en el prospecto ────────────────────────────────
alter table public.prospects add column if not exists next_action text;
alter table public.prospects add column if not exists next_at     timestamptz;
comment on column public.prospects.next_action is
  'volver | cita | seguimiento. Solo en cita importa la hora de next_at.';

create or replace function public.etapa_de_resultado(p_outcome text)
returns text language sql immutable set search_path = public as $$
  select case p_outcome
    when 'volver'      then 'prospeccion'
    when 'no_estaba'   then 'prospeccion'
    when 'cita'        then 'presentacion'
    when 'cotizacion'  then 'cotizacion'
    when 'venta'       then 'cierre'
    when 'no_interesa' then 'repositorio'
  end
$$;

-- ── Cotizar mueve a Cotizado; vender o aceptar, a Vendido ───────────────
create or replace function public.cotizacion_mueve_embudo()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.prospect_id is null then return new; end if;
  if tg_op = 'INSERT' then
    update public.prospects set value = new.total where id = new.prospect_id and new.total > 0;
    update public.tasks set done_at = now()
     where prospect_id = new.prospect_id and kind = 'quote' and done_at is null;
    if new.status <> 'approved' then
      perform public.avanzar_embudo(new.prospect_id, 'negociacion');
    end if;
  end if;
  if new.status = 'approved' then
    perform public.avanzar_embudo(new.prospect_id, 'cierre');
    update public.prospects set next_action = null, next_at = null where id = new.prospect_id;
    update public.tasks set done_at = now()
     where prospect_id = new.prospect_id and done_at is null;
  end if;
  return new;
end;
$$;

-- ── Registrar una visita, venga de donde venga ──────────────────────────
-- Acepta: stop_id (parada de la ruta), prospect_id (del embudo),
-- business_id (del directorio) o nombre (un local que no está en ningún lado).
-- Repetirla con el mismo visit_id es seguro; con stop_id ya hecho, corrige.
create or replace function public.registrar_visita(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, pg_catalog
set statement_timeout = '60s'
as $$
declare
  b         public.businesses%rowtype;
  pr        public.prospects%rowtype;
  v         public.visits%rowtype;
  v_stop    uuid := nullif(p->>'stop_id', '')::uuid;
  v_route   uuid;
  v_seller  uuid := auth.uid();
  v_biz     uuid := nullif(p->>'business_id', '')::uuid;
  v_out     text := p->>'outcome';
  v_visit   uuid := nullif(p->>'visit_id', '')::uuid;
  v_de_stop uuid;
  v_previa  text;
  v_nuevo   boolean := false;
  v_hoy     date := (now() at time zone 'America/Mexico_City')::date;
  v_fecha   date := nullif(p->>'date', '')::date;
  v_hora    time := coalesce(nullif(p->>'time', '')::time, '10:00');
  v_contact text := nullif(btrim(p->>'contact'), '');
  v_phone   text := nullif(btrim(p->>'phone'), '');
  v_notas   text := nullif(btrim(p->>'notes'), '');
  v_nombre  text := nullif(btrim(p->>'nombre'), '');
  v_dir     text;
begin
  if v_seller is null then
    raise exception 'Hay que iniciar sesión' using errcode = '42501';
  end if;
  if v_out is null or public.etapa_de_resultado(v_out) is null then
    raise exception 'Falta decir qué sigue';
  end if;
  v_visit := coalesce(v_visit, gen_random_uuid());

  -- 1. ¿De qué negocio hablamos?
  if v_stop is not null then
    select rs.route_id, rs.business_id, rs.visit_id, r.seller_id
      into v_route, v_biz, v_de_stop, v_seller
      from public.route_stops rs join public.routes r on r.id = rs.route_id
     where rs.id = v_stop for update of rs;
    if not found then raise exception 'No existe esa parada'; end if;
    if v_seller is distinct from auth.uid() and not public.is_admin() then
      raise exception 'Esa ruta no es tuya' using errcode = '42501';
    end if;
    v_visit := coalesce(v_de_stop, v_visit);
  elsif nullif(p->>'prospect_id', '') is not null then
    select * into pr from public.prospects where id = (p->>'prospect_id')::uuid;
    if not found or (pr.owner_id is distinct from v_seller and not public.is_admin()) then
      raise exception 'Ese prospecto no es tuyo' using errcode = '42501';
    end if;
    v_seller := pr.owner_id;
    v_biz := pr.business_id;
  elsif v_biz is null then
    if v_nombre is null then raise exception 'Falta el nombre del negocio'; end if;
    v_biz := coalesce(nullif(p->>'negocio_id', '')::uuid, gen_random_uuid());
    insert into public.businesses (id, source, name, phone, lat, lng, is_target)
    values (v_biz, 'manual', v_nombre, v_phone, (p->>'lat')::numeric, (p->>'lng')::numeric, true)
    on conflict (id) do nothing;
  end if;

  if v_biz is not null then
    select * into b from public.businesses where id = v_biz;
    if not found then raise exception 'No existe ese negocio'; end if;
    v_dir := nullif(concat_ws(', ', nullif(btrim(concat_ws(' ', b.street, b.ext_num)), ''), b.colony), '');
    -- Si también es una puerta pendiente de su ruta, se palomea sola
    if v_stop is null then
      select rs.id, rs.route_id into v_stop, v_route
        from public.route_stops rs join public.routes r on r.id = rs.route_id
       where rs.business_id = v_biz and rs.status = 'pendiente'
         and r.seller_id = v_seller and r.status in ('pendiente','en_curso')
       order by r.date limit 1;
    end if;
    if pr.id is null then
      select * into pr from public.prospects
       where business_id = v_biz and owner_id = v_seller and archived_at is null
       order by created_at limit 1;
    end if;
  end if;

  -- 2. El prospecto
  if pr.id is null and v_out <> 'no_interesa' then
    insert into public.prospects
      (name, company, phone, contact, address, lat, lng, business_id,
       owner_id, stage_id, stage_entered_at, health, value, notes)
    values
      (b.name, b.name, coalesce(v_phone, b.phone), v_contact, v_dir, b.lat, b.lng, b.id,
       v_seller, 'prospeccion', now(), 'green', 0, v_notas)
    returning * into pr;
    v_nuevo := true;
    insert into public.activities (seller_id, prospect_id, kind) values (v_seller, pr.id, 'new');
  elsif pr.id is not null then
    update public.prospects
       set contact = coalesce(v_contact, contact), phone = coalesce(v_phone, phone)
     where id = pr.id returning * into pr;
  end if;

  -- 3. La visita
  select * into v from public.visits where id = v_visit;
  if found then
    if v.seller_id is distinct from v_seller then
      raise exception 'Esa visita no es tuya' using errcode = '42501';
    end if;
    v_previa := v.outcome;
    update public.visits
       set outcome = v_out, notes = v_notas,
           loss_reason = case when v_out = 'no_interesa' then p->>'loss_reason' end,
           prospect_id = coalesce(pr.id, prospect_id)
     where id = v_visit returning * into v;
    -- Corrección: sin más historia, la etapa se pone tal cual
    if v_previa is distinct from v_out and pr.id is not null and not v_nuevo
       and not exists (select 1 from public.quotes where prospect_id = pr.id)
       and not exists (select 1 from public.visits where prospect_id = pr.id and id <> v_visit) then
      update public.prospects
         set stage_id = public.etapa_de_resultado(v_out), stage_entered_at = now(), updated_at = now()
       where id = pr.id;
    end if;
  else
    insert into public.visits
      (id, prospect_id, business_id, seller_id, kind, lat, lng, accuracy_m,
       photo_path, outcome, loss_reason, notes, created_at)
    values
      (v_visit, pr.id, v_biz, v_seller, 'visit',
       (p->>'lat')::numeric, (p->>'lng')::numeric, (p->>'accuracy_m')::numeric,
       p->>'photo_path', v_out,
       case when v_out = 'no_interesa' then p->>'loss_reason' end, v_notas,
       coalesce((p->>'created_at')::timestamptz, now()))
    returning * into v;
  end if;

  -- 4. Qué sigue. Lo que estaba pendiente de antes queda atendido.
  v_fecha := case
    when v_out in ('volver','no_estaba') then coalesce(v_fecha, v_hoy + 1)
    when v_out = 'cotizacion'            then coalesce(v_fecha, v_hoy + 3)
    when v_out = 'cita'                  then v_fecha
  end;
  if v_out = 'cita' and v_fecha is null then raise exception 'Falta la fecha de la cita'; end if;

  delete from public.tasks         where visit_id = v_visit and done_at is null;
  delete from public.agenda_events where visit_id = v_visit;

  if pr.id is not null then
    update public.tasks set done_at = now()
     where prospect_id = pr.id and done_at is null
       and (kind <> 'quote' or v_out = 'no_interesa');

    update public.prospects
       set next_action = case
             when v_out in ('volver','no_estaba') then 'volver'
             when v_out = 'cita'                  then 'cita'
             when v_out = 'cotizacion'            then 'seguimiento' end,
           next_at = case when v_fecha is not null then
             (v_fecha + case when v_out = 'cita' then v_hora else '12:00'::time end)
               at time zone 'America/Mexico_City' end
     where id = pr.id;
  end if;

  if v_out = 'cita' then
    insert into public.agenda_events
      (date, start_time, end_time, type, name, contact, seller_id, prospect_id,
       stage, address, notes, visit_id)
    values
      (v_fecha, v_hora,
       case when v_hora >= '23:00' then '23:59'::time else v_hora + interval '1 hour' end,
       'visita', pr.name, coalesce(pr.contact, ''), v_seller, pr.id,
       'presentacion', coalesce(pr.address, ''), coalesce(v_notas, ''), v_visit);
  elsif v_out in ('volver','no_estaba') then
    insert into public.tasks (seller_id, created_by, prospect_id, visit_id, kind, title, due_date)
    values (v_seller, v_seller, pr.id, v_visit, 'visit', 'Volver · ' || pr.name, v_fecha);
  elsif v_out = 'cotizacion' then
    insert into public.tasks (seller_id, created_by, prospect_id, visit_id, kind, title, due_date)
    values (v_seller, v_seller, pr.id, v_visit, 'visit', 'Seguimiento de cotización · ' || pr.name, v_fecha);
  end if;

  if v_out in ('cotizacion','venta') and not exists (
      select 1 from public.quotes where prospect_id = pr.id and created_at >= v.created_at) then
    insert into public.tasks (seller_id, created_by, prospect_id, visit_id, kind, title, due_date)
    select v_seller, v_seller, pr.id, v_visit, 'quote',
           case when v_out = 'venta' then 'Anotar lo que se vendió · ' else 'Enviar cotización · ' end || pr.name, v_hoy
     where not exists (select 1 from public.tasks
                        where prospect_id = pr.id and kind = 'quote' and done_at is null);
  end if;

  -- 5. La ruta y el directorio
  if v_stop is not null then
    update public.route_stops
       set status = 'hecha', outcome = v_out, notes = v_notas,
           done_at = coalesce(done_at, v.created_at), visit_id = v_visit
     where id = v_stop;
    update public.routes r
       set updated_at = now(),
           status = case when exists (select 1 from public.route_stops x
                                       where x.route_id = r.id and x.status = 'pendiente')
                         then 'en_curso' else 'terminada' end
     where r.id = v_route and r.status <> 'cancelada';
  end if;
  if v_biz is not null then
    update public.businesses
       set status = 'visitado', last_visit_at = greatest(coalesce(last_visit_at, v.created_at), v.created_at),
           prospect_id = coalesce(pr.id, prospect_id)
     where id = v_biz;
  end if;

  return jsonb_build_object(
    'visit_id', v_visit, 'prospect_id', pr.id, 'business_id', v_biz, 'stop_id', v_stop,
    'photo_path', v.photo_path, 'verification', v.verification, 'distance_m', v.distance_m,
    'stage_id', (select stage_id from public.prospects where id = pr.id));
end;
$$;
revoke all on function public.registrar_visita(jsonb) from public, anon;
grant execute on function public.registrar_visita(jsonb) to authenticated;

-- Teléfonos con la versión anterior, o registros que quedaron en cola
create or replace function public.registrar_parada(p jsonb)
returns jsonb language sql security definer
set search_path = public, pg_catalog as $$
  select public.registrar_visita(p)
$$;
revoke all on function public.registrar_parada(jsonb) from public, anon;
grant execute on function public.registrar_parada(jsonb) to authenticated;

-- ── Check-in rápido: ¿qué negocio tengo enfrente? ───────────────────────
-- Primero lo que el vendedor ya trae entre manos, luego el directorio.
create or replace function public.negocios_cerca(
  p_lat numeric, p_lng numeric, p_texto text default null)
returns table (
  business_id uuid, stop_id uuid, prospect_id uuid, nombre text, calle text, numero text,
  colonia text, giro text, telefono text, lat numeric, lng numeric,
  contacto text, next_action text, next_at timestamptz, distancia integer)
language sql stable security invoker
set search_path = public, pg_catalog
as $$
  with yo as (
    select st_setsrid(st_makepoint(p_lng::float8, p_lat::float8), 4326) as g,
           nullif(btrim(p_texto), '') as q
  ), cerca as (
    select b.*, round(st_distance(b.geom::geography, yo.g::geography))::integer as d
      from public.businesses b, yo
     where b.geom && st_expand(yo.g, case when yo.q is null then 0.0015 else 0.03 end)
       and (b.is_target or yo.q is not null)
       and b.status not in ('descartado','cerrado')
       and (yo.q is null or b.name ilike '%' || yo.q || '%')
     order by b.geom <-> yo.g
     limit 40
  )
  select c.id, s.id, p.id, c.name, c.street, c.ext_num, c.colony, c.activity_class,
         coalesce(p.phone, c.phone), c.lat, c.lng, p.contact, p.next_action, p.next_at, c.d
    from cerca c
    left join lateral (
      select rs.id from public.route_stops rs join public.routes r on r.id = rs.route_id
       where rs.business_id = c.id and rs.status = 'pendiente'
         and r.seller_id = auth.uid() and r.status in ('pendiente','en_curso') limit 1) s on true
    left join lateral (
      select x.id, x.phone, x.contact, x.next_action, x.next_at from public.prospects x
       where x.business_id = c.id and x.owner_id = auth.uid() and x.archived_at is null limit 1) p on true
   order by (s.id is null and p.id is null), c.d
   limit 20
$$;
revoke all on function public.negocios_cerca(numeric, numeric, text) from public, anon;
grant execute on function public.negocios_cerca(numeric, numeric, text) to authenticated;

-- ── Las paradas traen el contacto y lo que sigue ────────────────────────
create or replace view public.v_paradas
with (security_invoker = true) as
select rs.id, rs.route_id, rs.order_index as orden, rs.status, rs.visit_id,
       b.id as business_id, b.name as nombre, b.activity_class as giro,
       coalesce(rs.street, b.street) as calle,
       coalesce(rs.ext_num, b.ext_num) as numero,
       b.colony as colonia, coalesce(p.phone, b.phone) as telefono, b.last_visit_at, b.lat, b.lng,
       rs.outcome, rs.notes as notas, v.photo_path, v.loss_reason, v.prospect_id,
       p.contact as contacto, p.next_action, p.next_at
  from public.route_stops rs
  join public.businesses b on b.id = rs.business_id
  left join public.visits v on v.id = rs.visit_id
  left join public.prospects p on p.id = v.prospect_id;
