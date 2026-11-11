-- Bucket de imágenes del catálogo (productos y categorías).
--
-- Público de LECTURA: la URL de una imagen la sirve Storage sin sesión (el menú público y
-- los dispositivos la cargan directo). Que sea público NO da escritura: no se crea ninguna
-- política sobre storage.objects, así que `anon` y `authenticated` no pueden subir,
-- reemplazar ni borrar nada (RLS de storage.objects niega todo sin política). Solo el
-- servidor, con la clave de servicio, escribe (src/lib/catalog/images.ts), y solo después
-- de decodificar y reencodear la imagen.
--
-- Defensa en profundidad: el servidor solo guarda WebP de a lo sumo 800 px; el bucket
-- además limita a 5 MB y al tipo image/webp.
-- No se altera el esquema `storage` (es de supabase_storage_admin) ni sus privilegios.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('catalog', 'catalog', true, 5242880, array['image/webp'])
on conflict (id) do nothing;
