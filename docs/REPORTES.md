# Reportes de ventas

Pantalla `/reportes` y descargas CSV para contabilidad. Solo para **cuentas con correo** (dueño y gerentes) con el permiso `reports.view`.
Diseño: `docs/superpowers/specs/2026-11-19-reportes-de-ventas-design.md`. Recorrido y hallazgos corregidos: `docs/RECORRIDO_REPORTES.md`.

## Definiciones (las mismas en pantalla, CSV y cortes de caja)

- **Fecha de la venta:** `closed_at` de la cuenta cobrada, en la **zona horaria de la sucursal** (`branches.timezone`), nunca la del equipo.
  Una venta a las 23:59 es del día de la venta y la de las 00:01 es del siguiente. En zonas donde el reloj salta de 00:00 a 01:00
  (Santiago, La Habana) el día empieza en el primer instante que existe (la 01:00): no se cuela una hora del día anterior.
- **Reembolsos:** se restan en el día en que se hicieron (`refunds.created_at`), no en el de la venta original ("devoluciones del periodo").
- **Ventas netas** = lo cobrado de cuentas cerradas (ya con descuentos) - reembolsos del periodo, **sin propinas**.
  Las **propinas** y el **IVA incluido** se muestran aparte (los precios ya llevan IVA). Las cuentas canceladas y las líneas anuladas no cuentan.
  Una cuenta en 0 sin pagos (cortesía) cuenta como cuenta, con importe 0.
- **Por forma de pago:** pagos (monto sin propina) menos reembolsos por la misma forma; propinas aparte. Un reembolso hecho por otra forma de pago
  que la del cobro (p. ej. venta con terminal, reembolso en efectivo) deja el neto de esa forma en negativo; la suma de las tres sigue siendo el neto del resumen.
- **Por producto y categoría:** líneas activas de cuentas cerradas del periodo (cantidad e importe), **antes de reembolsos**: los reembolsos se descuentan
  por monto, no por producto (la pantalla lo dice en ambos bloques). La categoría es la **actual** del producto: si se cambia de categoría, sus ventas
  pasadas aparecen en la nueva.
- **Por empleado:** quien abrió la cuenta y quien la cobró, por separado; con la Etapa 2 de clientes (0059), "Canjes: N · $X" de quien **canjeó**
  el premio (cuenta aunque no haya cobrado; solo canjes con importe > 0 de ventas cobradas del periodo).
- **Descuentos:** el resumen separa promociones, **recompensas** (canjes de sellos, `rewards_cents`/`rewards_count`) y descuento manual; las tres suman
  el descuento total.
- **Periodos:** semana de lunes a domingo, mes calendario o rango libre de hasta 366 días. Un día sin ventas vale 0 (la gráfica no se salta días).
- **Comparación:** contra la semana pasada, el mes pasado o los mismos días justo antes. **Periodo en curso** (la semana o el mes que contiene
  el instante actual): se compara contra el **mismo tramo** del periodo anterior, de su inicio a `inicio + (ahora - inicio del actual)`, sin pasar
  de su fin. La pantalla lo rotula ("Comparado con el mismo tramo de la semana anterior / del mes anterior") y el "Antes:" de cada tarjeta es el de
  ese tramo. La barra de periodo sigue mostrando el periodo anterior completo.
- **Un solo reloj por petición:** la pantalla fija `ahora` una vez y TODAS sus lecturas (resumen, días, formas de pago, productos, categorías, empleados,
  cortes) usan el mismo límite `min(fin del periodo, ahora)`; el CSV hace lo mismo. Así las cifras de la misma pantalla cuadran entre sí.
  En la semana o el mes en curso la gráfica y el CSV por día llegan hasta hoy.
- **Gráfica:** día por día hasta 62 días (sin separación entre barras con más de 31), por semana de lunes a domingo hasta 186 días y por mes más allá,
  con título y nota que lo dicen. Nunca hay desplazamiento horizontal a 320 px.
- **Cortes de turno:** lo que `close_shift` dejó guardado (esperado, contado y diferencia por forma de pago). Las cifras cuadran con ellos
  (la prueba `tests/db/sales_reports.test.ts` concilia ventas por forma de pago contra los cortes del mismo periodo).
- Los importes viajan siempre en **centavos enteros**; solo se muestran o exportan con dos decimales.

## Términos

- Forma de pago con tarjeta: **"Terminal"** en español y **"Card"** en inglés, igual en pantalla y en CSV ("Pagado con terminal" / "Paid by card").
- Título del periodo: "16–22 de nov de 2026" y "Noviembre de 2026" (solo la primera letra en mayúscula; nunca `capitalize`).

## Permisos (regla única en base y aplicación)

- Ve reportes quien tiene **sesión de correo** (no una cuenta interna de empleado `@staff.invalid`, la que entra con PIN) **y** `reports.view`
  en el negocio. `/reportes` (lista de negocios con `reportOrgIdsFor`) y `/reportes/export` (`reportsCtxFrom`) usan ese mismo criterio.
- La base lo impone otra vez (0049): `sales_report` y `sales_orders_page` responden `forbidden` a una cuenta interna aunque tenga el permiso.
- `reports.view` **no se puede dar** a cajero, mesero ni cocina: un disparador en `role_permissions` lo rechaza (42501), `setRolePermission`
  responde `not_allowed` y la pantalla de permisos deja esas casillas deshabilitadas con la explicación. Dueño y gerente lo tienen por omisión.
