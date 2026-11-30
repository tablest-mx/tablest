# Inventario por recetas — diseño (Bloque 2, módulo 1)

Fecha: 2026-11-29. Estado: **borrador para aprobación de Luis**. Nada de esto está construido.
Base: informes de reconocimiento (código, Loyverse/Kyte) en la carpeta de notas de la sesión; migración libre siguiente: `0053`.

## 1. Intención y el porqué

Mary Kekas necesita saber **cuánto cuesta y cuánto deja cada platillo** (propuesta del PDF, módulo 5). Lo que más le duele, dicho por Luis: **el costo de algunos productos cambia por temporadas** (aguacate, jitomate, nopales, chiles, etc.), y el precio del menú no lo sigue. Por eso el módulo se diseña alrededor de una pregunta: *"con los precios de hoy, ¿cuánto deja cada platillo y cuáles ya no dejan lo que debían?"*

Control de existencias (descuento por venta, compras, mermas, alertas) es la segunda mitad: importante, pero depende de que el negocio capture compras y conteos con disciplina; el costeo, no.

## 2. Metas, no-metas, anti-metas

**Metas**
- Costo actual y margen de cada platillo (y de cada combinación producto × guisado), con precios de insumos que cambian seguido.
- Capturar un cambio de precio de un insumo en segundos, sin llenar una compra completa.
- Ver qué platillos se ven afectados cuando un insumo sube, y cuáles quedan bajo la meta de margen.
- Descontar insumos al vender, con compras, mermas y conteos, y avisar de existencias bajas.
- Costo histórico real de lo vendido (congelado al vender).

**No-metas (v1)**
- Órdenes de compra a proveedor, recepción parcial, transferencias entre sucursales (Fase 3), producción por tandas (se deja el campo `kind` preparado), correo de alertas, lectura por código de barras, descuento de notas libres ("sin crema").
- Devolver insumos por reembolso (decisión vigente del cobro).

**Anti-metas**
- **Nunca** bloquear, retrasar o hacer fallar una venta o un cobro por inventario (sin stock, sin receta o error interno).
- No mostrar costos ni márgenes a cajero, mesero o cocina.
- No inventar cantidades: recetas y precios de insumos los aporta Mary Kekas.

## 3. Alternativas consideradas

**Modelo de recetas** (decidido por Claude por delegación de Luis; revisable):
- **A (elegida): receta por producto + consumo por opción elegida + factor de porción por producto.** Se compone como el precio: unas 45 filas en vez de 90+ combinaciones; cambiar el costo de "nopales" actualiza todos los platillos.
- B (descartada): receta por producto × sección. Las secciones son niveles de precio, no de insumo; falsea costo y stock.
- C (evolución): A + insumos "preparados" (guisado con rendimiento por tandas). El campo `kind raw|prepared` y `yield_bps` quedan en el esquema, sin lógica de producción en v1.

**Cuándo descontar:** al **enviar a cocina** con un disparador `AFTER UPDATE OF sent_at` en `order_items` (mismo patrón de la migración 0043). Cubre `send_to_kitchen` y el envío implícito de `pay_order` sin reescribir funciones de dinero. Descartado: al cobrar (tarde, toca `pay_order`), al cerrar turno (tarde), al agregar (la línea aún es editable).

**Existencias:** libro de movimientos solo-inserción como verdad (sin bloquear filas al vender), existencia = suma de movimientos; conteo físico como línea base. Saldo negativo permitido y visible.

**Costo (decisión clave para la temporada):** se llevan **dos** costos por insumo y sucursal:
- **Último costo** (el más reciente, de compra o de cotización): sirve para el costeo "de hoy" y las decisiones de precio.
- **Costo promedio ponderado** (solo compras): se congela en cada movimiento de venta/merma para el costo histórico y la valuación.

## 4. Diseño

