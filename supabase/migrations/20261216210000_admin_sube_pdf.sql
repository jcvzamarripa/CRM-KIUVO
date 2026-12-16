-- El PDF de una cotización hecha desde el panel vive en la carpeta del vendedor
create policy "cotizaciones: admin sube" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'cotizaciones' and public.is_admin());
