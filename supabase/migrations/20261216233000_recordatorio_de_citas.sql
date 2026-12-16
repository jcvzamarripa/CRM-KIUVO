-- Los recordatorios leían la tabla vieja `events` (vacía); las citas viven en
-- `agenda_events`, así que nunca avisaban. Corre cada hora: avisa una vez,
-- en la hora y media previa.
create or replace function public.notify_upcoming_agenda()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (user_id, kind, title, body, prospect_id, reference_id, screen)
  select e.seller_id, 'agenda_reminder', 'Tienes una cita',
         e.name || ' · a las ' || to_char(e.start_time, 'FMHH12:MI')
           || case when e.start_time < '12:00' then ' am' else ' pm' end
           || case when e.address <> '' then ' · ' || e.address else '' end,
         e.prospect_id, e.id, 'agenda'
    from public.agenda_events e
   where e.seller_id is not null
     and (e.date + e.start_time) at time zone 'America/Mexico_City' > now()
     and (e.date + e.start_time) at time zone 'America/Mexico_City' <= now() + interval '90 minutes'
     and not exists (select 1 from public.notifications n
                      where n.kind = 'agenda_reminder' and n.reference_id = e.id);
end;
$$;