### 4.1 Unidades y dinero
- Cantidades **enteras** en la unidad base: `g`, `ml`, `pza`. Cada insumo define su presentación de compra con factor entero (kg = 1000 g; caja de 24 = 24 pza). Sin `numeric` en cantidades.
- Costo unitario en **centésimas de centavo por unidad base** (`bigint`): 1 g de nopales a $32/kg = 320. Importes de movimientos en centavos enteros, mitades hacia arriba. Los costos de platillo se suman en centésimas y se redondean **una sola vez**; repartos con `_prorate`.
- IVA incluido en precios: margen = `precio − IVA − costo` sobre ingreso neto de la línea (`line_total − discount − tax`).

### 4.2 Datos (todas con `org_id`; operativas con `branch_id`; FK compuestas; sin DELETE, solo `active`)
- `inventory_items`: nombre, `base_unit`, presentación de compra (etiqueta y factor), `kind`, `yield_bps` (opcional), `active`.
- `inventory_costs` (por sucursal e insumo): `last_cost_cc`, `avg_cost_cc`, `min_qty` (aviso de bajo stock), `version`.
- `inventory_price_log` (solo-inserción): historial de precios por insumo (fuente `purchase` | `quote`, costo, fecha, quién). Alimenta la gráfica "cómo ha subido" y la alerta "subió X %" (umbral configurable, por omisión 10 %).
- `inventory_movements` (libro mayor inmutable): `kind` (`purchase`, `sale`, `waste`, `adjustment`, `count`, `reversal`), `qty_delta` con signo, `unit_cost_cc` congelado, `cost_cents`, `order_item_id` (ventas), `reason`, `request_id` único por negocio, `created_by`, `authorized_by`, `created_at`. Único `(order_item_id, item_id, kind)` para ventas.
- Recetas: `recipe_lines(product, item, qty)`, `modifier_consumption(modifier, item, qty)` (una o varias filas por opción; guisado y guisado extra son opciones distintas), `product_portion_bps(product, factor)` (por omisión 10000; ej. pambazo/huarache 15000), `modifier_product_override(product, modifier, item, qty)` para excepciones. Meta de margen opcional por producto (`target_margin_bps`) y una general del negocio.
- Consumo de una línea = `qty × (Σ receta del producto + Σ consumo de cada opción × factor de porción)`, redondeo único.

### 4.3 Descuento al vender
- Disparador por línea al pasar `sent_at` de nulo a fijo. Escribe movimientos `sale` con costo promedio congelado. **Nunca lanza excepción hacia la venta**: sub-bloque con captura y tabla `inventory_failures`; producto u opción sin receta simplemente no descuenta y aparece en el reporte de huecos.
- Línea anulada después de enviada o cuenta cancelada: **no** se revierte (la comida se preparó); cuenta como merma por anulación mediante el estado de la línea. Función manual `inventory_reverse_item` (permiso de inventario) para el caso "no se preparó".
- Reembolso: no devuelve insumos. Editar recetas o costos solo afecta ventas futuras.

### 4.4 Pantallas (módulo `/inventario`, grupo propio en el menú, solo dueño y gerente con correo)
Orden de construcción por el dolor de Luis:
1. **Insumos y precios de hoy.** Lista con último costo, variación vs. el anterior ("↑ 18 %"), botón rápido **Actualizar precio** (cotización de mercado en segundos, sin compra). Historial de precios por insumo.
2. **Recetas.** Por producto: insumos base, factor de porción. Por opción (guisados, extras, complementos): su consumo, con ayudante "copiar de guisado a extra con 50 %". Reporte de huecos (productos y opciones sin receta).
3. **Costos y márgenes.** Por platillo y por combinación producto × guisado: costo de hoy (último costo), precio, margen en $ y %, semáforo contra la meta; al subir un insumo, lista de platillos afectados y **precio sugerido** para recuperar la meta. Solo lectura: nunca cambia precios solo.
4. **Compras y existencias.** Entrada de mercancía en una pantalla (insumo, cantidad en presentación de compra, costo total, proveedor opcional, referencia) que también alimenta precio y costo promedio; conteo inicial y conteos semanales; mermas con motivos en lenguaje de cocina; existencia actual con negativos marcados; aviso de bajo stock en pantalla y tarjeta del tablero; lista de compras sugerida.
5. **Reportes.** Costo de lo vendido, mermas, valuación de inventario, margen real de lo vendido (con costo congelado) vs. margen de hoy.

