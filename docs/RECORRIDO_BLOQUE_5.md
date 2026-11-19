# Recorrido del Bloque 5 — Sistema de diseño (estilo D)

Fecha: 2026-11-17 · Rama `bloque-5-diseno` · Servidor local (`npm run dev`), base de prueba de Mary Kekas.

## Qué se hizo
- **Tokens del estilo D** (`src/app/globals.css`, `src/lib/design/tokens.ts`), claro y oscuro, fuente Inter. Prueba de contraste AA (28 pruebas) y prueba que impide colores sueltos de Tailwind.
- **Migración mecánica** de todos los colores `foreground/background/red/amber` a tokens en 57 archivos; se retiraron los alias antiguos.
- **Clases compartidas** (`caja/_components/ui.ts`, `catalog/*/_components/ui.ts`) re-vestidas: eso cambia la apariencia de caja, catálogo y equipo a la vez.
- **Componentes base** en `src/components/ui/` (Keypad, PinDots, ProductTile, TableTile, íconos SVG y `classes.ts` con las clases compartidas) con página de muestra `/dev/ui` (solo desarrollo).
- Caja: chips de categoría y mosaicos con foto; dashboard en mosaicos; `ThemeToggle` con íconos; regla global de 44 px en controles de formulario y botones.

## Verificado (mediciones por JavaScript en el navegador del panel)
| Pantalla / grupo | 375 px sin desborde | Claro y oscuro | Controles >= 44 px |
|---|---|---|---|
| `/dev/ui` | sí | sí | sí |
| `/caja` (mesas, abrir turno) | sí | no medido en oscuro | sí |
| `/caja/cuenta/[id]` + configurador | sí; también medido a 768, 512 y 320 px | no | sí (≥ 44 px a 768/512/320) |
| `/dashboard`, `/catalog/*` (10), `/settings/*` (3), `/staff` | sí | sí | sí (tras el arreglo) |
| `/equipo/*` (6), `/caja/turno`, `/caja/ventas` | sí | sí | sí |

Suite completa en base limpia (tras el pulido con agentes, segunda ronda): 96 archivos, 3163 pruebas pasan, 108 omitidas; lint, tipos y build limpios. Comprobado a mano en el navegador: PIN con puntos (entra a caja), selector de productos con fotos de 140x105, cobro a 1100 px en dos columnas con un solo teclado, propina con teclado ($5.50) y recibido $100 sobre $70 + $5.50, cambio $24.50 correcto, sin desborde a 375 px.

## NO probado / pendiente
- Capturas de `/login`, `/caja/unlock`, `/checador`, cobro (`/caja/cuenta/[id]/cobrar`), recibo y diálogos de PIN en claro/oscuro: solo cubiertos por la migración de tokens, sin revisión visual.
- 768 px, 512 px (≈ zoom 200 % en tableta) y 320 px (≈ zoom 200 % en teléfono): medidos solo en la cuenta, sin desborde ni controles bajo 44 px; las demás pantallas no. Foco con teclado: regla global de `outline` y trampa de foco compartida en los diálogos (Escape durante la verificación y pérdidas de foco corregidos), no recorrida pantalla por pantalla.
- **Teclado numérico en el cobro (tarea 6): hecho para "Recibido" en efectivo** (billetes rápidos + `Keypad`; la regla pura `nextText` hace que la primera tecla reemplace el valor puesto por la pantalla, con "borrar" quitando solo el último carácter; tras un billete rápido vuelve a reemplazar; con teclado físico el primer carácter nuevo tampoco se concatena; la tecla "." y el grupo de teclas tienen nombre accesible). **Pendiente:** propina e importe por monto siguen con teclado nativo; el valor que llega a la acción es el mismo (prueba `parseAmountText`). Cobro de prueba: recibido $100 sobre $35 dio cambio $65.00.
- **Componentes base:** un solo sistema, sin código muerto. `ProductTile` se usa en el selector de productos de la cuenta y `TableTile` (botón o enlace, con `aria-label`/`aria-busy`/`disabled`) en el tablero de caja; además se usan `Keypad`, `PinDots`, los íconos y las clases de `classes.ts`. Se borraron por no tener uso real Button, Card, Field, Notice, Badge, Segmented, Modal, Tabs, PageShell y `roving.ts` (y sus pruebas): las clases compartidas ya cumplen su función. Tampoco hay radios unificados (quedan `rounded`/`rounded-md` fuera de la escala) y las pantallas PIN, login y cobro siguen en una columna sin la maqueta. **Cuenta:** ya tiene dos columnas desde 768 px y un pie pegado al borde inferior con Guardar (secundario) y Cobrar (primario, más ancho desde `sm`, 56 px); el cobro tiene Confirmar de 64 px; en teléfono la pestaña "Cuenta (n) · total" queda pegada arriba mientras se eligen productos (el total ya se ve en las líneas).
- Botón de cocina: ocupa el lugar de "Guardar" de la maqueta y conserva el texto "Enviar a cocina" (decisión de Luis, 2026-11-17).
- Fotos reales de producto (ya salen en el catálogo del script de Mary); logo/slogan: bloque de Personalización.

## Revisión independiente (Opus) — corregido
Colisiones de la cascada de Tailwind (ganan las utilidades que van después en el CSS): opción de descuento elegida ilegible, borde de aviso/alerta y de línea pendiente perdidos, monto inválido sin rojo, insignia de reembolso en verde, regla global de 44 px fuera de `@layer base` (recortaba teclas de 56 px y mesas), bordes de controles bajo 3:1 (nuevo token `--line-strong`), mesa ocupada igual que por cobrar. Después: trampa de foco en los diálogos (`useDialogFocus`; el Modal y Tabs/Segmented genéricos se eliminaron por no usarse). Las clases `min-h-11` duplicadas se quitaron después (rama piloto).

## Segunda pasada (misma rama)
- Escaneo de contraste por JavaScript (texto vs fondo efectivo, incluida opacidad) en 24 rutas, 375 px, claro y oscuro: **sin fallos** (solo salen puntos decorativos aria-hidden y un botón desactivado en `/checador`, exentos). Una ruta de caja se bloquea sola a los 2 minutos: el barrido oscuro se repitió tras desbloquear. Recibo y cobro revisados en oscuro a ojo. Los diálogos de PIN de gerente y de reembolso siguen sin captura propia.

## Cobro como la maqueta (rama cobro-maqueta)
- Filas compactas por pago, + Efectivo/Terminal/Transferencia, chips de propina con monto y botón "Cobrar $X". Suite 97 archivos, 3174 pruebas pasan, 108 omitidas; tipos y lint limpios.
- Navegador: cobro dividido $60 efectivo + $45 terminal registrado (folio 4); a 320 px con dos pagos sin desborde ni controles bajo 44 px; diálogo de reembolso a 320 px sin desborde, con foco dentro. Shift+Tab hacia una fila anterior caía en su primer campo: corregido en la rama piloto (la fila compacta se abre en su último campo si se llega hacia atrás con teclado). Las clases `min-h-11` duplicadas también se quitaron.
