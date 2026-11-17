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
- **Componentes base sin conectar:** fuera de `/dev/ui` (que no muestra PageShell, Tabs, Segmented ni Modal), la app solo usa los íconos de `src/components/ui`. Button, Card, Field, Notice, Badge, Segmented, Modal, Keypad, ProductTile, TableTile, Tabs y PageShell existen y están probados en parte, pero las pantallas siguen con las clases compartidas (`ui.ts`) re-vestidas. El criterio "los flujos de caja se parecen a las maquetas" se cumple solo en colores, tipografía, chips y mosaicos; falta el panel Ticket al pie con Guardar/Cobrar y la navegación final.
- Botón "Enviar a cocina" conserva su texto (la maqueta decía "Guardar"): decisión a validar con Mary.
- Fotos reales de producto (ya salen en el catálogo del script de Mary); logo/slogan: bloque de Personalización.

## Revisión independiente (Opus) — corregido
Colisiones de la cascada de Tailwind (ganan las utilidades que van después en el CSS): opción de descuento elegida ilegible, borde de aviso/alerta y de línea pendiente perdidos, monto inválido sin rojo, insignia de reembolso en verde, regla global de 44 px fuera de `@layer base` (recortaba teclas de 56 px y mesas), bordes de controles bajo 3:1 (nuevo token `--line-strong`), mesa ocupada igual que por cobrar. Pendiente menor: Modal sin trampa de foco, Tabs/Segmented sin flechas, clases `min-h-11` duplicadas.
