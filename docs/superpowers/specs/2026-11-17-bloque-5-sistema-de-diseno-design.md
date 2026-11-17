# Table St. — Especificación del Bloque 5: Sistema de diseño (estilo D)

Fecha: 2026-11-17 · Estado: estilo D aprobado por el Sr Wayne el 2026-11-17 (maquetas en `docs/design/mockups/estilo-d/`, tokens en `docs/design/GUIA_DISENO.md`); pendiente su revisión de este documento.
Los bloques 1 a 4 están en `main`. Este bloque **no toca la base de datos ni la lógica**: solo presentación.

## 0. Alcance, intención y criterios de éxito

- **Qué:** que toda la app (hoy con estilos básicos de Tailwind, blanco/negro) tenga el aspecto del estilo D: sobrio tipo Kyte, estructura tipo Loyverse, claro y oscuro, táctil.
- **Por qué:** que sea intuitiva en un mostrador con prisa: un solo color de acción, pocas cosas por pantalla, botones grandes.
- **Éxito:** (1) todas las pantallas usan los tokens del estilo D, sin colores sueltos de Tailwind; (2) los flujos de caja (abrir cuenta, agregar productos, guardar, cobrar, corte) se parecen a las maquetas; (3) 44 px mínimo y 375 px sin desplazamiento horizontal se siguen cumpliendo; (4) contraste AA en claro y oscuro; (5) las pruebas y el build siguen pasando sin cambiar lógica.
- **Decisiones ya tomadas (no se reabren):** estilo D; botón "Guardar" **solo** (al guardar, aviso corto "Enviado a cocina"); fotos reales de producto después, mientras tanto mosaico gris con inicial; fuente Inter con respaldo del sistema; acento #186D5A (texto blanco), #2DD2AD solo en detalles.
- **Fuera del bloque:** subida de fotos de producto, logo/slogan del negocio (bloque de Personalización), impresión, cambios de datos o permisos, rediseño de flujos (solo se re-viste lo existente; si una pantalla pide reordenar para parecerse a la maqueta, se hace sin cambiar la lógica).

## 1. Arquitectura

- **Tokens** en `src/app/globals.css` como variables CSS y expuestos a Tailwind con `@theme inline`: `ink`, `ink-2`, `ink-3`, `surface`, `surface-2`, `line`, `accent`, `accent-bright`, `on-accent`, `warn`, `danger`, más sus pares de aviso suave (ocupada, por cobrar, éxito). Claro/oscuro con la clase `.dark` ya existente (`ThemeToggle`); valores de `GUIA_DISENO.md`. Los alias antiguos `background`/`foreground` se mantienen apuntando a `surface`/`ink` para migrar por etapas sin romper nada.
- **Fuente:** Inter vía `next/font` (reemplaza Geist), números tabulares en importes.
- **Componentes base** en `src/components/ui/`, cada uno pequeño y sin lógica de negocio: `Button` (primario/secundario/peligro/fantasma, tamaños normal 44 y grande 56), `Card`, `Chip`/`Segmented`, `Field` (etiqueta + campo + error con `role="alert"`), `Badge`, `Modal` (reutiliza `useDialogFocus`), `Keypad` (teclado numérico con montos rápidos), `PageShell` (barra superior + menú lateral/inferior según ancho), `ProductTile`, `TableTile`, `Notice`. Los componentes existentes (`ManagerAuthDialog`, `ThemeToggle`, `LocaleToggle`, `IdleLock`) se re-visten con ellos.
- **Reglas:** sin colores de Tailwind sueltos (`red-700`, `amber-300`…); solo tokens. Un componente nuevo de UI solo se crea si dos pantallas lo usan. Textos solo en es/en json.
- **Iconos:** SVG de trazo fino como componentes (`src/components/ui/icons.tsx`), sin librería externa.

## 2. Orden de construcción (cada etapa probada y con commit antes de la siguiente)

1. **Fundación:** tokens, Inter, claro/oscuro, componentes base con su página de muestra interna (`/dev/ui`, solo en desarrollo, no se publica) y prueba de contraste de los pares de tokens.
2. **Caja (la prioridad):** `/caja` (mesas), `/caja/cuenta/[id]` (venta tablet y teléfono, panel Ticket, Guardar/Cobrar), `/caja/cuenta/[id]/cobrar` (teclado), `/caja/unlock` y `/login` (PIN), `/caja/turno`, `/caja/ventas`, `/caja/venta/[id]`.
3. **Administración:** menú/`PageShell`, `/dashboard`, `/catalog/*`, `/settings/*`, `/staff`, `/register`.
4. **Equipo y checador:** `/checador`, `/equipo/*`.
5. **Recorrido final** en navegador (claro, oscuro, 375, 768, 1024), actualización de `PROJECT_CONTEXT.md` y revisión de contraste/táctil.

## 3. Pruebas y verificación

- Las pruebas existentes (3057) siguen pasando sin modificarse, salvo las que dependan de clases CSS concretas (se actualizan solo por eso).
- Pruebas nuevas: contraste AA de los pares de tokens claro/oscuro (función pura); ningún archivo de `src/` usa colores de Tailwind sueltos (prueba de búsqueda); los componentes base exponen `aria`/`role` correctos.
- Mediciones DOM en el navegador por pantalla: `scrollWidth <= innerWidth` a 375 y 1024 px, controles >= 44 px, sin errores de consola.
- Revisor independiente al cierre de cada etapa 2 a 4 y revisión final del bloque.

## 4. Riesgos

- **Mucho archivo tocado (94 con clases):** se mitiga migrando por etapas con alias, un escritor a la vez y commits pequeños.
- **Regresión de accesibilidad o táctil:** las mediciones y pruebas de arriba son compuertas, no sugerencias.
- **Gusto subjetivo:** se muestra la caja terminada (etapa 2) al Sr Wayne y a Mary antes de seguir con 3 y 4.
