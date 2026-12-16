-- ════════════════════════════════════════════════════════════════════════
-- Unifica ruta, visita, embudo, agenda y tareas
--
-- Antes, marcar una parada solo le ponía palomita: no guardaba visita, ni
-- foto, ni prospecto, ni cita. Ahora registrar_parada() hace todo junto.
-- ════════════════════════════════════════════════════════════════════════

-- ── 1. Archivo de prospectos anteriores ─────────────────────────────────
-- Los vendedores arrancan de cero; el panel de admin los sigue viendo.
-- Para regresarlos: update prospects set archived_at = null where ...
alter table public.prospects add column if not exists archived_at timestamptz;
comment on column public.prospects.archived_at is
  'Con fecha = oculto en la app de vendedores. El panel de admin lo sigue mostrando.';
create index if not exists prospects_owner_activos_idx
  on public.prospects (owner_id) where archived_at is null;

alter table public.agenda_events
  add column if not exists visit_id uuid references public.visits(id) on delete set null;

-- ── 2. Verificación: la referencia es el negocio del directorio ─────────
create or replace function public.verify_visit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  p_lat numeric;
  p_lng numeric;
  max_distance_m constant numeric := 200;
begin
  new.synced_at  := now();
  new.created_at := least(coalesce(new.created_at, now()), now());
  new.distance_m := null;

  if new.kind <> 'visit' then
    new.verification := null;
    return new;
  end if;

  if new.business_id is not null then
    select lat, lng into p_lat, p_lng from public.businesses where id = new.business_id;
  end if;
  if p_lat is null or p_lng is null then
    select lat, lng into p_lat, p_lng from public.prospects where id = new.prospect_id;
  end if;

  if new.lat is null or new.lng is null then
    new.verification := 'no_gps';
  elsif p_lat is null or p_lng is null then
    update public.prospects set lat = new.lat, lng = new.lng where id = new.prospect_id;
    new.verification := case when new.photo_path is null then 'no_photo' else 'no_reference' end;
  else
    new.distance_m := round((
      6371000 * 2 * asin(sqrt(
        power(sin(radians(new.lat - p_lat) / 2), 2) +
        cos(radians(p_lat)) * cos(radians(new.lat)) *
        power(sin(radians(new.lng - p_lng) / 2), 2)
      ))
    )::numeric, 0);
    new.verification := case
      when new.distance_m > max_distance_m + coalesce(new.accuracy_m, 0) then 'far'
      when new.photo_path is null then 'no_photo'
      else 'verified'
    end;
  end if;

  return new;
end;
$$;

-- ── 3. El embudo avanza solo ────────────────────────────────────────────
create or replace function public.etapa_de_resultado(p_outcome text)
returns text language sql immutable set search_path = public as $$
  select case p_outcome
    when 'volver'      then 'prospeccion'
    when 'cita'        then 'presentacion'
    when 'cotizacion'  then 'cotizacion'
    when 'venta'       then 'cierre'
    when 'no_interesa' then 'repositorio'
  end
$$;

