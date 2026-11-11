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
- **Bloque 2 (catálogo) EN CURSO en la rama `bloque-2`** (especificación `docs/superpowers/specs/2026-11-10-bloque-2-catalogo-design.md`, plan `docs/superpowers/plans/2026-11-10-bloque-2-catalogo.md`, ejecución con subagentes). Hechas y revisadas: tareas 1 a 9 (esquema, lógica pura, servicios, imágenes, pantallas de catálogo, categorías e impuestos). Tarea 10 (pantalla de opciones) implementada pero SIN revisar (commits 8665941 y f3b649b; 1156 pruebas pasan). Faltan: revisión de la 10, tareas 11 a 14 (opciones, productos, promociones, script de datos de prueba de Mary Kekas, recorrido manual y cierre) y revisión final de la rama. La bitácora detallada del trabajo (decisiones, menores pendientes) está en `.superpowers/sdd/2026-11-10-bloque-2-catalogo/progress.md` (local, no versionada).
- Incluye: esquema multi-negocio con RLS y pruebas de aislamiento; registro del negocio; acceso con correo (dueño/gerente) y PIN (cajero/mesero) atado a la caja; permisos editables y autorización con PIN de gerente.
- Pendientes antes de producción y para el bloque de ventas: `docs/PRE_PRODUCCION.md`.

## Siguiente paso
Retomar el Bloque 2 en la rama `bloque-2`: revisar la Tarea 10 y seguir con las tareas 11 a 14 del plan. Después, fusionar a main y brainstorming del bloque de caja. Modelos: Fable agotado el semanal al 2026-11-11; usar Sonnet.

## Preferencias de Luis
Español, hora Cancún, Windows sin Python. Llamarlo Sr Wayne. Pasos pequeños: resumir y esperar revisión antes de avanzar.
