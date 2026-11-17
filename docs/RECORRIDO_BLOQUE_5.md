# Recorrido del Bloque 5 — Sistema de diseño (estilo D)

Fecha: 2026-11-17 · Rama `bloque-5-diseno` · Servidor local (`npm run dev`), base de prueba de Mary Kekas.

## Qué se hizo
- **Tokens del estilo D** (`src/app/globals.css`, `src/lib/design/tokens.ts`), claro y oscuro, fuente Inter. Prueba de contraste AA (28 pruebas) y prueba que impide colores sueltos de Tailwind.
- **Migración mecánica** de todos los colores `foreground/background/red/amber` a tokens en 57 archivos; se retiraron los alias antiguos.
- **Clases compartidas** (`caja/_components/ui.ts`, `catalog/*/_components/ui.ts`) re-vestidas: eso cambia la apariencia de caja, catálogo y equipo a la vez.
- **Componentes base** en `src/components/ui/` (Button, Card, Field, Notice, Badge, Segmented, Modal, Keypad, ProductTile, TableTile, Tabs, PageShell, íconos SVG) con página de muestra `/dev/ui` (solo desarrollo).
- Caja: chips de categoría y mosaicos con foto; dashboard en mosaicos; `ThemeToggle` con íconos; regla global de 44 px en controles de formulario y botones.

## Verificado (mediciones por JavaScript en el navegador del panel)
| Pantalla / grupo | 375 px sin desborde | Claro y oscuro | Controles >= 44 px |
|---|---|---|---|
| `/dev/ui` | sí | sí | sí |
| `/caja` (mesas, abrir turno) | sí | no medido en oscuro | sí |
| `/caja/cuenta/[id]` + configurador | sí (1024 visto en captura) | no | no medido |
| `/dashboard`, `/catalog/*` (10), `/settings/*` (3), `/staff` | sí | sí | sí (tras el arreglo) |
| `/equipo/*` (6), `/caja/turno`, `/caja/ventas` | sí | sí | sí |

Suite completa en base limpia: 92 archivos, 3104 pruebas pasan, 108 omitidas; lint y build limpios.

## NO probado / pendiente
- Capturas de `/login`, `/caja/unlock`, `/checador`, cobro (`/caja/cuenta/[id]/cobrar`), recibo y diálogos de PIN en claro/oscuro: solo cubiertos por la migración de tokens, sin revisión visual.
- 768 px y zoom al 200 %: no medidos. Foco con teclado: regla global de `outline` agregada, no recorrida pantalla por pantalla.
- **Teclado numérico propio en el cobro (tarea 6 del plan): NO hecho.** El cobro conserva el teclado nativo (`inputMode="decimal"`). `Keypad` y `quickAmounts` existen y están probados, falta conectarlos (3 campos de dinero por pago).
- **`PageShell`, `ProductTile`, `TableTile`, `Tabs`**: creados y probados en `/dev/ui`, todavía **sin usar** en las pantallas reales (las pantallas se re-vistieron con las clases compartidas). Falta la estructura final de menú lateral/barra inferior y el panel Ticket fijo a la derecha con Guardar/Cobrar de las maquetas (hoy la cuenta tiene dos columnas, pero no sigue la maqueta al pie).
- Botón "Enviar a cocina" conserva su texto (la maqueta decía "Guardar"): decisión a validar con Mary.
- Fotos reales de producto (ya salen en el catálogo del script de Mary); logo/slogan: bloque de Personalización.
