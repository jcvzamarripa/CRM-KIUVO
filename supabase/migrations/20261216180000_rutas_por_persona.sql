-- Cada ruta es el día de UNA persona: "día 1" se leía como un día compartido.
create or replace function public.generar_jornadas(
  p_code text, p_meta integer default 40, p_desde date default current_date)
returns table (ruta text, fecha date, puertas bigint)
language plpgsql security definer
set search_path = public, pg_catalog
set statement_timeout = '120s'
as $$
declare
  v_sector uuid; v_zona uuid; v_total integer; v_dias integer; v_ruta uuid;
  v_fecha date := p_desde; d integer; v_previas integer;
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

  -- Al rehacer, la numeración sigue donde se quedaron las ya asignadas
  select coalesce(max(substring(title from '· ruta (\d+)$')::integer), 0) into v_previas
    from public.routes where sector_id = v_sector and status <> 'cancelada' and not reserva;

  for d in 1..v_dias loop
    while extract(isodow from v_fecha) = 7 loop v_fecha := v_fecha + 1; end loop;
    insert into public.routes (seller_id, zone_id, sector_id, date, title, goal_count, status, shift)
    values (null, v_zona, v_sector, v_fecha, p_code || ' · ruta ' || (v_previas + d), p_meta, 'pendiente', null)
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

update public.routes set title = replace(title, ' · día ', ' · ruta ')
 where status <> 'cancelada' and title like '% · día %';