- Nombre en la pantalla de permisos: "Ver reportes de ventas" / "View sales reports".

## Descargas CSV

Cinco botones al final de `/reportes`, con el **mismo periodo** que se está viendo. También se pueden pedir a mano:

```
/reportes/export?kind=ordenes|dias|productos|pagos|reembolsos&p=week|month|custom&d=YYYY-MM-DD&from=&to=&org=&branch=&lang=es|en
```

- Mismo criterio de acceso que la pantalla; sin sesión responde 401, sin permiso 403, parámetros malos 400, siempre sin datos.
- El archivo es UTF-8 con BOM (Excel muestra bien acentos y "ñ"), renglones CRLF, importes con dos decimales y fechas locales ISO
  (`2026-11-04T14:00:00`, hora de la sucursal). En reembolsos, el **cobro original también va en hora local** ("Cobro original (local)"; 0050).
- Protección de celdas: un texto que empieza con `=`, `+`, `-`, `@`, tabulador o retorno (también después de espacios, " =1+1") sale con apóstrofo
  delante. El texto que escribe una persona (mesa, cliente, nombres, motivo, producto, categoría) y que Excel volvería fecha o número
  ("1-2", "3/4", "12:30", "007", "1E5") también lleva apóstrofo. Los importes y los folios siguen siendo números.
- Nombre: `ventas-<tipo>-<desde>-<hasta>.csv`. Sin caché (`Cache-Control: no-store`).
- Tope: 50,000 cuentas por archivo y 366 días. Si se corta, la cabecera `X-Truncated: 1` lo indica y la **primera línea** del archivo es el aviso;
  la pantalla avisa antes, junto a los botones, cuando el periodo tiene más cuentas que el tope.

### Cómo usa cada CSV contabilidad

| Archivo | Para qué sirve |
| --- | --- |
| `ventas-ordenes-...` | Una fila por cuenta cobrada: folio, hora local, mesa o para llevar, quién abrió y cobró, bruto, promociones, recompensas (canjes de sellos), descuento manual, descuento total, venta sin propina, IVA incluido, subtotal, propina, cuánto se pagó en efectivo, terminal y transferencia, y lo reembolsado de esa cuenta. Es el detalle para conciliar contra recibos y para facturar. |
| `ventas-dias-...` | Una fila por día del periodo (también los días en 0): cuentas, ventas, IVA, descuentos, propinas, reembolsos y ventas netas. Es el cierre diario del mes. |
| `ventas-productos-...` | Qué se vendió: cantidad, importe bruto, descuentos, neto e IVA por producto y categoría (antes de reembolsos). |
| `ventas-pagos-...` | Por efectivo, terminal y transferencia: ventas, propinas, reembolsos y total movido. Se concilia con el estado de cuenta de la terminal y con el efectivo contado en los cortes. |
| `ventas-reembolsos-...` | Cada reembolso con su fecha local, forma de pago, importe, propina, IVA, motivo, quién lo hizo, quién lo autorizó y la hora local del cobro original. |

Sugerencia de uso mensual: bajar `dias` y `pagos` del mes, comparar la suma de `Ventas netas` con la de `pagos` (deben coincidir) y con los cortes de turno
en pantalla; el detalle `ordenes` queda de respaldo.

## Datos de demostración (solo local, nunca en producción)

```
npm run seed:marykekas          # una vez: negocio, catálogo, mesas y empleados de prueba
npm run seed:demo-ventas        # 6 semanas hasta ayer
npm run seed:demo-ventas -- 2   # opcional: otro número de semanas (1 a 26)
```

- Se niega a correr si `NEXT_PUBLIC_SUPABASE_URL` no apunta a `127.0.0.1`/`localhost`, o si `SUPABASE_DB_URL` no es local: la URL de Postgres se lee
  con `pg-connection-string` y se rechaza cualquier `?host=` o `?hostaddr=` (cambiarían el servidor real aunque la URL diga 127.0.0.1).
- Usa las funciones reales de la base (abrir turno, cuenta, agregar producto con guisado y complementos, descuento, `pay_order` en efectivo, terminal,
  transferencia y pago dividido con propina, cancelar, reembolsar -del mismo día o de un día anterior-, movimientos de efectivo y `close_shift`
  con alguna diferencia pequeña en el efectivo). Un turno por día, de 9:00 a 22:00; más ventas en fin de semana y un poco de crecimiento semana a semana.
  Un reembolso de una venta del mismo día cae al menos 5 minutos después de su cobro (hasta las 21:45).
- Las horas se fijan después con el rol dueño de la base, dentro de una transacción con los disparadores apagados solo en ella
  (mismo método que `tests/db/sales_reports.test.ts`).
- **Idempotente por marca:** cada turno lleva la nota `demo-ventas:YYYY-MM-DD`, que se pone **al final**, en la misma transacción que fija las horas;
  los días con marca no se regeneran. Si un día falla a medias, su turno se cierra con la nota `demo-ventas-fallido:YYYY-MM-DD` (no queda turno
  abierto), el día no queda marcado y la siguiente corrida lo rehace; el error lo explica y las corridas siguientes avisan. Las ventas parciales de ese
  día quedan con la hora real: para empezar de cero, `npx supabase db reset` y volver a sembrar.
- Si hay un turno abierto en la sucursal, el script se detiene sin tocar nada: ciérralo antes.
- Las cuentas las abren y cobran el dueño y el gerente de prueba (`scripts/seed/seed.env.example`).
