# Recorrido manual del Bloque 3A (cuentas y turnos)

Fecha: 2026-11-12. Rama `bloque-3a`. App local (`npm run dev`) contra Supabase local, en el navegador integrado, con el dueño de prueba de Mary Kekas (valores de `scripts/seed/seed.env.example`) y las mesas del script de datos. Se crearon un cajero ("Cajero Uno", PIN 1111), un mesero ("Mesero Uno", PIN 2222), el PIN de autorización del dueño (123456) y un negocio "Negocio de prueba 3A". Al final se hizo `supabase db reset` y se volvió a correr el seed: no queda ningún dato de la prueba (0 cuentas, 0 turnos, 1 negocio, 7 mesas).

Método: texto y árbol de accesibilidad de cada pantalla, clics y campos con las herramientas del navegador. El tema oscuro es el predeterminado del sistema del navegador (todas las capturas salieron oscuras); el tema claro no se revisó.

## Resultado

| # | Prueba | Resultado | Qué se vio |
|---|--------|-----------|------------|
| 1 | Vincular la caja y entrar con PIN de cajero | PASS | "Vincular y cerrar mi sesión" lleva a "¿Quién atiende?" con Cajero Uno y Mesero Uno; PIN 1111 entra a /caja ("Atiende: Cajero Uno"). |
| 2 | Abrir turno con fondo | PASS | Fondo $500.00; aparecen las 7 mesas libres y "Nueva cuenta para llevar". |
| 3 | Mesa 1: quesadilla verde con extra y crema ($58.00), pambazo y una bebida | PASS | Quesadilla (Quesillo + extra Espinacas + Crema) = $58.00, IVA incluido $8.00; Pambazo negra $75.00; Refrescos Coca $35.00; total $168.00 tras anular. |
| 4 | Enviar a cocina (ronda 1); agregar y enviar ronda 2 | PASS | "Enviado a cocina: ronda 1" y "ronda 2"; las líneas quedan agrupadas por ronda, con "Anular". |
| 5 | Anular línea enviada como cajero sin `sale.cancel` con PIN de gerente | PASS | Pide motivo y abre "Autorización de gerente" mostrando la línea, el importe, la mesa y el motivo; con el PIN del dueño la línea queda "Anulada · Motivo: ..." y el total baja a $168.00. También se pidió el PIN al cancelar la cuenta de Mesa 1 con líneas enviadas. Ver observación A. |
| 6 | Cuenta para llevar con nombre | PASS | "Para llevar 1 · Rodrigo"; se cancela sin PIN estando vacía ("Cancelada", solo consulta, con motivo). |
| 7 | Dos pestañas editando la misma cuenta | PASS (con nota) | Con el sondeo detenido en la pestaña A y un cambio hecho en la B, "Quitar" en A mostró "La cuenta cambió en otro dispositivo. Ya la actualizamos: revisa y vuelve a intentarlo." con "Entendido", recargó 4 líneas y no quitó nada. Con el sondeo activo la pestaña se refresca sola antes y no hay conflicto. |
| 8 | Cerrar turno con cuenta abierta (rechazo); cancelar/atender y cerrar | PASS | Con 2 cuentas abiertas: "Hay cuentas abiertas: cancélalas o cóbralas antes de cerrar el turno." con enlace "Ver cuentas abiertas". Tras cancelarlas, el cierre funcionó. |
| 9 | Corte con diferencia | PASS | Fondo $500 + entrada $100 ("Cambio de sencillo", aparece con hora local) = esperado $600.00; contado $590.00 → "Faltan $10.00." (con confirmación previa). |
| 10 | Mesero | PASS | Mesero Uno abre Mesa 2, agrega y envía a cocina; anular una línea enviada le pide PIN de gerente; /caja/turno es de solo lectura ("Solo un cajero, gerente o dueño puede abrir el turno, registrar movimientos y hacer el corte."). Cancela una cuenta con todo anulado sin PIN. |
| 11 | Inglés, tema oscuro, 375 px y 768 px en `/caja`, cuenta y turno | PASS (con límites) | Inglés: las tres pantallas sin claves crudas ("Cash register", "Order", "Cash shift"; importes "MX$"). Oscuro: activo. 375 px: sin desplazamiento horizontal en las tres; la cuenta usa pestañas "Productos" / "Cuenta (n)" y el configurador cabe. 768 px: sin desplazamiento horizontal en las tres, cuenta en dos columnas. Revisión visual solo de /caja (375), cuenta y configurador (375 y 768); turno y el resto, por medición y texto. |
| 12 | Un negocio nuevo no ve nada de Mary Kekas | PASS | Registro de "Negocio de prueba 3A": catálogo sin productos, "Tables" sin mesas, y la URL de una cuenta de Mary Kekas responde "sesión expirada o sin sucursal vinculada" (no se vio la cuenta). El negocio nuevo no vinculó caja, así que /caja no se probó con datos propios. |

