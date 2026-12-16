-- ════════════════════════════════════════════════════════════════════════
-- Jornadas completas de ~40 puertas
--
-- Partir por turno dejaba rutas de 19 o 24 puertas. Con pocos vendedores,
-- cada quien camina el día entero: primero lo que abre en la mañana y de
-- regreso lo que solo abre en la tarde. Lo que solo abre de noche no entra.
-- ════════════════════════════════════════════════════════════════════════

-- Regenerar un sector ya no se lleva las rutas asignadas a alguien
do $do$
declare def text;
begin
  def := pg_get_functiondef('public.generar_rutas_de_sector(text,integer,date,text)'::regprocedure);
  if def not like '%seller_id is null%' then
    def := replace(def, 'and shift is not distinct from p_turno;',
                        'and shift is not distinct from p_turno and seller_id is null;');
    if def not like '%seller_id is null%' then raise exception 'no se pudo ajustar generar_rutas_de_sector'; end if;
    execute def;
  end if;
  def := pg_get_functiondef('public.limpiar_rutas_de_sector(text)'::regprocedure);
  if def not like '%seller_id is null%' then
    def := replace(def, 'and status = ''pendiente'';', 'and status = ''pendiente'' and seller_id is null;');
    if def not like '%seller_id is null%' then raise exception 'no se pudo ajustar limpiar_rutas_de_sector'; end if;
    execute def;
  end if;
end $do$;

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
  select rs.business_id, rs.street, rs.ext_num,
         not (b.shifts @> array['manana']) as solo_tarde,
         row_number() over (order by rs.order_index) as n
    from public.route_stops rs
    join public.routes r on r.id = rs.route_id
    join public.businesses b on b.id = rs.business_id
   where r.sector_id = v_sector and r.status = 'pendiente' and r.seller_id is null
     and b.last_visit_at is null
     and b.shifts && array['manana','tarde'];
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
    select v_ruta, o.business_id,
           row_number() over (order by o.solo_tarde, case when o.solo_tarde then -o.n else o.n end),
           'pendiente', o.street, o.ext_num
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
revoke all on function public.generar_jornadas(text, integer, date) from public, anon;
grant execute on function public.generar_jornadas(text, integer, date) to authenticated;

-- ── Quién está saliendo a campo ─────────────────────────────────────────
alter table public.profiles add column if not exists en_campo boolean not null default true;
comment on column public.profiles.en_campo is
  'Aparece para asignarle rutas y en Supervisión. Apagarlo no borra ni bloquea su cuenta.';

-- ── IVA: solo cuando se paga con tarjeta o terminal ─────────────────────
-- null = cotización anterior a este cambio (su total es sin IVA y el PDF lo sumaba)
alter table public.quotes add column if not exists iva numeric;
alter table public.quotes add column if not exists payment_method text;
comment on column public.quotes.iva is 'IVA incluido en total. 0 = sin IVA. null = esquema anterior.';
