-- ════════════════════════════════════════════════════════════════════════
-- 1. Empresas grandes y fábricas también son objetivo
-- 2. Nadie elige horarios: lo que está cerrado se reserva solo
--
-- Los turnos deducidos del giro fallaban mucho. Ahora la ruta lleva todo en
-- orden de caminata; si un negocio está cerrado, el vendedor dice cuándo abre
-- y la ruta de la tarde o la noche se va armando sola, por descarte.
-- ════════════════════════════════════════════════════════════════════════

create or replace function public.marcar_objetivo()
returns integer
language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  marcados integer;
  comercio  constant text[] := array['46','72','81','62'];
  fabricas  constant text[] := array['31','32','33'];
  medianas  constant text[] := array['11 a 30 personas','31 a 50 personas','51 a 100 personas',
                                     '101 a 250 personas','251 y más personas'];
begin
  update public.businesses b
     set is_target = nuevo.v
    from (select id,
                 coalesce(locality ilike '%aguascalientes%' and geom is not null and (
                       scian_sector = any (comercio)
                    or (scian_sector = any (fabricas) and strata <> '0 a 5 personas')
                    or (strata = any (medianas) and scian_sector <> '93')  -- 93 = gobierno
                 ), false) as v
            from public.businesses where source = 'denue') nuevo
   where b.id = nuevo.id and b.is_target is distinct from nuevo.v;
  get diagnostics marcados = row_count;
  return marcados;
end;
$$;
select public.marcar_objetivo();

update public.sectors s
   set objetivo = c.n, con_tel = c.t
  from (select sector_id, count(*) n, count(*) filter (where nullif(btrim(phone), '') is not null) t
          from public.businesses where is_target and sector_id is not null group by 1) c
 where c.sector_id = s.id;
update public.zones z
   set target_count = c.n
  from (select zone_id, count(*) n from public.businesses where is_target and zone_id is not null group by 1) c
 where c.zone_id = z.id;

-- ── Reservas ────────────────────────────────────────────────────────────
alter table public.routes add column if not exists reserva boolean not null default false;
comment on column public.routes.reserva is
  'Ruta que se arma sola con los negocios que se encontraron cerrados.';

alter table public.visits drop constraint if exists visits_outcome_check;
alter table public.visits add constraint visits_outcome_check
  check (outcome is null or outcome in
    ('no_estaba','no_interesa','volver','cita','cotizacion','venta','cerrado'));

create or replace function public.reservar_negocio(p_biz uuid, p_seller uuid, p_abre text)
returns void
language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  v_ahora  timestamp := now() at time zone 'America/Mexico_City';
  v_parte  integer := case when extract(hour from v_ahora) < 12 then 1
                           when extract(hour from v_ahora) < 18 then 2 else 3 end;
  v_turno  text := case when p_abre in ('manana','tarde','noche') then p_abre
                        when v_parte = 1 then 'tarde' else 'manana' end;
  v_fecha  date := v_ahora::date;
  v_sector uuid; v_zona uuid; v_ruta uuid;
begin
  if p_abre = 'no_existe' then
    update public.businesses
       set status = 'cerrado', last_visit_at = now(), verified_at = now(), verified_by = p_seller
     where id = p_biz;
    return;
  end if;

  update public.businesses
     set shifts = array[v_turno], shifts_source = 'campo', status = 'en_ruta', last_visit_at = null,
         verified_at = now(), verified_by = p_seller
   where id = p_biz
   returning sector_id, zone_id into v_sector, v_zona;
  -- Un local dado de alta en la calle no tiene sector: queda en el directorio
  if v_sector is null or v_zona is null then return; end if;

  if array_position(array['manana','tarde','noche'], v_turno) <= v_parte then v_fecha := v_fecha + 1; end if;
  if extract(isodow from v_fecha) = 7 then v_fecha := v_fecha + 1; end if;

  select id into v_ruta from public.routes
   where seller_id = p_seller and reserva and shift = v_turno and date = v_fecha
     and status in ('pendiente','en_curso') limit 1;
  if v_ruta is null then
    insert into public.routes (seller_id, zone_id, sector_id, date, title, goal_count, status, shift, reserva)
    values (p_seller, v_zona, v_sector, v_fecha,
            case v_turno when 'manana' then 'Abren en la mañana' when 'tarde' then 'Abren en la tarde'
                         else 'Abren en la noche' end,
            0, 'pendiente', v_turno, true)
    returning id into v_ruta;
  end if;
  insert into public.route_stops (route_id, business_id, order_index, status, street, ext_num)
  select v_ruta, b.id, coalesce((select max(order_index) from public.route_stops where route_id = v_ruta), 0) + 1,
         'pendiente', b.street, b.ext_num
    from public.businesses b where b.id = p_biz
  on conflict (route_id, business_id) do update set status = 'pendiente', outcome = null, visit_id = null, done_at = null;
