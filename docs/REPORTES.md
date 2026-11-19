# Reportes de ventas

Pantalla `/reportes` (dueño y gerente con correo y el permiso `reports.view`) y descargas CSV para contabilidad.
Diseño: `docs/superpowers/specs/2026-11-19-reportes-de-ventas-design.md`.

## Definiciones (las mismas en pantalla, CSV y cortes de caja)

- **Fecha de la venta:** `closed_at` de la cuenta cobrada, en la **zona horaria de la sucursal** (`branches.timezone`), nunca la del equipo.
  Una venta a las 23:59 es del día de la venta y la de las 00:01 es del siguiente.
- **Reembolsos:** se restan en el día en que se hicieron (`refunds.created_at`), no en el de la venta original ("devoluciones del periodo").
- **Ventas netas** = lo cobrado de cuentas cerradas (ya con descuentos) - reembolsos del periodo, **sin propinas**.
  Las **propinas** y el **IVA incluido** se muestran aparte (los precios ya llevan IVA). Las cuentas canceladas y las líneas anuladas no cuentan.
- **Por forma de pago:** pagos (monto sin propina) menos reembolsos por la misma forma; propinas aparte.
- **Por producto y categoría:** líneas activas de cuentas cerradas del periodo (cantidad e importe).
- **Por empleado:** quien abrió la cuenta y quien la cobró, por separado.
- **Periodos:** semana de lunes a domingo, mes calendario o rango libre de hasta 366 días. Un día sin ventas vale 0 (la gráfica no se salta días).
  La comparación es contra la semana pasada, el mes pasado o los mismos días justo antes.
- **Cortes de turno:** lo que `close_shift` dejó guardado (esperado, contado y diferencia por forma de pago). Las cifras cuadran con ellos
  (la prueba `tests/db/sales_reports.test.ts` concilia ventas por forma de pago contra los cortes del mismo periodo).
- Los importes viajan siempre en **centavos enteros**; solo se muestran o exportan con dos decimales.

## Descargas CSV

Cinco botones al final de `/reportes`, con el **mismo periodo** que se está viendo. También se pueden pedir a mano:

```
/reportes/export?kind=ordenes|dias|productos|pagos|reembolsos&p=week|month|custom&d=YYYY-MM-DD&from=&to=&org=&branch=&lang=es|en
```

- Exige sesión de dueño o gerente con correo y `reports.view`; sin sesión responde 401, sin permiso 403, parámetros malos 400, siempre sin datos.
- El archivo es UTF-8 con BOM (Excel muestra bien acentos y "ñ"), renglones CRLF, importes con dos decimales y fechas locales ISO
  (`2026-11-04T14:00:00`, hora de la sucursal). Los textos que empiezan con `=`, `+`, `-` o `@` salen con apóstrofo delante
  (protección contra inyección de fórmulas).
- Nombre: `ventas-<tipo>-<desde>-<hasta>.csv`. Sin caché (`Cache-Control: no-store`).
- Tope: 50,000 cuentas por archivo y 366 días. Si se corta, la cabecera `X-Truncated: 1` lo indica y el archivo termina con un renglón
  de aviso; hay que acortar el periodo.

### Cómo usa cada CSV contabilidad

| Archivo | Para qué sirve |
| --- | --- |
| `ventas-ordenes-...` | Una fila por cuenta cobrada: folio, hora local, mesa o para llevar, quién abrió y cobró, bruto, promociones, descuentos, venta sin propina, IVA incluido, subtotal, propina, cuánto se pagó en efectivo, tarjeta y transferencia, y lo reembolsado de esa cuenta. Es el detalle para conciliar contra recibos y para facturar. |
| `ventas-dias-...` | Una fila por día del periodo (también los días en 0): cuentas, ventas, IVA, descuentos, propinas, reembolsos y ventas netas. Es el cierre diario del mes. |
| `ventas-productos-...` | Qué se vendió: cantidad, importe bruto, descuentos, neto e IVA por producto y categoría. |
| `ventas-pagos-...` | Por efectivo, tarjeta y transferencia: ventas, propinas, reembolsos y total movido. Se concilia con el estado de cuenta de la terminal y con el efectivo contado en los cortes. |
| `ventas-reembolsos-...` | Cada reembolso con su fecha, forma de pago, importe, propina, IVA, motivo, quién lo hizo y quién lo autorizó. |

Sugerencia de uso mensual: bajar `dias` y `pagos` del mes, comparar la suma de `Ventas netas` con la de `pagos` (deben coincidir) y con los cortes de turno
en pantalla; el detalle `ordenes` queda de respaldo.

## Datos de demostración (solo local, nunca en producción)

```
npm run seed:marykekas          # una vez: negocio, catálogo, mesas y empleados de prueba
npm run seed:demo-ventas        # 6 semanas hasta ayer
npm run seed:demo-ventas -- 2   # opcional: otro número de semanas (1 a 26)
```

- Se niega a correr si `NEXT_PUBLIC_SUPABASE_URL` o `SUPABASE_DB_URL` no apuntan a `127.0.0.1` o `localhost`.
- Usa las funciones reales de la base (abrir turno, cuenta, agregar producto con guisado y complementos, descuento, `pay_order` en efectivo, tarjeta,
  transferencia y pago dividido con propina, cancelar, reembolsar -del mismo día o de un día anterior-, movimientos de efectivo y `close_shift`
  con alguna diferencia pequeña en el efectivo). Un turno por día, de 9:00 a 22:00; más ventas en fin de semana y un poco de crecimiento semana a semana.
- Las horas se fijan después con el rol dueño de la base, dentro de una transacción con los disparadores apagados solo en ella
  (mismo método que `tests/db/sales_reports.test.ts`).
- **Idempotente por marca:** cada turno cerrado lleva la nota `demo-ventas:YYYY-MM-DD`; los días con marca no se regeneran. Para empezar de cero:
  `npx supabase db reset` y volver a sembrar.
- Si hay un turno abierto en la sucursal, el script se detiene sin tocar nada: ciérralo antes.
- Las cuentas las abren y cobran el dueño y el gerente de prueba (`scripts/seed/seed.env.example`).
