# Table St. — Especificación del Bloque 2: Catálogo

Fecha: 2026-11-10 · Estado: pendiente de revisión por el Sr Wayne (Luis).
Continúa la especificación general `docs/superpowers/specs/2026-11-09-table-st-design.md` (sección 3, "Catálogo") y la afina. Bloque 1 (base de la plataforma) ya está en `main`.

## 0. Intención y criterios de éxito

- **Qué:** el módulo 2 del alcance aprobado: categorías, productos, modificadores, impuestos y claves SAT, y las **reglas** de promociones por día. Incluye pantallas completas para que el dueño de un negocio nuevo capture todo a mano, subida de imágenes, y un script de datos de prueba con el menú de Mary Kekas.
- **Para quién:** el dueño o gerente (captura) y, después, la caja (lectura).
- **Éxito:** con el negocio de prueba "Mary Kekas" sembrado, el dueño ve sus 4 categorías, los 6 productos de comida con sus guisados por sección y precio, los complementos, las 3 bebidas y las 2 promociones; puede crear el mismo catálogo desde cero en un negocio vacío sin escribir SQL; y un usuario de otro negocio no ve ni toca nada de ello.
- **Restricciones:** las del Bloque 1 (Next.js App Router, TypeScript, Supabase con RLS, `org_id` en toda tabla de negocio, es/en, tema claro/oscuro, el nombre del producto solo en `src/config/app.ts`). Importes en centavos enteros, **con IVA incluido**.
- **Decisiones del Sr Wayne en este brainstorming:**
  - Cuatro categorías: Quesarinas y Tostadas; Pambazos y Huaraches; Sopes y Quesadillas; Bebidas.
  - Cada producto de comida lleva su guisado (secciones negra, roja, naranja y verde), con opción de guiso extra y de complementos. Modelo "un producto por base" (no uno por combinación).
  - Promociones: en este bloque solo las reglas (datos y pantallas); su aplicación automática en la cuenta va con el bloque de caja.
  - Los precios del catálogo incluyen IVA; el desglose se calcula para el ticket y la factura.
  - Imágenes en Supabase Storage. Los datos de prueba de Mary Kekas se cargan con un script solo para desarrollo; en un negocio nuevo el dueño los captura a mano.

## 1. Datos

Todas las tablas llevan `org_id` y RLS. Las referencias entre tablas usan claves foráneas compuestas `(org_id, id)`, de modo que una fila de un negocio nunca puede apuntar a otra de otro negocio. Lectura: cualquier miembro activo del negocio. Escritura: solo con el permiso `catalog.manage`.

- `categories(id, org_id, name, sort_order, active, image_path)`.
- `taxes(id, org_id, name, rate_bps, kind)`: `rate_bps` en puntos base (1600 = 16 %); `kind` es `rate` o `exempt` (0 % y exento son distintos para la factura).
- `products(id, org_id, category_id, name, description, tax_id, sat_product_key, sat_unit_key, base_price_cents, image_path, active, sort_order)`. `base_price_cents` en centavos con IVA incluido. Los productos de comida tienen base 0 y el precio lo pone el guisado; las bebidas llevan $35 de base. Las claves SAT son opcionales aquí y quedan como requisito para el bloque de CFDI. Un producto no se borra: se desactiva.
- `modifier_groups(id, org_id, name, min_select, max_select, sort_order, active)` con `min_select <= max_select`. Desviaciones implementadas respecto al primer borrador: además lleva el check `max_select >= 1`, y la columna `active boolean not null default true` (un grupo se oculta, no se borra).
- `modifier_sections(id, org_id, group_id, name, sort_order)`: negra, roja, naranja, verde.
- `modifiers(id, org_id, group_id, section_id null, name, price_cents, sort_order, active)`. Si la opción tiene sección, su precio sale de `section_prices`; si no (complementos), usa su `price_cents`. La sección debe pertenecer al mismo grupo (clave foránea compuesta).
- `section_prices(org_id, product_id, group_id, section_id, price_cents)`: precio de una sección **por producto** (la sección verde cuesta $40 en quesadilla y $50 en pambazo). Clave primaria `(product_id, section_id)`. Regla implementada: activar un producto exige que TODA sección de TODO grupo ligado tenga precio para ese producto; ligar a un producto activo un grupo con secciones sin precio lo desactiva automáticamente (y la pantalla avisa). Crear una sección en un grupo usado por productos activos desactiva a esos productos.
- `product_modifier_groups(org_id, product_id, group_id, sort_order)`.
- `promotions(id, org_id, name, kind, buy_qty, pay_qty, qty, price_cents, days_of_week, time_from, time_to, valid_from, valid_to, priority, combinable, active)`. `kind` es `x_for_y` (usa `buy_qty` y `pay_qty`, por ejemplo 3x2) o `n_for_price` (usa `qty` y `price_cents`, por ejemplo 3 por $100). `days_of_week` son días ISO 1 a 7. Horario y fechas son opcionales.
- `promotion_targets(org_id, promotion_id, product_id, section_id null)`: a qué productos aplica y, opcionalmente, a qué sección (el 3x$100 aplica a quesadilla en sección verde).