### 4.5 Permisos y seguridad
- Nuevos `inventory.view` e `inventory.manage`, **solo con correo** (patrón de `reports.view`, migración 0049 y `EMAIL_ONLY_PERMISSIONS`); relleno para dueño y gerente de negocios existentes. Lectura RLS con `has_permission`, no con `auth_org_ids()`. Escritura solo por funciones `security definer` (con `_caller_membership`, `has_permission`, `_assert_branch_in_org`) y `request_id` idempotente.
- Anti-fraude simple: ajustes y mermas guardan quién y por qué; ajustes grandes pueden pedir comprobante de gerente (fase posterior).

### 4.6 Compatibilidad con modo sin conexión y Clientes (decisiones de hoy)
Llaves primarias `uuid` aceptadas desde el cliente (`p_id`), operaciones idempotentes por `request_id`/`client_op_id`, saldo negativo permitido, `occurred_at` y `recorded_at` en movimientos, consumo derivado de `order_items` con la receta vigente.

### 4.7 Ajustes tras la revisión del constructor (prevalecen sobre 4.1–4.6 si hay choque)
**Unidades y costo (corrige 4.1)**
- Cantidades en **milésimas de la unidad base** (`bigint`: 1 g = 1000), para soportar 0.4 g de sal, media pieza o 1.5×. Sigue sin haber `numeric`. La pantalla muestra g/ml/pza normales.
- Cada movimiento guarda `cost_cc` **exacto** (centésimas de centavo, sin redondear); se redondea a centavos **solo al mostrar o reportar**. Con `qty` en milésimas el importe es `qty_milli × unit_cost_cc / 1000` (centésimas); a pesos, dividir entre 100. No se usa `_prorate` en el libro.
- Costo promedio: si la existencia es ≤ 0 o no hay compras, se usa el costo de la compra y, si tampoco hay, el último costo. Un platillo con un insumo sin costo muestra **"costo incompleto"** y no entra al semáforo.

**Recetas (corrige 4.2)**
- El factor de porción es por **(producto, grupo)**: aplica solo a los grupos Guisado y Guisado extra (pambazo/huarache, por confirmar 1.5×; el extra, por confirmar media porción); crema, aguacate y complementos no se escalan. `modifier_product_override` **reemplaza** el consumo de esa opción para ese producto (y no lleva factor).
- `recipe_lines` admite `applies_to` (`all`, `dine_in`, `takeout`) para desechables de "para llevar"; solo se controlan los 3 o 4 más caros.
- Las tablas de receta, consumo, porción y override permiten reemplazo (borrar+insertar): el historial vive congelado en los movimientos.
- Insumos crudos usan `yield_bps` (merma de limpieza/cocción) al costear. Las cantidades de guisado se capturan **por olla** (kg de crudo que rinden N porciones) y el sistema divide.

**Tablas que faltan**
- `inventory_purchases` (cabecera: proveedor, referencia ≤60, total, `request_id`) con renglones; los movimientos de compra apuntan a ella.
- `inventory_settings` por negocio: meta general, umbral de alza (10 %), fecha de inicio de descuento. `inventory_product_targets` (meta por producto; **no** se agregan columnas a `products`, que leen los cajeros). `inventory_failures`, con una lista simple en la pantalla de configuración.
- `inventory_movements`: `created_by` nulo para ventas (el quién sale de la cuenta y la línea); conteo = `counted_qty` absoluta, existencia = último conteo + movimientos posteriores en orden de inserción (`recorded_at`); FK a `order_items` sin RESTRICT (cascada de `orgs`).
- Mermas con motivos fijos: se quemó, se cayó, caducó, sobró guisado, error de captura (más nota).

**Interruptor de inicio**: el descuento por venta **no corre** en una sucursal hasta que se active (tras conteo inicial y recetas), para no llenar de negativos falsos. Datos de ejemplo solo en el seed de desarrollo, nunca en `produccion.ts`; carga con `scripts/seed/inventario.marykekas.ts` idempotente.

