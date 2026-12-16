-- Seguimiento de lo recorrido: un sector se completa solo cuando ya no le
-- quedan puertas de día por tocar, o a mano si el administrador lo da por hecho.
alter table public.sectors add column if not exists completed_at timestamptz;
comment on column public.sectors.completed_at is
  'Cuándo se terminó de recorrer. Lo pone la última visita o el administrador.';

create or replace function public.revisar_sector_completo()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
begin
  if new.sector_id is not null and not exists (
    select 1 from public.businesses b
     where b.sector_id = new.sector_id and b.is_target and b.last_visit_at is null
       and b.shifts && array['manana','tarde'] and b.status not in ('descartado','cerrado')
  ) then
    update public.sectors set completed_at = now()
     where id = new.sector_id and completed_at is null;
  end if;
  return new;
end;
$$;
drop trigger if exists businesses_sector_completo on public.businesses;
create trigger businesses_sector_completo
  after update of last_visit_at on public.businesses
  for each row when (old.last_visit_at is null and new.last_visit_at is not null)
  execute function public.revisar_sector_completo();

-- Lo que el mapa no sabe: si está completo, cuándo se visitó por última vez
-- y cuántas puertas faltan en rutas ya asignadas.
create or replace view public.v_sectores_avance
with (security_invoker = true) as
select s.id, s.completed_at,
       (select max(b.last_visit_at) from public.businesses b where b.sector_id = s.id) as ultima_visita,
       (select count(*) from public.routes r
         where r.sector_id = s.id and r.seller_id is not null
           and r.status in ('pendiente','en_curso')) as rutas_asignadas
  from public.sectors s
 where s.active;
grant select on public.v_sectores_avance to authenticated;
