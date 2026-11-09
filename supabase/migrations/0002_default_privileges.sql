-- Cerrado por defecto: todo objeto FUTURO de `public` nace sin privilegios para
-- los roles de cliente.
--
-- Supabase configura privilegios por defecto que conceden TODO a `anon` y
-- `authenticated` sobre cada tabla, función y secuencia nueva de `public`. Con eso,
-- una migración que olvide su `revoke` deja la tabla abierta (y si además olvida
-- RLS, expuesta a internet con la clave anónima). Aquí se invierte la regla: nada
-- se concede solo; cada migración concede explícitamente lo mínimo necesario.
--
-- `service_role` conserva sus privilegios por defecto: es el servidor.
-- Los `grant` explícitos de 0001 no cambian: esto solo afecta a objetos futuros.

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, public;

alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, public;

alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, public;

-- El `execute` que toda función nueva da a PUBLIC es un privilegio por defecto
-- GLOBAL de Postgres: no se puede quitar por esquema, solo de forma global para el
-- rol que crea los objetos. Sin esta línea, `anon` y `authenticated` (miembros de
-- PUBLIC) podrían ejecutar cualquier función nueva de `public`.
-- Efecto colateral conocido: las funciones que `postgres` cree en CUALQUIER esquema
-- nacen sin `execute` para PUBLIC; hay que concederlo explícitamente a quien toque.
alter default privileges for role postgres
  revoke execute on functions from public;
