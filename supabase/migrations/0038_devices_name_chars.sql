-- 0038: nombres de equipo sin caracteres invisibles ni de dirección de texto.
--
-- El nombre de un equipo (`devices.name`, 0037) se ve en "Dispositivos". Con caracteres
-- de control, de ancho cero o que cambian la dirección del texto, dos equipos podrían
-- verse iguales o un nombre podría mostrarse volteado. Se rechazan:
--   U+0001–U+001F y U+007F (control; U+0000 no cabe en un `text` de Postgres),
--   U+200B–U+200F (ancho cero y marcas LRM/RLM),
--   U+202A–U+202E (incrustación y anulación de dirección),
--   U+2066–U+2069 (aislamiento de dirección).
-- La app aplica la misma regla en `normalizeDeviceName` (src/lib/auth/devices.ts).
--
-- 0037 no se edita: se agrega un check aparte. Antes se limpian los nombres que ya
-- existan con esos caracteres (quitándolos; si no queda nada, "Equipo").

update public.devices
set name = coalesce(
  nullif(btrim(regexp_replace(name, '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]', '', 'g')), ''),
  'Equipo'
)
where name ~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]';

alter table public.devices
  add constraint devices_name_visible_chars
  check (name !~ '[\x01-\x1F\x7F​-‏‪-‮⁦-⁩]');