end;
$$;
revoke all on function public.reservar_negocio(uuid, uuid, text) from public, anon, authenticated;

-- ── registrar_visita aprende "está cerrado" ─────────────────────────────
do $do$
declare def text; antes text;
  procedure_name constant text := 'public.registrar_visita(jsonb)';
begin
  def := replace(pg_get_functiondef(procedure_name::regprocedure), E'\r', '');
  if def like '%reservar_negocio%' then return; end if;

  antes := def;
  def := replace(def, 'if v_out is null or public.etapa_de_resultado(v_out) is null then',
    'if v_out is null or (v_out <> ''cerrado'' and public.etapa_de_resultado(v_out) is null) then');
  if def = antes then raise exception 'paso 1'; end if; antes := def;

  def := replace(def, 'if pr.id is null and v_out <> ''no_interesa'' then',
    'if pr.id is null and v_out not in (''no_interesa'',''cerrado'') then');
  if def = antes then raise exception 'paso 2'; end if; antes := def;

  def := replace(def, 'set stage_id = public.etapa_de_resultado(v_out), stage_entered_at',
    'set stage_id = coalesce(public.etapa_de_resultado(v_out), ''repositorio''), stage_entered_at');
  if def = antes then raise exception 'paso 3'; end if; antes := def;

  def := replace(def, E'  if pr.id is not null then\n    update public.tasks set done_at = now()',
    E'  if pr.id is not null and v_out <> ''cerrado'' then\n    update public.tasks set done_at = now()');
  if def = antes then raise exception 'paso 4'; end if; antes := def;

  def := replace(def, E'  if v_biz is not null then\n    update public.businesses\n       set status = ''visitado''',
    E'  if v_biz is not null and v_out = ''cerrado'' then\n'
    || E'    perform public.reservar_negocio(v_biz, v_seller, p->>''abre'');\n'
    || E'  elsif v_biz is not null then\n'
    || E'    delete from public.route_stops rs using public.routes r\n'
    || E'     where r.id = rs.route_id and r.reserva and r.seller_id = v_seller\n'
    || E'       and rs.business_id = v_biz and rs.status = ''pendiente'';\n'
    || E'    update public.businesses\n       set status = ''visitado''');
  if def = antes then raise exception 'paso 5'; end if;

  execute def;
end $do$;

-- ── Jornadas: todo el sector, en orden de caminata, sin adivinar horarios ──
create or replace function public.generar_jornadas(
  p_code text, p_meta integer default 40, p_desde date default current_date)
returns table (ruta text, fecha date, puertas bigint)
language plpgsql security definer
set search_path = public, pg_catalog
set statement_timeout = '120s'
as $$
declare
  v_sector uuid; v_zona uuid; v_total integer; v_dias integer; v_ruta uuid;
  v_fecha date := p_desde; d integer;
begin
  perform public.exigir_admin('generar rutas');
  if p_meta < 1 then raise exception 'La meta diaria tiene que ser al menos 1'; end if;
  select id, zone_id into v_sector, v_zona from public.sectors where code = p_code;
  if v_sector is null then raise exception 'No existe el sector %', p_code; end if;

  perform public.limpiar_rutas_de_sector(p_code);
  -- Una sola ruta con todo el sector: de ahí sale el orden de caminata
  perform public.generar_rutas_de_sector(p_code, 100000, p_desde, null);

  drop table if exists _orden;
  create temp table _orden on commit drop as
  select rs.business_id, rs.street, rs.ext_num, row_number() over (order by rs.order_index) as n
    from public.route_stops rs
    join public.routes r on r.id = rs.route_id
    join public.businesses b on b.id = rs.business_id
   where r.sector_id = v_sector and r.status = 'pendiente' and r.seller_id is null
     and b.last_visit_at is null and b.status not in ('cerrado','descartado')
     -- ni lo que ya trae alguien, ni lo reservado para otra hora
     and not exists (
       select 1 from public.route_stops x join public.routes y on y.id = x.route_id
        where x.business_id = b.id and x.status = 'pendiente'
          and y.seller_id is not null and y.status in ('pendiente','en_curso'));
  delete from public.routes
   where sector_id = v_sector and status = 'pendiente' and seller_id is null;

  select count(*) into v_total from _orden;
  if v_total = 0 then return; end if;
  v_dias := greatest(1, round(v_total::numeric / p_meta)::integer);

  for d in 1..v_dias loop
    while extract(isodow from v_fecha) = 7 loop v_fecha := v_fecha + 1; end loop;
    insert into public.routes (seller_id, zone_id, sector_id, date, title, goal_count, status, shift)
    values (null, v_zona, v_sector, v_fecha, p_code || ' · día ' || d, p_meta, 'pendiente', null)
    returning id into v_ruta;

    insert into public.route_stops (route_id, business_id, order_index, status, street, ext_num)
    select v_ruta, o.business_id, row_number() over (order by o.n), 'pendiente', o.street, o.ext_num
      from (select *, ((n - 1) * v_dias / v_total) + 1 as dia from _orden) o
     where o.dia = d;
    v_fecha := v_fecha + 1;
  end loop;

  return query
    select r.title, r.date, count(rs.id)
      from public.routes r join public.route_stops rs on rs.route_id = r.id
     where r.sector_id = v_sector and r.status = 'pendiente' and r.seller_id is null
     group by r.id, r.title, r.date order by r.date;
