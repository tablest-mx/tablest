# Bitácora — Table St.

- 2026-11-09: Brainstorming de alcance con Luis. Plataforma única multi-negocio; Next.js + Supabase; inventario por recetas; CFDI y reloj checador y propinas incluidos; tres fases (ver PROJECT_CONTEXT.md).
- 2026-11-09: Presentación para Mary Kekas creada (Artifact, láminas con logos de Ing. Wolf y Mary Kekas). Aprobada por el cliente.
- 2026-11-09: Búsqueda de nombre. Revisados en MARCia (IMPI): MesaSoft (conflicto con MESSOFT, registro 1792757, clase 42, vigente hasta 29/05/2027), MesaControl, MesaST, TableST, Table Street (sin marca exacta). Decisión: **Table St.** provisional, a cambiar en el futuro. MesaWolf quedó sin buscar.
- 2026-11-09: Carpeta `TableSt` y repositorio git creados (sin código).
- 2026-11-09: Diseño técnico aprobado por secciones (multi-negocio/RLS, roles y PIN, modelo de datos con promociones automáticas, impresión 80 mm). Especificación escrita en docs/superpowers/specs/2026-11-09-table-st-design.md, pendiente de revisión.
- 2026-11-10: Bloque 1 (base de la plataforma) completado en la rama bloque-1: RLS multi-negocio, registro, acceso con correo y PIN, permisos y autorización de gerente; 511 pruebas pasan; pendientes de despliegue en docs/PRE_PRODUCCION.md.
- 2026-11-11: Bloque 2 (catálogo) construido en la rama bloque-2 y recorrido a mano en el navegador (docs/RECORRIDO_BLOQUE_2.md): categorías, productos con precios por sección, opciones, impuestos, promociones, fotos, script de datos de Mary Kekas; 1194 pruebas pasan, 51 omitidas; pendiente revisión final y hallazgos del recorrido.
- 2026-11-12: Bloque 3A (cuentas y turnos) completo en la rama bloque-3a, pendiente de fusionar a main: mesas, turnos de caja con corte, cuentas con configurador, envío a cocina por rondas, anulaciones con PIN de gerente atado a la línea; recorrido manual en docs/RECORRIDO_BLOQUE_3A.md; pendientes en docs/PRE_PRODUCCION.md.
