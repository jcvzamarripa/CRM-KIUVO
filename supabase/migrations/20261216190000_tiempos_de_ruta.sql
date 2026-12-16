-- ── Cronómetro de ruta ──────────────────────────────────────────────────
-- arrived_at = cuándo se tomó la foto (ya está en la puerta); created_at = cuándo guardó.
alter table public.visits add column if not exists arrived_at timestamptz;

do $do$
declare f text := pg_get_functiondef('public.registrar_visita(jsonb)'::regprocedure); g text;
begin
  if f like '%arrived_at%' then return; end if;
  g := replace(f, 'loss_reason, notes, created_at)', 'loss_reason, notes, created_at, arrived_at)');
  g := replace(g, $a$coalesce((p->>'created_at')::timestamptz, now()))$a$,
    $b$coalesce((p->>'created_at')::timestamptz, now()),
       least((p->>'arrived_at')::timestamptz, (p->>'created_at')::timestamptz, now()))$b$);
  if length(g) < length(f) + 80 then raise exception 'registrar_visita cambió: revisar a mano'; end if;
  execute g;
end $do$;

-- Del primer negocio al último. Si una ruta toma varios días se suma cada día,
-- sin contar la noche de en medio.
create or replace view public.v_tiempos_ruta
with (security_invoker = true) as
with puertas as (
  select rs.route_id, rs.done_at as salida,
         least(coalesce(v.arrived_at, rs.done_at), rs.done_at) as llegada,
         (rs.done_at at time zone 'America/Mexico_City')::date as dia
    from public.route_stops rs
    left join public.visits v on v.id = rs.visit_id
   where rs.done_at is not null
), huecos as (
  select *, llegada - lag(salida) over (partition by route_id, dia order by salida) as hueco
    from puertas
), dias as (
  select route_id, dia, min(llegada) as inicio, max(salida) as fin,
         count(*) as hechas, max(hueco) as pausa
    from huecos group by route_id, dia
), total as (
  select route_id, min(inicio) as inicio, max(fin) as fin, sum(hechas) as hechas,
         sum(extract(epoch from fin - inicio)) / 60 as minutos,
         extract(epoch from max(pausa)) / 60 as pausa_min, count(*) as dias
    from dias group by route_id
)
select r.id as route_id, r.title as titulo, r.seller_id, r.date as fecha, r.status, r.reserva,
       (select count(*) from public.route_stops x where x.route_id = r.id) as puertas,
       t.hechas, t.inicio, t.fin, round(t.minutos::numeric, 1) as minutos,
       round(greatest(t.pausa_min, 0)::numeric, 1) as pausa_min, t.dias
  from total t join public.routes r on r.id = t.route_id
 where r.status <> 'cancelada'
   and public.is_admin();   -- dato para el administrador, el vendedor no lo consulta
revoke all on public.v_tiempos_ruta from anon;
grant select on public.v_tiempos_ruta to authenticated;

-- ── El administrador cotiza a nombre de un vendedor ─────────────────────
alter policy "quotes: insert own" on public.quotes
  with check (seller_id = auth.uid() or public.is_admin());
alter policy "quote_items: insert via own quote" on public.quote_items
  with check (public.is_admin() or exists (
    select 1 from public.quotes where quotes.id = quote_items.quote_id and quotes.seller_id = auth.uid()));

-- Un borrador todavía no es una cotización: no mueve el embudo hasta mandarse
create or replace function public.cotizacion_mueve_embudo()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.prospect_id is null or new.status = 'draft' then return new; end if;
  if tg_op = 'INSERT' or old.status = 'draft' then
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
