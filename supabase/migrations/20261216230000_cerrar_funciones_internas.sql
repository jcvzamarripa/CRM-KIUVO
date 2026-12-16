-- Las funciones de rutas, sectores y zonas se podían llamar desde internet con
-- la llave pública de la app, aun sin sesión. exigir_admin() deja pasar a quien
-- no tiene sesión (así corren las tareas del servidor), por eso el permiso se
-- quita desde aquí. Con sesión sigue igual: exigir_admin() decide.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosecdef
       and p.proname in (
         'aplicar_turnos','asignar_sectores','asignar_sectores_de_zona','asignar_zona','asignar_zonas',
         'generar_rutas_completas','generar_rutas_de_sector','generar_sectores','limpiar_rutas_de_sector',
         'marcar_objetivo','nombrar_zonas','rebalancear_zonas','reconstruir_colonias','refrescar_conteos',
         'refrescar_reglas_de_turno','corregir_turno','marcar_parada')
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
