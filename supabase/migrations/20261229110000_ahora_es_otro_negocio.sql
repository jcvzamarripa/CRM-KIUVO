-- "Ahora es otro negocio": el vendedor encuentra otro negocio en el local.
-- Se conserva el local (misma puerta, misma ruta, mismo id) y cambia el nombre;
-- el anterior queda anotado. Teléfono, giro y correo eran del otro: se quitan.
do $mig$
declare d text := pg_get_functiondef('public.registrar_visita(jsonb)'::regprocedure);
        a text; b text;
begin
  a := $x$  v_dir     text;
begin$x$;
  b := $x$  v_dir     text;
  v_otro    text := nullif(btrim(p->>'nombre_nuevo'), '');
begin$x$;
  if (length(d) - length(replace(d, a, ''))) <> length(a) then raise exception 'ancla 1'; end if;
  d := replace(d, a, b);

  a := $x$    if not found then raise exception 'No existe ese negocio'; end if;$x$;
  b := a || $x$
    if pr.id is not null then v_otro := null; end if;
    if v_otro is not null and lower(b.name) is distinct from lower(v_otro) then
      update public.businesses
         set notes = concat_ws(E'\n', nullif(notes, ''), 'Antes: ' || b.name || ' (hasta ' || v_hoy || ')'),
             name = v_otro, legal_name = null, activity_class = null,
             phone = v_phone, email = null, website = null,
             status = case when status = 'cerrado' then 'nuevo' else status end,
             verified_at = now(), verified_by = v_seller
       where id = v_biz returning * into b;
    end if;$x$;
  if (length(d) - length(replace(d, a, ''))) <> length(a) then raise exception 'ancla 2'; end if;
  d := replace(d, a, b);

  -- El prospecto del negocio anterior no se mezcla con el nuevo
  a := $x$       where business_id = v_biz and owner_id = v_seller and archived_at is null
       order by created_at limit 1;$x$;
  b := $x$       where business_id = v_biz and owner_id = v_seller and archived_at is null
         and (v_otro is null or lower(name) = lower(v_otro))
       order by (lower(name) = lower(b.name)) desc nulls last, created_at limit 1;$x$;
  if (length(d) - length(replace(d, a, ''))) <> length(a) then raise exception 'ancla 3'; end if;
  d := replace(d, a, b);
  execute d;
end $mig$;
