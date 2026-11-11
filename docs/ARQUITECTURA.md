# Table St. — Arquitectura

Estado al 2026-11-11: Bloque 1 en `main`; Bloque 2 (catálogo) construido en la rama `bloque-2`, pendiente de revisión final.

## Diagramas

- Base de datos: `docs/diagramas/base-de-datos.mmd` (Mermaid). Incluye el catálogo completo (Bloque 2), con `promotions` y `promotion_targets`. Las de ventas, turnos e inventario llegan en bloques posteriores.
- Funcionamiento: `docs/diagramas/funcionamiento.mmd` (Mermaid).

Idea central: una sola base de datos para todos los negocios. Cada fila lleva `org_id` y Postgres (RLS) impide que un negocio vea o toque datos de otro. El servidor valida permisos antes de escribir y RLS es la segunda barrera.

## ¿Es escalable?

Sí para el objetivo (decenas a cientos de restaurantes pequeños), con límites conocidos.

**Lo que ayuda**
- Agregar un negocio es agregar filas, no infraestructura: mismo código, misma base.
- El servidor Next.js no guarda estado; en Vercel o Cloudflare escala solo.
- Postgres administrado (Supabase) se amplía cambiando de plan; hay réplicas de lectura si los reportes pesan.
- Las fotos van en Storage con caché, no en la base.
- Las pruebas de aislamiento corren solas sobre cada tabla nueva, así que crecer el modelo no abre huecos sin que una prueba falle.

**Límites y qué habrá que hacer**
- RLS llama funciones de permiso por consulta: faltan índices por `org_id` en tablas grandes (ventas) y medir con datos reales antes de vender a muchos negocios.
- Las bitácoras (`access_log`, fallos de PIN) crecen sin tope: necesitan limpieza periódica o partición por fecha.
- Cada entrada con PIN consume una verificación de Auth desde la IP del servidor: el límite de Supabase debe dimensionarse (ver `docs/PRE_PRODUCCION.md`).
- Un negocio muy grande o con requisitos especiales podría necesitar su propio proyecto; el diseño lo permite porque todo cuelga de `org_id`.
- No se han hecho pruebas de carga. Hasta hacerlas, "escalable" es una propiedad del diseño, no una medición.

## ¿Cómo se harán cambios estando en producción?

1. **Entornos separados:** local (Docker), pruebas (un proyecto Supabase de staging) y producción. Nada se prueba por primera vez en producción.
2. **Cambios de base de datos solo por migraciones numeradas** (`supabase/migrations/`), nunca a mano en el panel. Cada migración se aplica primero en local, luego en staging y al final en producción (`supabase db push`). Nunca `supabase config push` con valores locales.
3. **Migraciones compatibles hacia atrás (expandir y luego contraer):** primero se agrega lo nuevo (columna, tabla) sin romper el código viejo; se publica el código que lo usa; en una migración posterior se retira lo viejo. Así no hay ventana en que la app publicada falle.
4. **Publicación del código:** cada cambio va en una rama, pasa pruebas, build y revisión, se fusiona a `main` y la plataforma lo despliega. Si algo sale mal, se vuelve al despliegue anterior en un clic; por eso las migraciones deben ser compatibles con la versión anterior.
5. **Respaldo antes de migraciones delicadas** y horario fuera de servicio (Mary Kekas cierra a las 4 pm).
6. **Datos que no se reescriben:** las ventas cerradas serán inmutables; los productos se desactivan en vez de borrarse; las ventas guardan copia del nombre y precio. Cambiar el catálogo no altera la historia.
7. **Funciones nuevas por negocio:** permisos editables y, más adelante, interruptores por negocio para activar módulos sin publicar código distinto.

Requisitos previos a publicar: `docs/PRE_PRODUCCION.md`.
