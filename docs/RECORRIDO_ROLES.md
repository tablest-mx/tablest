# Recorrido por roles (validación previa al piloto)

Fecha: 2026-11-19 · Entorno local con el negocio de prueba "Mary Kekas (prueba)" y 3 semanas de ventas de demostración · Navegador del panel (375 px, claro/oscuro) · `main` en d1f1f72+.

## Resultado
| Rol | Qué se recorrió | Resultado |
|---|---|---|
| Dueño | 24 pantallas (tablero, catálogo, equipo, ajustes, dispositivos, cocina, reportes) a 375 px en claro y oscuro | Sin errores, desbordes ni contraste; `/equipo` redirige a `/equipo/presentes` (esperado). Los botones de elegir archivo de 20 px se corrigieron a 44 px. |
| Cajero (PIN 1111) | Rutas permitidas (`/caja`, turno, ventas) y prohibidas (tablero, catálogo, equipo, reportes, dispositivos, ajustes, cocina); abrir turno, Mesa 1 con producto de opciones (Quesarina + Quesillo) y bebida, enviar a cocina, cobro dividido ($40 efectivo + $35 terminal con el teclado propio), recibo, pre-corte y confirmación de corte | Todo correcto. Las pantallas prohibidas muestran solo el aviso de falta de permiso (sin datos); `/reportes` y `/cocina` redirigen a `/caja`. Pre-corte: efectivo esperado $540 (fondo $500 + $40), terminal $35; corte sin diferencias. No se cerró el turno (para seguir probando). |
| Mesero (PIN 2222) | Entrar, abrir Mesa 2, agregar y enviar a cocina; URL de cobro; URL de turno | Sin botón de cobrar ni enlaces de turno/ventas; `/cobrar` por URL responde "No tienes permiso para cobrar…". **Observación:** por URL puede ver `/caja/turno` en solo lectura (fondo inicial y movimientos de efectivo), sin acciones ni totales de venta. |
| Cocina (PIN 3333) | Entrar (va a `/cocina`), ver 2 tarjetas ordenadas por antigüedad, Empezar y Lista, Deshacer, 375 px claro y oscuro | Correcto; botones de 64 px; sin errores de contraste ni desborde. El mesero ve el estado "Lista" en la cuenta de la Mesa 2. |

## Notas
- Para probar sin impresora se puso la modalidad de cocina en Tablet (`kitchen_settings.mode = 'screen'`) en la base local; en modalidad Impresora el envío abre el diálogo de impresión del navegador (en la caja real se usa `--kiosk-printing`, ver `docs/IMPRESION_CAJA.md`).
- No verificado: reembolso con PIN de gerente en este recorrido (cubierto por pruebas y recorridos anteriores), impresora y cámara reales, tablet de cocina real, Excel con los CSV.

## Pendiente de decisión
- ¿El mesero debe ver el fondo inicial y los movimientos de efectivo en `/caja/turno`? Hoy es lectura sin acciones; si no se quiere, ocultar para `waiter`.