**Precio de una línea** = `base_price_cents` + suma del precio de cada opción elegida (el de su sección para ese producto, o su `price_cents` fijo). Función pura `priceLine`, probada.

**Reglas de datos:**
- Un producto con grupos por sección no puede activarse hasta tener precio en todas las secciones de esos grupos (se valida en el servidor y se prueba).
- Montos y tasas no negativos; mínimos y máximos coherentes; nombres sin espacios sobrantes y con máximo de 120 caracteres.

**Permisos:** nueva clave `catalog.manage` en `permissions`. Dueño y gerente la tienen por defecto. Una migración la añade a los negocios que ya existen y actualiza la siembra para los nuevos. Todo negocio nuevo nace con los impuestos "IVA 16 %", "IVA 0 %" y "Exento" (siembra en la misma función; relleno para los existentes).

**Aislamiento:** las tablas nuevas entran a la compuerta de aislamiento del Bloque 1 (descubrimiento por catálogo); cada una necesita fila de siembra en `seedOrgData` y una decisión explícita en `NOT_READABLE_BY_PLAIN_MEMBER` (aquí todas son legibles por miembros). Funciones nuevas con `revoke`/`grant` explícitos.

## 2. Pantallas del dueño

Sección "Catálogo" dentro del sistema, visible solo con `catalog.manage`. Toda acción se valida en el servidor (comprueba el permiso con la sesión del que llama); RLS es la segunda barrera. Texto en es/en con las mismas llaves.

- **Productos:** lista agrupada por categoría con miniatura, búsqueda e interruptor de activo. Formulario: nombre, descripción, categoría, precio en pesos (se guarda en centavos con una función pura probada), impuesto, claves SAT, foto, grupos de opciones y, si el grupo tiene secciones, una cuadrícula de precio por sección. Botón "copiar precios de otro producto".
- **Opciones:** crear grupos, secciones y opciones, con mínimo y máximo.
- **Categorías:** crear, renombrar, ordenar, ocultar, imagen opcional.
- **Impuestos:** lista y edición; los tres por defecto existen desde el registro.
- **Promociones:** formulario con nombre, tipo, parámetros, días, horario, fechas y objetivos. Solo se guardan; no se aplican en este bloque.
- **Orden:** botones de subir y bajar (no arrastrar).
- **Negocio nuevo:** lista de pasos guiados ("categorías, opciones, productos…") cuando el catálogo está vacío.
- **Errores:** si el servidor rechaza un dato se muestra un mensaje traducido junto al campo. Edición concurrente: gana la última escritura.

## 3. Imágenes, datos de prueba y pruebas

