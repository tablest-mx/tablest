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

## Hallazgos

(ninguno todavía)

## No probado

(se llena al terminar)
