# Table St. — contexto del proyecto

> Léeme primero (corto). Detalle y bitácora: `docs/HISTORIAL.md` (búscalo con Grep, no lo leas completo).
> Al terminar cada bloque: actualiza este archivo y añade una línea a la bitácora.

## Qué es
Punto de venta web para restaurantes, tipo Loyverse, **multi-negocio** (una plataforma, cada negocio aislado). Por Ing. Wolf (Luis Gutiérrez Aguilar, https://luisrga.github.io/Ing.Wolf/). Primer cliente: **Mary Kekas** (Cancún; contacto Rodrigo Herrejon; sitio https://marykekas.com/). Se revenderá a bajo costo a otros negocios. Sin mensualidades por módulo.

## Nombre
**Table St.** es nombre **provisional**; se cambiará en el futuro. Mantenerlo en UN solo lugar de configuración (constante + archivos de traducción), nunca fijo en componentes ni en nombres de tablas. Revisado en IMPI: sin marca exacta, pero palabras comunes (marca débil). Descartados: MesaSoft (choca con MESSOFT, clase 42), MesaControl, MesaST, TableST. Candidato preferido para el futuro: MesaWolf (sin buscar aún en IMPI). Antes de vender: revisar dominio e IMPI con el nombre final.

## Stack decidido
Next.js (App Router) + TypeScript + Tailwind; Supabase (PostgreSQL, Auth, RLS). Local primero (app local contra proyecto Supabase de desarrollo); luego publicar en Vercel/Cloudflare con Supabase de producción. Mismo patrón que Car Control (org_id + RLS, es/en, tema claro/oscuro).

## Entorno del cliente
Computadora + impresora térmica USB (modelo pendiente de compartir). Tabletas a futuro. Comanda de cocina y ticket de cliente impresos desde el navegador (80 mm; Chrome modo quiosco para imprimir sin diálogo). La impresión es un módulo separado.

## Alcance acordado
**Fase 1** (operación diaria)
1. Base de la plataforma: registro del negocio, cuentas aisladas (RLS), roles y permisos (dueño, gerente, cajero, mesero), correo para el dueño y PIN para empleados, idiomas y tema.
2. Catálogo: categorías, productos, modificadores (guisado extra, complementos), promociones por día (ej. 3x2 pambazos, 3x$100 quesadillas verdes), impuestos y claves SAT por producto.
3. Caja: mesas y para llevar, cuentas abiertas, envío a cocina, cobro con pago dividido (efectivo con cambio, terminal, transferencia; sin integración bancaria), propinas, descuentos, cancelaciones y reembolsos con permiso, comanda y ticket con folio. La venta lleva campo opcional de cliente (para Fase 3).
4. Turnos de caja (fondo, entradas/salidas, corte con diferencia por forma de pago) y reloj checador.

**Fase 2** (control del negocio)
5. Inventario por recetas e insumos: compras, mermas, ajustes, stock bajo, costo y margen por platillo.
6. Panel y reportes: ventas por periodo, producto, empleado, forma de pago; propinas; impuestos; reporte para factura global.
7. Facturación CFDI: timbrado con PAC, certificados por negocio, factura a solicitud y global (costo por timbre aparte).

**Fase 3** (crecimiento)
8. Clientes y recompensas (puntos o tarjeta de sellos; por teléfono o QR). 9. Multi-sucursal. 10. Modo sin conexión.

## Estado
- Presentación al cliente publicada y **aprobada por Mary Kekas**: https://claude.ai/artifact/F2nJ1iC86qt6prjtLxS8CP (privada; compartir desde el menú Compartir).
- Diseño técnico y especificación aprobados: `docs/superpowers/specs/2026-11-09-table-st-design.md`.
- **Bloque 1 (base de la plataforma) construido, probado y fusionado a `main`** (sin publicar). Al cierre: 515 pruebas pasan, 21 omitidas.
- **Bloque 3A (cuentas y turnos) COMPLETO y fusionado a `main`** (rama `bloque-3a`) (especificación `docs/superpowers/specs/2026-11-11-bloque-3a-cuentas-y-turnos-design.md`, plan `docs/superpowers/plans/2026-11-11-bloque-3a-cuentas-y-turnos.md`). Hecho: base de datos (mesas, turnos, movimientos de efectivo, cuentas, líneas), capa de TypeScript, pantallas de mesas, turno y cuenta, mesas de ejemplo en el script de Mary Kekas y recorrido manual (`docs/RECORRIDO_BLOQUE_3A.md`; lo que no se probó está marcado ahí). Comprobante de gerente atado a lo que vio. Pendientes y diferidos (sondeo en una sola acción, nombre de grupo en la línea, pruebas de componentes, sin Realtime ni pantalla de cocina): `docs/PRE_PRODUCCION.md`. Requisito heredado para multi-sucursal (Fase 3): las funciones de escritura solo reciben el negocio, no la sucursal. Bitácora: `.superpowers/sdd/2026-11-11-bloque-3a-cuentas-y-turnos/progress.md` (local, no versionada).
- **Bloque 2 (catálogo): construido, revisado y fusionado a `main`** (especificación `docs/superpowers/specs/2026-11-10-bloque-2-catalogo-design.md`, plan `docs/superpowers/plans/2026-11-10-bloque-2-catalogo.md`). Hecho: esquema, servicios, pantallas (categorías, impuestos, opciones, productos, promociones), imágenes, script de datos de Mary Kekas y recorrido manual en navegador (`docs/RECORRIDO_BLOQUE_2.md`). Al cierre: 1194 pruebas pasan, 51 omitidas; build y lint limpios. La bitácora detallada (decisiones, menores) está en `.superpowers/sdd/2026-11-10-bloque-2-catalogo/progress.md` (local, no versionada).
- Incluye: esquema multi-negocio con RLS y pruebas de aislamiento; registro del negocio; acceso con correo (dueño/gerente) y PIN (cajero/mesero) atado a la caja; permisos editables y autorización con PIN de gerente.
- Pendientes antes de producción y para el bloque de ventas: `docs/PRE_PRODUCCION.md`.

- **Bloque 3B (cobro) COMPLETO y fusionado a `main`** (rama `bloque-3b`) (spec `docs/superpowers/specs/2026-11-12-bloque-3b-cobro-design.md`, plan `docs/superpowers/plans/2026-11-12-bloque-3b-cobro.md`). Hecho y revisado: tareas 1 a 14 (permiso de cobro, comprobante atado a motivo/importe/versión, descuento manual con tope, promociones automáticas, cobro atómico con folio y pago dividido, reembolsos, corte por forma de pago con reparto de propinas, capa TypeScript, pantallas de propinas, cuenta, cobro, recibo/reembolso/ventas y turno, datos de prueba con cajero, mesero y gerente) y rondas de arreglos. Recorrido manual en `docs/RECORRIDO_BLOQUE_3B.md` (PASS/FAIL/no probado y hallazgos sin corregir). Pendientes de producción del 3B en `docs/PRE_PRODUCCION.md`. Bitácora local: `.superpowers/sdd/2026-11-12-bloque-3b-cobro/progress.md`.

- **Bloque 4 (reloj checador) COMPLETO y fusionado a `main`** (rama `bloque-4`) (spec `docs/superpowers/specs/2026-11-13-bloque-4-reloj-checador-design.md`, plan `docs/superpowers/plans/2026-11-13-bloque-4-reloj-checador.md`). Hecho: migraciones **0034** (personas que checan, PIN de checada, `clock_punch` idempotente, bucket privado `clock-photos`, permisos `clock.view`/`clock.correct`/`clock.export`/`schedule.manage`), **0035** (correcciones con PIN de gerente, borrado de foto, presentes del corte) y **0036** (horarios semanales, reglas de asistencia, `list_present`, `attendance_between`); cálculo de asistencia puro (retardo, horas extra, faltas, turnos que cruzan medianoche y horario de verano); pantallas `/checador` (sin sesión, teclado de PIN y foto opcional) y `/equipo` (presentes, checadas con corrección/anulación/foto, calendario semanal con copiar semana y reglas, resumen, empleados); exportación a CSV (resumen y checadas, con escape de fórmulas y BOM); presentes del corte propuestos desde las checadas; datos de prueba (Ana, PIN de checada 4321, sin cuenta; Cajero Uno, 5111, enlazado; turnos de la semana). Recorrido manual en `docs/RECORRIDO_BLOQUE_4.md` (la cámara real quedó NO PROBADA: pendiente con HTTPS). Pendientes de producción del bloque en `docs/PRE_PRODUCCION.md`. Bitácora local: `.superpowers/sdd/2026-11-13-bloque-4-reloj-checador/`.

- **Bloque 5 (sistema de diseño, estilo D = Loyverse sobrio + Kyte) COMPLETO y fusionado a `main` (2026-11-17)** (spec `docs/superpowers/specs/2026-11-17-bloque-5-sistema-de-diseno-design.md`, plan `docs/superpowers/plans/2026-11-17-bloque-5-sistema-de-diseno.md`, guía `docs/design/GUIA_DISENO.md`, maquetas `docs/design/mockups/estilo-d/`). Hecho: tokens claro/oscuro con prueba de contraste, Inter, migración de colores, componentes base en uso (ProductTile, TableTile, Keypad, PinDots, íconos y `classes.ts`; los genéricos sin uso se borraron), dashboard y caja re-vestidos, 44 px global, teclado numérico único en el cobro para Importe, Propina y Recibido (la primera tecla reemplaza el valor) con cobro en dos columnas desde 1024 px, pantallas de acceso (PIN/login/registro/checador) con tarjeta y puntos, escala de esquinas lg/xl/full con prueba, pie Guardar/Cobrar grande en la cuenta, pestaña "Cuenta" pegada en teléfono, trampa de foco compartida en los diálogos (corregidos), importes con cifras tabulares y texto secundario con tokens. Cobro con filas compactas de pago, botones "+ Efectivo/+ Terminal/+ Transferencia", chips de propina con monto y botón "Cobrar $X" (fusionado a `main`). Sin captura visual propia: diálogo de gerente (solo medido). El botón de cocina se queda como "Enviar a cocina" (decisión de Luis). Detalle en `docs/RECORRIDO_BLOQUE_5.md`. Bitácora local: `.superpowers/sdd/2026-11-17-bloque-5-sistema-de-diseno/progress.md`.

- **Dispositivos (lista, nombre y eliminar) COMPLETO y fusionado a `main` (2026-11-17)** (spec `docs/superpowers/specs/2026-11-17-dispositivos-design.md`, plan `docs/superpowers/plans/2026-11-17-dispositivos.md`). Hecho: tabla `devices` con RLS y guardia (migración **0037**), nombres sin caracteres invisibles ni de dirección (**0038**), cookie de vinculación v2 con el id del equipo y `readDevice` que comprueba el equipo en la base, vincular con nombre ("Caja N"), última vez en uso, pantalla `/dispositivos` con renombrar y eliminar; eliminar un equipo corta su acceso y cierra la sesión de empleado (PIN) abierta en él. **Hay que re-vincular cada equipo una vez** (las cookies v1 ya no valen). Incluye también la guía de prueba de la cámara con HTTPS (`docs/PRUEBA_CAMARA_HTTPS.md`, `npm run dev:https`). Recorrido, límites y lo no verificado en `docs/RECORRIDO_DISPOSITIVOS.md`. Al cierre: 3292 pruebas pasan, 111 omitidas; tipos y lint limpios.

- **Impresión (comanda, cuenta y recibo) construida en la rama `impresion`, PENDIENTE de fusionar a `main` (2026-11-18)** (spec `docs/superpowers/specs/2026-11-17-impresion-design.md`, plan `docs/superpowers/plans/2026-11-17-impresion.md`). Hecho: ajustes por negocio (58/80 mm, encabezado y pie; migraciones **0039** y **0040**, esta última excluye cuentas internas de empleado), `/settings/impresion` con vista previa y ticket de prueba, tickets `/imprimir/*` armados en el navegador, comanda al enviar y al cobrar (`sent_round`), reimpresión marcada REIMPRESA, cola de impresión global que no pierde comandas al cambiar de pantalla con aviso global de fallo, ancho en celdas (emoji/CJK) y textos limpios. Guía de la caja `docs/IMPRESION_CAJA.md`: **modo kiosk (`--kiosk-printing`) obligatorio** (sin él la caja se queda esperando el diálogo de impresión). **No probado con impresora física**: pendiente probar con la impresora real de Mary. Recorrido en `docs/RECORRIDO_IMPRESION.md`. Al cierre: 3447 pruebas pasan, 114 omitidas.

## Siguiente paso
Revisar y fusionar la rama `impresion`; probarla con la impresora real de Mary (lista al final de `docs/IMPRESION_CAJA.md`). Re-vincular los equipos una vez. Probar la cámara del checador con HTTPS en la tableta real (`docs/PRUEBA_CAMARA_HTTPS.md`). Hallazgos abiertos de `docs/RECORRIDO_BLOQUE_3B.md` y `docs/RECORRIDO_BLOQUE_4.md`: ver `docs/PRE_PRODUCCION.md`. Después: bloque propuesto Personalización del negocio.

## Decisiones ya tomadas para el bloque 3B (cobro)
- Propinas: el dueño decide por negocio si se reparten por empleado o van todas al negocio, y cuánto corresponde a cada área; debe ser una configuración del negocio, no fija en el código.
- Pago dividido: por monto o por partes iguales (no por productos en 3B).
- Lista de tareas propuesta (2026-11-12): cobro y pagos, propinas, descuentos manuales con autorización, promociones automáticas, folio, cancelaciones y reembolsos (atar el motivo de la anulación en la base), corte con cobros, pantallas de cobro, cliente opcional, datos de prueba y recorrido. Pasa por diseño y aprobación antes de construir.
- Pendiente antes del 3B: arreglar hallazgos A, B, C, D, F de `docs/RECORRIDO_BLOQUE_3A.md` (E es el comportamiento esperado).

## Decisiones ya tomadas para el bloque 4 (reloj checador)
- Verificación por **PIN de checada más foto opcional ahora**; el **reconocimiento facial queda para un bloque posterior** y el método de verificación es una pieza intercambiable.
- **Todos los empleados checan**, usen o no el sistema de caja: se dan de alta con nombre, puesto y PIN de checada propio (4 a 6 dígitos; se recomiendan 6), separado del PIN de caja y del de autorización; se enlaza a su cuenta solo si la tiene.
- Horarios en **calendario semanal que se arma cada semana**, con "copiar semana anterior"; reglas ajustables por sucursal (tolerancia de retardo, horas extra por día y semana, entrada anticipada, salida olvidada, inicio de semana). Se recomienda que un contador valide las horas extra antes de usarlas para nómina.
- Una corrección nunca borra: es una fila nueva con motivo, quien la hizo y quien la autorizó (PIN de gerente atado a la checada, el tipo, el motivo y el minuto). Fotos privadas, con URL firmada y borrado foto por foto; sin borrado automático por ahora.
- Los presentes del reparto de propinas salen de las checadas (propuesta que quien cierra puede ajustar).
- Fuera del bloque: reconocimiento facial, nómina en pesos, integraciones, GPS, checada desde teléfonos, vacaciones e incapacidades, impresión.

## Preferencias de Luis
Español, hora Cancún, Windows sin Python. Llamarlo Sr Wayne. Pasos pequeños: resumir y esperar revisión antes de avanzar.