end;
$$;

-- Completo = no queda ninguna puerta por tocar, abra a la hora que abra
create or replace function public.revisar_sector_completo()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
begin
  if new.sector_id is not null and not exists (
    select 1 from public.businesses b
     where b.sector_id = new.sector_id and b.is_target and b.last_visit_at is null
       and b.status not in ('descartado','cerrado')
  ) then
    update public.sectors set completed_at = now()
     where id = new.sector_id and completed_at is null;
  end if;
  return new;
end;
$$;

-- ── Vistas: reserva y tamaño ────────────────────────────────────────────
create or replace view public.v_mi_ruta
with (security_invoker = true) as
select r.id, r.title as titulo, r.date as fecha, r.shift as turno,
       r.status, r.seller_id, s.code as sector_code, z.code as zona_code,
       count(rs.id)                                    as paradas,
       count(rs.id) filter (where rs.status = 'hecha') as hechas,
       count(distinct rs.street)                       as calles,
       coalesce(round(st_length(
         st_makeline(b.geom order by rs.order_index)::geography))::integer, 0) as metros,
       r.reserva
  from public.routes r
  join public.sectors s on s.id = r.sector_id
  join public.zones   z on z.id = r.zone_id
  left join public.route_stops rs on rs.route_id = r.id
  left join public.businesses  b  on b.id = rs.business_id
 where r.seller_id is not null
 group by r.id, r.title, r.date, r.shift, r.status, r.seller_id, s.code, z.code, r.reserva;

create or replace view public.v_rutas
with (security_invoker = true) as
select r.id, r.title as titulo, r.date as fecha, r.shift as turno, r.status,
       r.goal_count as meta, r.sector_id, s.code as sector_code, r.zone_id, z.code as zona_code,
       r.seller_id, p.full_name as vendedor, p.initials as vendedor_iniciales,
       p.avatar_color as vendedor_color,
       count(rs.id) as paradas,
       count(rs.id) filter (where rs.status = 'hecha') as hechas,
       count(distinct rs.street) as calles,
       coalesce(round(st_length(
         st_makeline(b.geom order by rs.order_index)::geography))::integer, 0) as metros,
       r.reserva
  from public.routes r
  join public.sectors s on s.id = r.sector_id
  join public.zones z on z.id = r.zone_id
  left join public.profiles p on p.id = r.seller_id
  left join public.route_stops rs on rs.route_id = r.id
  left join public.businesses b on b.id = rs.business_id
 group by r.id, r.title, r.date, r.shift, r.status, r.goal_count, r.sector_id, s.code,
          r.zone_id, z.code, r.seller_id, p.full_name, p.initials, p.avatar_color, r.reserva;

create or replace view public.v_paradas
with (security_invoker = true) as
select rs.id, rs.route_id, rs.order_index as orden, rs.status, rs.visit_id,
       b.id as business_id, b.name as nombre, b.activity_class as giro,
       coalesce(rs.street, b.street) as calle,
       coalesce(rs.ext_num, b.ext_num) as numero,
       b.colony as colonia, coalesce(p.phone, b.phone) as telefono, b.last_visit_at, b.lat, b.lng,
       rs.outcome, rs.notes as notas, v.photo_path, v.loss_reason, v.prospect_id,
       p.contact as contacto, p.next_action, p.next_at, b.strata as tamano
  from public.route_stops rs
  join public.businesses b on b.id = rs.business_id
  left join public.visits v on v.id = rs.visit_id
  left join public.prospects p on p.id = v.prospect_id;
