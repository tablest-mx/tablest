# Recorrido manual del Bloque 3B (cobro, propinas y reembolsos)

Fecha: 2026-11-13. Rama `bloque-3b`. App local (`npm run dev`) contra Supabase local recién reiniciada (`supabase db reset`) y con el script de datos (`npm run seed:marykekas`, dos corridas sin duplicados), en el navegador integrado. Credenciales de `scripts/seed/seed.env.example`: dueño `owner@marykekas.test`; empleados de prueba Cajero Uno (PIN 1111) y Mesero Uno (PIN 2222); Gerente Uno con PIN de autorización 654321 y PIN de autorización del dueño 123456. Antes de empezar se editaron en el Catálogo las dos promociones para incluir hoy (viernes): 3x$100 en quesadillas verdes ({mar, mié, vie}) y 3x2 en pambazos ({mié, jue, vie}).

Método: texto y árbol de accesibilidad de cada pantalla, clics y campos con las herramientas del navegador. Las filas se anotan en cuanto se prueban; PASS solo si se ejecutó y se vio. Los errores se anotan sin corregir en Hallazgos.

## Resultado

| # | Prueba | Resultado | Qué se vio |
|---|--------|-----------|------------|
| 0 | Editar en el Catálogo los días de las dos promociones para incluir hoy | PASS | Ambas guardaron "Cambios guardados."; en la base: {2,3,5} y {3,4,5}. |
| 1 | Vincular la caja, entrar con PIN de Cajero Uno (1111) y abrir turno con fondo de $500.00 | PASS | "¿Quién atiende?" lista a Cajero Uno y Mesero Uno (sembrados); entra a /caja con "Atiende: Cajero Uno"; fondo $500.00 y las 7 mesas libres. |
| 2 | Caso de la spec §0: Mesa 1 con 3 pambazos verdes, 3 quesadillas verdes y 1 jugo ($305.00); las promociones se aplican solas | PASS | Al agregar los pambazos aparece "3x2 en pambazos tradicionales −$50.00" y al agregar las quesadillas "3x$100 en quesadillas sección verde −$20.00" sin tocar nada; total $235.00. |
| 3 | Descuento manual del 10 % como cajero con PIN de gerente (el diálogo muestra importe y motivo) | PASS | "Aplicar descuento" (porcentaje 10, motivo "Cliente frecuente") abre "Autorización de gerente" con "10 % de descuento, sobre $235.00, en Mesa 1", "Motivo: Cliente frecuente" e "Importe que autorizas: $23.50"; el PIN 654321 de Gerente Uno lo aplica; total $211.50 (descuentos −$93.50). |
| 4 | Cliente opcional | PASS | "Rodrigo" se guarda en la cuenta (aparece "Quitar nombre") y sale en el recibo ("Cliente: Rodrigo"). |
| 5 | Cobro en dos partes iguales de $105.75: efectivo con $200.00 y propina $10.00 (cambio $84.25) y terminal con propina $15.00 y referencia; doble clic en "Confirmar cobro" | PASS | Resumen: pagado $211.50, propinas $25.00, cliente paga $236.50, cambio $84.25. Doble clic: "Cobro registrado · Folio 1"; la base tiene un solo conjunto de pagos (2 filas: efectivo 10575/propina 1000/recibido 20000/cambio 8425; tarjeta 10575/propina 1500/AUT-4821). |
| 6 | Recibo de la venta | PASS | /caja/venta/[id]: Folio 1, Cobrada, hora local, Mesa 1, cliente, líneas, promociones, descuento con motivo, bruto $305.00, descuentos −$93.50, subtotal $182.34, IVA $29.16, total $211.50, propinas $25.00, pagos con recibido, cambio y referencia; "Por reembolsar: $211.50 y $25.00 de propina". |
| 7 | Reembolso parcial de $50.00 en efectivo como cajero con PIN de gerente | PASS | "Reembolsar" pide importe, propina, forma y motivo; el diálogo de gerente muestra "Reembolso de la venta 1, importe $50.00, propina $0.00, devolver en Efectivo", el motivo y "Importe que autorizas: $50.00"; con el PIN de Gerente Uno: "Reembolso hecho… Quedan $161.50 y $25.00 de propina"; la venta pasa a "Reembolsada en parte" y lista el reembolso con motivo. /caja/ventas muestra "Folio 1 $211.50 … Reembolsado $50.00". |
| 8 | Cobro en tres partes iguales de $100.00 (efectivo, terminal y transferencia) en una cuenta de $300.00 (4 huaraches) | PASS | Folio 2, "Cobro registrado", propinas $5.00 (puesta en la tercera parte). |
| 9 | Importe con texto inválido ("$10" en la propina) | PASS | El campo muestra "No es un importe válido: usa solo números, p. ej. 120.50.", el resumen "Hay importes que no se entienden: corrígelos antes de cobrar." y "Confirmar cobro" queda deshabilitado (comprobado con `disabled`); al corregir a "5" se habilita. |
| 10 | Pago único en efectivo con propina del 15 % y cambio (3 pambazos sin promoción = $150.00) | PASS | Propina $22.50, recibido $200.00, cambio $27.50; Folio 3. |
| 11 | Recarga a mitad del cobro (borrador recuperado) | PASS | Con 15 % y recibido 200 sin confirmar, al recargar /cobrar vuelve el mismo borrador (propina 22.50, 15 % marcado, recibido 200.00, cambio $27.50). |
| 12 | Quitar una promoción como cajero con PIN de gerente (el diálogo muestra la promoción, el importe y el motivo) | PASS | En Mesa 3 y Mesa 4 (3 pambazos): "Quitar" pide motivo y abre "Autorización de gerente" con "Se quitará esta promoción, 3x2 en pambazos tradicionales, importe $50.00, en Mesa N", el motivo e "Importe que autorizas: $50.00". En Mesa 4 el PIN 654321 de Gerente Uno la quita: total $150.00 y "Esta cuenta no tiene promociones ni descuento". |
| 13 | Diálogo del gerente abierto cuando la cuenta cambia en otro dispositivo (la promoción desaparece) | PASS | Con el diálogo abierto, la promoción se quitó desde otra sesión (función de la base como dueño). A los pocos segundos el diálogo se cierra solo y aparece "La cuenta cambió en otro dispositivo. Ya la actualizamos: revisa y vuelve a intentarlo." con "Entendido"; la cuenta queda en $150.00 sin promoción. Ver observación A. |
| 14 | Dividir por monto: $100.00 en efectivo y $50.00 por transferencia con propina del 10 % ($5.00) en la cuenta de $150.00 | PASS | "Por montos" ofrece "Agregar pago" con el resto ya puesto ($50.00); Folio 4, propina $5.00. |
| 15 | Doble envío / respuesta perdida: la primera llamada de cobro termina en el servidor pero la respuesta se pierde en el navegador (se simuló en la página que `fetch` fallara tras responder el servidor) | PASS | La pantalla terminó en el recibo Folio 4 y la base tiene exactamente 1 cuenta cerrada con 2 pagos (sin duplicado). No se distinguió si fue un reintento automático o el sondeo; el resultado es correcto. |
| 16 | Pre-corte con cobros y reembolso | PASS | 4 ventas · 1 reembolso. Efectivo: fondo $500.00 + ventas $455.75 + propinas $32.50 − reembolsos $50.00 = esperado $938.25. Terminal: ventas $205.75, propinas $15.00, esperado $220.75. Transferencia: ventas $150.00, propinas $10.00, esperado $160.00. Propinas del turno $57.50. Las cifras cuadran con las cuatro ventas hechas. |
| 17 | Lista de cuentas abiertas al cerrar el turno | PASS | Con Mesa 5 abierta ($35.00), "Sí, cerrar turno" no cierra y muestra "Hay cuentas abiertas: atiéndelas o cancélalas antes de cerrar el turno.", "Mesa 5 $35.00" y "Ver cuentas abiertas". Se canceló Mesa 5 (motivo "prueba"). |
| 18 | Texto inválido en el efectivo contado del corte ("$930") | PASS | "Revisar corte" no avanza y muestra por cada campo "Escribe el monto contado en Efectivo, en pesos (de 0 a 1,000,000)."; no aparece la confirmación. |
| 19 | Corte con diferencia por forma de pago, modo `staff` (Servicio 60 %, Cocina 30 %, Caja 10 %) con presentes marcados | PASS | Contado: efectivo $930.00 (faltan $8.25), terminal $220.75 (sin diferencia), transferencia $165.00 (sobran $5.00); la confirmación muestra las tres diferencias y "2 presentes marcados". Al cerrar: Servicio $34.50 (Mesero Uno), Cocina $17.25 ("Sin presentes: sin asignar"), Caja $5.75 (Cajero Uno) = $57.50. Ver observación B. |

## Hallazgos

(ninguno todavía)

## No probado

(se llena al terminar)
