# Panel y reportes de ventas (semana y mes) — diseño

Fecha: 2026-11-19 · Rama `reportes` (cortada de `main`) · Estado: pendiente de aprobación de Luis.

## Intención
Luis pidió adelantar a esta primera fase el punto 6 de la Fase 2 ("Panel y reportes"): el dueño necesita **controlar lo vendido en la
semana y en el mes**, para dos usos: **visualización** (ver cómo va el negocio de un vistazo, con gráficas) y **contabilidad**
(cortes exactos y exportables). Los datos ya existen (cuentas cobradas, pagos, propinas, descuentos, IVA, reembolsos, turnos);
los reportes solo los leen.

## Metas
- Pantalla `/reportes` para dueño y gerente, con periodo **semana** (lunes a domingo), **mes** (calendario) o rango libre (≤ 366
  días), siempre en la zona horaria de la sucursal (`branches.timezone`, hoy `America/Cancun`), con **comparación** contra el
  periodo anterior equivalente (semana pasada, mes pasado).
- **Resumen:** ventas netas, IVA, propinas, descuentos, reembolsos, número de cuentas, ticket promedio.
- **Gráfica por día** (barras) y desgloses: por **forma de pago**, por **producto** (más vendidos: cantidad e importe), por
  **categoría**, por **empleado** (quién abrió/cobró), mesa vs. para llevar.
- **Cortes de caja del periodo:** lista de turnos cerrados con esperado, contado y diferencia por forma de pago (lo que ya guarda
  `close_shift`), para contabilidad.
- **Exportar a CSV** (abre bien en Excel): ventas por cuenta, resumen por día, por producto, pagos y reembolsos.
- Las cifras **cuadran** con los cortes de caja y con los recibos (prueba de conciliación).

## No metas / antimetas
- Fuera de alcance (Fase 2 posterior): inventario, costos y margen por platillo, reporte de factura global/CFDI, reportes por hora
  o mapas de calor, varias sucursales consolidadas, tiempo real.
- Antimeta: números que no cuadran con la caja, o que cambian según el equipo que consulta (siempre zona horaria de la sucursal).
- Antimeta: que un cajero, mesero o cocinero vea reportes.

## Definiciones (decisiones mías para revisar)
- **Fecha de la venta:** `orders.closed_at` (cuenta cobrada) en la zona de la sucursal. **Reembolsos** se restan en el día en que se
  hicieron (`refunds.created_at`), no en el de la venta original (convención contable de "devoluciones del periodo").
- **Ventas netas** = total cobrado de cuentas cerradas − descuentos ya aplicados en el total − reembolsos del periodo, **sin
  propinas**. **IVA incluido** se muestra aparte (los precios ya lo incluyen). **Propinas** se muestran aparte y no cuentan como
  venta. Cuentas canceladas no cuentan.
- **Por forma de pago:** pagos (monto sin propina) menos reembolsos por la misma forma; propinas aparte.
- **Por producto/categoría:** líneas activas de cuentas cerradas del periodo (cantidad y `line_total`); las anuladas no cuentan.
- **Por empleado:** quien abrió la cuenta y quien la cobró (dos columnas), con totales.
- **Semana:** lunes a domingo; el mes, calendario. Sin ventas en un día = 0 (la gráfica no omite días).

## Restricciones y seguridad
- Permiso nuevo `reports.view` para dueño y gerente (ya conectados al esquema de permisos y roles de `0006`/`0041`); cocina,
  cajero y mesero no.
- Todo el cálculo en funciones SQL `security definer` (`search_path = ''`, grants mínimos, valida negocio y sucursal), devolviendo
  `jsonb`; la app no ejecuta consultas sueltas sobre tablas. Índices por `(org_id, branch_id, closed_at)` y `(org_id, created_at)`.
- CSV: UTF-8 con BOM, comas, importes con 2 decimales y fecha ISO local; **protección contra inyección de fórmulas** (celdas que
  empiezan con `=`, `+`, `-`, `@` se prefijan con apóstrofo); descarga solo con sesión y permiso; límite de filas y de rango.
- Estilo D, 44 px, es/en, tablet y celular; gráficas con CSS/SVG propio (sin dependencias nuevas), accesibles (valores en texto,
  no solo color).

## Enfoques considerados
1. **Funciones SQL de agregación + pantalla y CSV que las leen — elegido.** Cálculo en la base (rápido, único punto de verdad,
   cuadra con los cortes).
2. Agregar en TypeScript leyendo todas las filas — descartado: lento con meses de ventas y puede divergir de la base.
3. Tablas de resumen precalculadas — descartado por ahora: más piezas que mantener; las agregaciones directas bastan para el
   volumen de un restaurante.

## Pruebas exigidas
- Fronteras de semana/mes y cambios de día en zona `America/Cancun` (venta a las 23:59 y a las 00:01); periodo anterior.
- **Conciliación:** suma de ventas por forma de pago del periodo = suma de los cortes de turno del mismo periodo (ventas y reembolsos).
- Descuentos, promociones, propina, cuentas canceladas, líneas anuladas y reembolsos parciales/totales en otro día.
- Aislamiento: otro negocio y cajero/mesero/cocina no ven nada; sucursal ajena rechazada.
- CSV: escape de comas, comillas y saltos de línea; inyección de fórmulas; BOM; límites.
- Datos de demostración locales (script solo para desarrollo) que generan varias semanas de ventas para ver las gráficas.

## Para el constructor
Decidir la forma exacta de las funciones (una por sección o una con `p_kind`), la paginación de la lista de cuentas para CSV,
y el diseño de las gráficas. Base y conciliación con modelo de mayor capacidad; pantallas y CSV con Sonnet.