## Hallazgos (ninguno bloqueante; A, B, C, D y F corregidos en la rama `hallazgos-3a`, commit de "fix: hallazgos del recorrido del bloque 3A")

- A. Al fijar el PIN de autorización con los campos en el orden equivocado (contraseña en el campo del PIN), la pantalla no mostró ningún mensaje de error visible; el diálogo del gerente luego dijo "Nadie puede autorizar esto aquí" (con el PIN no guardado). Error mío al llenar, pero falta retroalimentación de fallo en esa pantalla (por confirmar).
  **Corregido.** Causa: el formulario usaba validación nativa (`required`, `pattern`, `maxLength`), así que el navegador frenaba el envío con un globo que no aparece en el árbol de la página y el aviso `role="alert"` nunca llegaba a pintarse. Ahora el formulario es `noValidate`: el servidor valida y su error sale con `role="alert"` (es/en; el de PIN inválido sugiere revisar que no se escribió la contraseña en ese campo). Verificado en el navegador con un PIN "abcdef". Prueba: `tests/auth/own-pin-validation.test.ts`.
- B. El cajero y el mesero ven en el inicio los enlaces "Empleados" (y el mesero ve "Turno de caja" en /caja aunque solo sea lectura). Es el hallazgo D del Bloque 1; sus pantallas niegan el acceso.
  **Corregido.** El inicio muestra "Empleados" solo con `staff.manage` (enlace con el negocio que lo concede) y /caja muestra "Turno de caja" solo con `shift.manage`; las pantallas siguen protegidas igual. Lógica pura en `src/lib/auth/nav-links.ts`, prueba `tests/lib/nav-links.test.ts`. En el navegador solo se vio el dueño (con enlace); cajero y mesero se cubren con la prueba.
- C. En la cuenta, las opciones salen con el grupo "Guisado extra" antes de "Guisado" (orden del catálogo; ya anotado en PRE_PRODUCCION).
  **Corregido.** Causa en la pantalla, no en el catálogo: las opciones de una línea se guardan sin posición y se leen por id (uuid), así que el orden era arbitrario. `sortLineModifiers` las ordena con el menú vigente (grupos obligatorios primero, luego opcionales en el orden del catálogo; opciones retiradas al final). Sin cambios en los datos de Mary Kekas. Prueba en `tests/lib/orders-configurator.test.ts`.
- D. Los botones de opciones del configurador no tienen nombre accesible para el árbol de accesibilidad (aparecen como `button` sin nombre), solo se distinguen por posición.
  **Corregido.** Cada botón lleva `aria-label` con nombre y precio ("Espinacas, +$25.00"; "…, No disponible" si no se puede elegir) y conserva `aria-pressed` y la altura mínima de 44 px. Prueba de `optionAriaLabel`. No se vio en el navegador (requiere vincular caja y abrir turno).
- E. La caja se bloquea sola a los 2 minutos sin actividad: hay que ir rápido en una prueba manual; es el comportamiento esperado.
- F. "Abierto el …" aparece un instante antes de la hora local (se completa tras hidratar).
  **Corregido.** Era el marcador "…" que se pintaba hasta montar. Es el único lugar que formatea fechas (ShiftPanel); ahora el texto y las horas de los movimientos van `invisible` hasta que el navegador monta y formatea en hora local. Sin prueba de componente (no hay jsdom); `formatWhen` ya tiene prueba.

## No probado

- Tema claro; modo claro/oscuro con el selector de la pantalla.
- Cobro y pago dividido (llegan en el 3B).
- Un gerente real (con correo) autorizando: se usó el PIN de autorización del dueño.
- Revisión visual de /caja/turno en 375 y 768 px (solo medición de desbordamiento y texto en inglés).
- Cuenta de Barra y de mesas 4 a 6 (misma ruta que Mesa 1 a 3).
