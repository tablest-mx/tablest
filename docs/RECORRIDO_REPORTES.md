# Recorrido: Reportes de ventas

Rama `reportes` (pendiente de fusionar a `main`). Reglas en `docs/REPORTES.md`.

## Qué se hizo

- Permiso `reports.view` y funciones de solo lectura `sales_report` y `sales_orders_page` (0048).
- Pantalla `/reportes`: semana, mes o rango (hasta 366 días) en la zona de la sucursal; resumen con comparación,
  gráfica, formas de pago, en mesa/para llevar, productos, categorías, empleados y cortes de turno.
- Cinco CSV para contabilidad (`/reportes/export`) y datos de demostración (`npm run seed:demo-ventas`).

## Verificado en navegador (orquestador, antes de las correcciones)

- Semana 16–22 nov 2026: 24 cuentas y $3,895.20, que cuadran en 4 desgloses (formas de pago, en mesa/para llevar,
  productos y categorías, empleados).
- CSV descargado con BOM.
- 320 px sin desborde horizontal en semana y en mes.

## Hallazgos de la revisión independiente, corregidos (con pruebas)

1. Periodo en curso comparado contra el anterior completo ("Bajó 73 %"): ahora contra el mismo tramo, rotulado en pantalla.
2. Lecturas en instantes distintos: un solo `to = min(fin, ahora)` por petición en pantalla y CSV.
3. Medianoche local en zonas con salto a las 00:00 (Santiago, La Habana) y título "De Nov De": corregidos.
4. Gráfica desbordada con 366 días: por día hasta 62, por semana hasta 186, por mes después.
5. Productos y categorías sin aclarar que van antes de reembolsos; "Terminal" vs "Tarjeta": nota y un solo término.
6. `reports.view` asignable a puestos con PIN: regla única (cuenta con correo + permiso) en base (0049) y app.
7. CSV: cobro original en UTC (ahora local, 0050), textos tipo fecha y fórmulas con espacios protegidos, aviso de corte
   en la primera línea y en pantalla.
8. Seed: guarda de base local con `?host=`, día no atómico, reembolsos antes de su venta.
9. Pruebas faltantes agregadas (reembolso con otra forma de pago, cambio de categoría, cuenta en 0, PIN directo al RPC, CSV).
10. Botones nativos de elegir archivo de 20 px: ahora 44 px.

Al cierre: 4075 pruebas pasan, 123 omitidas; tipos, lint y build limpios.

## NO verificado

- Los arreglos 1 a 10 en el navegador (solo pruebas automáticas).
- Abrir los CSV en Excel real.
- Impresora (los reportes no se imprimen).
