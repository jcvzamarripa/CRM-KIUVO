-- Generar avisos y ver el conteo de visitas por prospecto piden sesión.
-- Las tareas programadas corren como dueño de la base y no usan este permiso.
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('notify_inactive_prospects','notify_pending_visits','notify_upcoming_agenda')
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
revoke all on public.prospect_visit_counts from public, anon;