**Imágenes.** Bucket `catalog` en Supabase Storage con lectura pública; rutas `org_id/<uuid>.webp`, no adivinables. Los clientes no tienen política de escritura ni borrado: todo pasa por el servidor, que verifica `catalog.manage`. El servidor acepta JPEG, PNG o WebP de hasta 5 MB, los reduce a un máximo de 800 px y los convierte a WebP con la librería `sharp` (dependencia nueva). Al cambiar o quitar una foto se borra el archivo anterior. Si la subida falla, el producto se guarda sin foto y se avisa. La prueba de aislamiento incluye Storage: un usuario del negocio A no puede escribir ni borrar en la carpeta del negocio B.

**Datos de prueba de Mary Kekas.** Script `scripts/seed/marykekas.ts` con datos en `scripts/seed/marykekas.data.ts` (precios y textos de https://marykekas.com/ al 2026-11-10; ver apéndice). Se corre a propósito con `npm run seed:marykekas`. Se niega a correr si el proyecto no es local (reutiliza la guardia de entorno del Bloque 1). Es idempotente: volver a correrlo actualiza, no duplica. Crea un negocio de prueba con su dueño (credenciales de ejemplo en un archivo de configuración de ejemplo, nunca en el chat) y baja las fotos al correr, no se guardan en el repositorio. Usa las mismas funciones que las pantallas, así que también prueba la integración. Si una foto no baja, el producto queda sin foto y el script sigue.

**Pruebas.**
- Cálculo de precios con ejemplos reales: quesadilla de sección verde $40 + guisado extra de la sección verde +$10 + crema +$8 = $58.
- Validación de promociones y de datos (mínimo y máximo, precios por sección completos).
- Base de datos: aislamiento de las tablas nuevas, permiso `catalog.manage`, relleno para negocios existentes, impuestos por defecto, referencias cruzadas entre negocios rechazadas.
- Acciones del servidor: sin permiso no se escribe nada; entrada no válida se rechaza.
- Idempotencia del script de datos de prueba contra la base local.
- Recorrido manual de las pantallas con los datos de prueba, como tarea explícita del plan (el Bloque 1 quedó sin ese recorrido).

## 4. Fuera de este bloque

Aplicación automática de promociones, cuentas de venta, folio y turnos (bloque de caja); inventario por recetas; importar el catálogo desde una hoja de cálculo; ordenar arrastrando; claves SAT obligatorias (bloque de CFDI); los pendientes de `docs/PRE_PRODUCCION.md`.

## Apéndice: menú de Mary Kekas (al 2026-11-10)

Precios en pesos, IVA incluido. Guisado por sección y precio de la sección:

| Sección | Guisados | Quesarina, tostada, sope, quesadilla | Pambazo, huarache |
|---|---|---|---|
| Negra | carne asada, champiñones | 55 (extra +25) | 75 (extra +30) |
| Roja | rajas, puerco asado, tinga de res | 50 (extra +20) | 70 (extra +25) |
| Naranja | pollo asado, carne molida, tinga de pollo | 45 (extra +15) | 60 (extra +20) |
| Verde | quesillo, espinacas, chorizo, chicharrón prensado, papa con chorizo, chicharrón en salsa verde, nopales | 40 (extra +10) | 50 (extra +15) |

- Complementos extra, +8 cada uno: crema, lechuga, queso fresco, aguacate, jitomate.
- Bebidas, 35 cada una: jugos Boing!, refrescos Coca, aguas de sabor.
- Promociones: 3x2 en pambazos tradicionales (miércoles y jueves); 3x$100 en quesadillas de sección verde (martes y miércoles).
- Imágenes: una por base y por categoría en https://marykekas.com/img/ (no hay una por guisado).
- Confirmado por el Sr Wayne: el "guisado extra" admite varios por producto. En los datos de prueba el grupo se siembra con `min_select = 0` y `max_select = 10` (tope práctico, configurable por el dueño). Cada opción se elige como máximo una vez por línea; repetir la misma porción (dos extras de chorizo) no se soporta en este bloque.