-- Solo avanza, nunca regresa. Un "no le interesa" lo manda al repositorio,
-- salvo que ya sea venta.
create or replace function public.avanzar_embudo(p_prospect uuid, p_etapa text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  orden constant text[] := array['repositorio','prospeccion','presentacion','cotizacion','negociacion','cierre'];
  v_actual text; v_owner uuid;
begin
  if p_prospect is null or p_etapa is null then return; end if;
  select stage_id, owner_id into v_actual, v_owner
    from public.prospects where id = p_prospect for update;
  if not found or v_actual = p_etapa then return; end if;

  if p_etapa = 'repositorio' then
    if v_actual = 'cierre' then return; end if;
  elsif coalesce(array_position(orden, v_actual), 0) >= array_position(orden, p_etapa) then
    return;
  end if;

  update public.prospects
     set stage_id = p_etapa, stage_entered_at = now(), updated_at = now()
   where id = p_prospect;
  insert into public.activities (seller_id, prospect_id, kind, details)
  values (v_owner, p_prospect, 'stage', jsonb_build_object('from', v_actual, 'to', p_etapa));
end;
$$;
revoke all on function public.avanzar_embudo(uuid, text) from public, anon, authenticated;

create or replace function public.visita_mueve_embudo()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  perform public.avanzar_embudo(new.prospect_id, public.etapa_de_resultado(new.outcome));
  return new;
end;
$$;
drop trigger if exists visits_mueve_embudo on public.visits;
create trigger visits_mueve_embudo
  after insert or update of outcome on public.visits
  for each row execute function public.visita_mueve_embudo();

create or replace function public.cotizacion_mueve_embudo()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.prospect_id is null then return new; end if;
  if tg_op = 'INSERT' then
    perform public.avanzar_embudo(new.prospect_id, 'cotizacion');
    update public.prospects set value = new.total where id = new.prospect_id and new.total > 0;
    update public.tasks set done_at = now()
     where prospect_id = new.prospect_id and kind = 'quote' and done_at is null;
  end if;
  if new.status = 'approved' then
    perform public.avanzar_embudo(new.prospect_id, 'cierre');
  end if;
  return new;
end;
$$;
drop trigger if exists quotes_mueve_embudo on public.quotes;
create trigger quotes_mueve_embudo
  after insert or update of status on public.quotes
  for each row execute function public.cotizacion_mueve_embudo();

-- ── 4. Registrar la parada: todo en una sola operación ──────────────────
-- Reintentar con el mismo visit_id es seguro (cola sin conexión), y volver
-- a llamarla sobre una parada ya hecha la corrige en lugar de duplicarla.
create or replace function public.registrar_parada(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, pg_catalog
set statement_timeout = '60s'
as $$
declare
  s         record;
  b         record;
  v         public.visits%rowtype;
  v_out     text := p->>'outcome';
  v_visit   uuid;
  v_previa  text;
  v_prosp   uuid;
  v_nuevo   boolean := false;
  v_fecha   date := nullif(p->>'date', '')::date;
  v_hora    time := coalesce(nullif(p->>'time', '')::time, '10:00');
  v_contact text := nullif(btrim(p->>'contact'), '');
  v_phone   text := nullif(btrim(p->>'phone'), '');
  v_notas   text := nullif(btrim(p->>'notes'), '');
  v_hoy     date := (now() at time zone 'America/Mexico_City')::date;
  v_dir     text;
begin
  if v_out is null or v_out not in
     ('no_estaba','no_interesa','volver','cita','cotizacion','venta') then
    raise exception 'Falta el resultado de la visita';
  end if;
  if v_out in ('cita','volver') and v_fecha is null then
    raise exception 'Falta la fecha';
  end if;

  select rs.id, rs.route_id, rs.business_id, rs.visit_id, r.seller_id
    into s
    from public.route_stops rs join public.routes r on r.id = rs.route_id
   where rs.id = (p->>'stop_id')::uuid
     for update of rs;
  if not found then raise exception 'No existe esa parada'; end if;
  if auth.uid() is null or (s.seller_id is distinct from auth.uid() and not public.is_admin()) then
    raise exception 'Esa ruta no es tuya' using errcode = '42501';
  end if;

  select * into b from public.businesses where id = s.business_id;
  v_dir := nullif(concat_ws(', ', nullif(btrim(concat_ws(' ', b.street, b.ext_num)), ''), b.colony), '');

  -- Prospecto de este vendedor para este negocio
  select id into v_prosp from public.prospects
   where business_id = b.id and owner_id = s.seller_id and archived_at is null
   order by created_at limit 1;

  if v_prosp is null and v_out in ('volver','cita','cotizacion','venta') then
    insert into public.prospects
      (name, company, phone, contact, address, lat, lng, business_id,
       owner_id, stage_id, stage_entered_at, health, value, notes)
    values
      (b.name, b.name, coalesce(v_phone, b.phone), v_contact, v_dir, b.lat, b.lng, b.id,
       s.seller_id, 'prospeccion', now(), 'green', 0, v_notas)
    returning id into v_prosp;
    v_nuevo := true;
    insert into public.activities (seller_id, prospect_id, kind) values (s.seller_id, v_prosp, 'new');
  elsif v_prosp is not null and (v_contact is not null or v_phone is not null) then
    update public.prospects
       set contact = coalesce(v_contact, contact), phone = coalesce(v_phone, phone)
     where id = v_prosp;
  end if;

  -- La visita: nueva, o corrección de la que ya tenía la parada
  v_visit := coalesce(s.visit_id, (p->>'visit_id')::uuid, gen_random_uuid());
  select * into v from public.visits where id = v_visit;
  if found then
    if v.seller_id is distinct from s.seller_id or v.business_id is distinct from b.id then
      raise exception 'Esa visita no corresponde a esta parada';
    end if;
    v_previa := v.outcome;
    update public.visits
       set outcome = v_out, notes = v_notas,
           loss_reason = case when v_out = 'no_interesa' then p->>'loss_reason' end,
           prospect_id = coalesce(v_prosp, prospect_id)
     where id = v_visit returning * into v;

    -- Corrección de un toque mal dado: si el prospecto no tiene más
    -- historia que esta visita, la etapa se pone tal cual.
    if v_previa is distinct from v_out and v_prosp is not null and not v_nuevo
       and not exists (select 1 from public.quotes where prospect_id = v_prosp)
       and not exists (select 1 from public.visits where prospect_id = v_prosp and id <> v_visit) then
      update public.prospects
         set stage_id = coalesce(public.etapa_de_resultado(v_out), 'repositorio'),
             stage_entered_at = now(), updated_at = now()
       where id = v_prosp;
    end if;
  else
    insert into public.visits
      (id, prospect_id, business_id, seller_id, kind, lat, lng, accuracy_m,
       photo_path, outcome, loss_reason, notes, created_at)
    values
      (v_visit, v_prosp, b.id, s.seller_id, 'visit',
       (p->>'lat')::numeric, (p->>'lng')::numeric, (p->>'accuracy_m')::numeric,
       p->>'photo_path', v_out,
       case when v_out = 'no_interesa' then p->>'loss_reason' end, v_notas,
       coalesce((p->>'created_at')::timestamptz, now()))
    returning * into v;
  end if;

  -- El seguimiento se rehace completo, por si es reintento o corrección
  delete from public.tasks         where visit_id = v_visit and done_at is null;
  delete from public.agenda_events where visit_id = v_visit;

  if v_out = 'cita' then
    insert into public.agenda_events
      (date, start_time, end_time, type, name, contact, seller_id, prospect_id,
       stage, address, notes, visit_id)
    values
      (v_fecha, v_hora,
       case when v_hora >= '23:00' then '23:59'::time else v_hora + interval '1 hour' end,
       'visita', b.name, coalesce(v_contact, ''), s.seller_id, v_prosp,
       'presentacion', coalesce(v_dir, ''), coalesce(v_notas, ''), v_visit);
  elsif v_out in ('volver','no_estaba') and v_fecha is not null then
    insert into public.tasks (seller_id, created_by, prospect_id, visit_id, kind, title, due_date)
    values (s.seller_id, s.seller_id, v_prosp, v_visit, 'visit', 'Volver a visitar · ' || b.name, v_fecha);
  elsif v_out = 'cotizacion' and not exists (
      select 1 from public.quotes where prospect_id = v_prosp and created_at >= v.created_at) then
    insert into public.tasks (seller_id, created_by, prospect_id, visit_id, kind, title, due_date)
    values (s.seller_id, s.seller_id, v_prosp, v_visit, 'quote', 'Enviar cotización · ' || b.name, v_hoy);
  end if;

  update public.route_stops
     set status = 'hecha', outcome = v_out, notes = v_notas,
         done_at = coalesce(done_at, v.created_at), visit_id = v_visit
   where id = s.id;
  update public.businesses
     set status = 'visitado', last_visit_at = v.created_at,
         prospect_id = coalesce(v_prosp, prospect_id)
   where id = b.id;

  -- Con avance deja de ser 'pendiente': así regenerar rutas del sector ya
  -- no borra el trabajo hecho.
  update public.routes r
     set updated_at = now(),
         status = case when exists (select 1 from public.route_stops x
                                     where x.route_id = r.id and x.status = 'pendiente')
                       then 'en_curso' else 'terminada' end
   where r.id = s.route_id and r.status <> 'cancelada';

  return jsonb_build_object(
    'visit_id', v_visit, 'prospect_id', v_prosp, 'photo_path', v.photo_path,
    'verification', v.verification, 'distance_m', v.distance_m,
    'stage_id', (select stage_id from public.prospects where id = v_prosp));
end;
$$;
revoke all on function public.registrar_parada(jsonb) from public, anon;
grant execute on function public.registrar_parada(jsonb) to authenticated;

-- Las rutas ya empezadas también cuentan como repartidas
do $do$
declare def text;
begin
  def := pg_get_functiondef('public.generar_rutas_de_sector(text,integer,date,text)'::regprocedure);
  if def like '%r.status = ''pendiente'');%' then
    execute replace(def, 'r.status = ''pendiente'');', 'r.status in (''pendiente'',''en_curso''));');
  end if;
end $do$;

-- ── 5. La vista de paradas ahora sí trae el resultado ───────────────────
create or replace view public.v_paradas
with (security_invoker = true) as
select rs.id, rs.route_id, rs.order_index as orden, rs.status, rs.visit_id,
       b.id as business_id, b.name as nombre, b.activity_class as giro,
       coalesce(rs.street, b.street) as calle,
       coalesce(rs.ext_num, b.ext_num) as numero,
       b.colony as colonia, b.phone as telefono, b.last_visit_at, b.lat, b.lng,
       rs.outcome, rs.notes as notas, v.photo_path, v.loss_reason, v.prospect_id
  from public.route_stops rs
  join public.businesses b on b.id = rs.business_id
  left join public.visits v on v.id = rs.visit_id;

-- ── 6. Sin avisos de prospectos archivados ──────────────────────────────
create or replace function public.notify_inactive_prospects()
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  inactive_days constant int := 7;
begin
  insert into public.notifications (user_id, kind, title, body, prospect_id, reference_id)
  select p.owner_id, 'inactivity', 'Prospecto sin actividad',
         p.name || ' lleva más de ' || inactive_days || ' días sin contacto.', p.id, p.id
  from public.prospects p
  where p.owner_id is not null
    and p.archived_at is null
    and p.stage_id not in ('cierre', 'repositorio')
    and coalesce(p.last_contact_at, p.created_at) < now() - make_interval(days => inactive_days)
    and not exists (
      select 1 from public.notifications n
      where n.user_id = p.owner_id and n.kind = 'inactivity'
        and n.reference_id = p.id and n.created_at > now() - interval '7 days'
    );
end;
$$;

-- ── 7. Arranque de cero ─────────────────────────────────────────────────
-- Fecha fija: si esta migración se vuelve a correr no archiva lo nuevo.
update public.prospects set archived_at = now()
 where archived_at is null and created_at < '2026-12-16 16:50:00+00';
