-- Qué produjo cada ruta, junto a lo que tardó. Solo lo ve el administrador (v_tiempos_ruta lo filtra).
create or replace view public.v_kpis_ruta
with (security_invoker = true) as
with resultado as (
  select route_id,
         count(*) filter (where outcome = 'venta')      as ventas,
         count(*) filter (where outcome = 'cotizacion') as cotizaciones,
         count(*) filter (where outcome = 'cita')       as citas,
         count(*) filter (where outcome = 'cerrado')    as cerrados
    from public.route_stops where done_at is not null group by route_id
), dinero as (
  -- Cada venta se le cuenta a la última ruta que visitó a ese cliente antes de vender
  select route_id, sum(total) as vendido from (
    select distinct on (q.id) q.id, q.total, rs.route_id
      from public.quotes q
      join public.visits v on v.prospect_id = q.prospect_id and v.seller_id = q.seller_id
                          and v.created_at <= q.created_at
      join public.route_stops rs on rs.visit_id = v.id
     where q.status = 'approved'
     order by q.id, v.created_at desc) x
   group by route_id
)
select t.*, r.ventas, r.cotizaciones, r.citas, r.cerrados, coalesce(d.vendido, 0) as vendido
  from public.v_tiempos_ruta t
  join resultado r on r.route_id = t.route_id
  left join dinero d on d.route_id = t.route_id;
revoke all on public.v_kpis_ruta from anon;
grant select on public.v_kpis_ruta to authenticated;