**Margen (corrige 4.4-3)**: se costea guisado + extras + complementos (que con aguacate de temporada pueden dar margen negativo). El precio vive en (producto, sección) y cada sección mezcla guisados de costo distinto, así que el precio sugerido muestra el **guisado más caro** y el **promedio ponderado por ventas de 30 días**, marca los guisados que ya no caben y se redondea hacia arriba al peso; nunca cambia precios. "Margen real vs de hoy" re-costea las líneas vendidas con el costo de hoy. Las promociones (3x2) no entran en la v1 del margen de hoy y se anota.
- La **meta** se captura como **costo máximo % del precio sin IVA** y se muestra también el margen; una meta general con excepciones por producto; sin meta no hay semáforo. Verde si cumple, amarillo hasta 5 puntos peor, rojo si es peor.

**Seguridad (corrige 4.5)**: datos maestros (insumos, recetas, metas) por RLS directo con `inventory.manage`; RPC `security definer` solo para cotización, compra, merma, conteo y reverso. "Solo con correo": ampliar `_role_permissions_email_only` y `EMAIL_ONLY_PERMISSIONS` con ambos permisos, que las RPC rechacen cuentas internas, y leer el libro grande por RPC paginada. Disparador: función `security definer`, `search_path=''`; inserción en `inventory_failures` en su propio sub-bloque (con `raise warning` si también falla); sub-bloque (savepoint) solo si el producto tiene receta. El consumo se **congela** en el movimiento al enviar (aclara 4.6: la receta vigente es la del momento del envío).

**Orden**: `avg_cost_cc` y existencias pertenecen a la Etapa 2; la Etapa 1 usa solo `last_cost_cc`. Mermas y conteos: solo dueño y gerente con correo en v1; `inventory.waste` para cocina queda para después. Conteo: lista corta (~15 insumos caros/perecederos) semanal y conteo completo mensual. Lista de compras con `min_qty` y `par_qty` (máximo sugerido).

## 5. Etapas (cada una funciona sola)
- **Etapa 1 – Costeo** (migración 0053 + pantallas 1–3): insumos, historial de precios, recetas, costos y márgenes. No descuenta nada; no toca ventas. Es lo que ataca el dolor de la temporada.
- **Etapa 2 – Existencias** (0054–0055): libro de movimientos, disparador de consumo, compras, conteos, mermas, alertas.
- **Etapa 3 – Reportes** (0056): CMV, mermas, valuación, lista de compras, tarjeta del tablero.

## 6. Pruebas
Pruebas de base de datos locales por migración (`tests/db/inventory_*.test.ts`), incluidas las existentes de envío y cobro **sin cambios** (el disparador no altera sus resultados); paridad TypeScript ↔ SQL de la fórmula de consumo/costo (como `priceLine` ↔ `_price_line`); pruebas de aislamiento entre negocios y de privilegios; permisos solo-correo; caso de falla del disparador que no rompe el cobro.

## 7. Lo que aporta Mary Kekas antes de cargar datos reales
Lista de insumos con presentación y precio actual; gramos por porción (guisado por producto; ¿pambazo/huarache = 1.5×?; ¿guisado extra = media porción?); piezas por platillo (tortilla/masa, queso, frijol…); si cocinan guisado en tandas; qué desechables se controlan; meta de margen. Sin estos datos se construye y prueba con datos de ejemplo claramente marcados.

## 8. Decisiones por Claude (revisables)
Modelo A de recetas; descuento al enviar; dos costos (último y promedio); cotización rápida sin compra; etapas con costeo primero; solo-correo; anulaciones como merma con reverso manual; sin correo de alertas ni producción por tandas en v1; umbral de alerta de alza 10 %; permisos de mermas para cocina fuera de v1.

## 9. Pendiente de la persona
Aprobar este diseño o pedir cambios. Después: plan de implementación y construcción por etapas, empezando por la Etapa 1.
