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
- **Bloque 3A (cuentas y turnos) EN CURSO en la rama `bloque-3a`** (especificación `docs/superpowers/specs/2026-11-11-bloque-3a-cuentas-y-turnos-design.md`, plan `docs/superpowers/plans/2026-11-11-bloque-3a-cuentas-y-turnos.md`, ejecución con subagentes). **Hecho y revisado: todo el lado de base de datos y la capa de TypeScript (tareas 1 a 7):** permisos `order.manage`/`shift.manage`, mesas, turnos, cuentas, líneas con precio calculado en la base, envío a cocina por rondas, anulación con comprobante de gerente atado al objetivo, cancelación, y las acciones de servidor con errores traducidos. 1636 pruebas pasan, 69 omitidas. **Falta:** pantallas de mesas y turno (tarea 8), pantalla de la cuenta (tarea 9), recorrido manual y cierre (tarea 10) y revisión final de la rama. Bitácora: `.superpowers/sdd/2026-11-11-bloque-3a-cuentas-y-turnos/progress.md` (local, no versionada). Requisito heredado para multi-sucursal (Fase 3): las funciones de escritura solo reciben el negocio, no la sucursal.
- **Bloque 2 (catálogo): construido, revisado y fusionado a `main`** (especificación `docs/superpowers/specs/2026-11-10-bloque-2-catalogo-design.md`, plan `docs/superpowers/plans/2026-11-10-bloque-2-catalogo.md`). Hecho: esquema, servicios, pantallas (categorías, impuestos, opciones, productos, promociones), imágenes, script de datos de Mary Kekas y recorrido manual en navegador (`docs/RECORRIDO_BLOQUE_2.md`). Al cierre: 1194 pruebas pasan, 51 omitidas; build y lint limpios. La bitácora detallada (decisiones, menores) está en `.superpowers/sdd/2026-11-10-bloque-2-catalogo/progress.md` (local, no versionada).
- Incluye: esquema multi-negocio con RLS y pruebas de aislamiento; registro del negocio; acceso con correo (dueño/gerente) y PIN (cajero/mesero) atado a la caja; permisos editables y autorización con PIN de gerente.
- Pendientes antes de producción y para el bloque de ventas: `docs/PRE_PRODUCCION.md`.

## Siguiente paso
Retomar el Bloque 3A en la rama `bloque-3a`: tareas 8 y 9 (pantallas), 10 (recorrido y cierre) y revisión final. Después, bloque 3B (cobro). Bloques propuestos: Personalización del negocio, Dispositivos, Impresión. El semanal de todos los modelos iba en 91 % el 2026-11-11 (se reinicia el 2026-11-17); Fable agotado; usar Sonnet.

## Preferencias de Luis
Español, hora Cancún, Windows sin Python. Llamarlo Sr Wayne. Pasos pequeños: resumir y esperar revisión antes de avanzar.
