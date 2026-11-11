# Bloque 2: Catálogo — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Categorías, productos, modificadores con precio por sección, impuestos y reglas de promociones, con pantallas completas para el dueño, imágenes en Storage y un script de datos de prueba con el menú de Mary Kekas.

**Architecture:** Esquema en Postgres con RLS y claves foráneas compuestas `(org_id, id)`; una capa de servicio (`src/lib/catalog/`) que recibe un contexto `{db, orgId}` explícito (la usan las pantallas y el script de datos de prueba); acciones de servidor que comprueban `catalog.manage` y construyen ese contexto; pantallas bajo `/catalog`. Lógica pura (dinero, precio de línea, validaciones) separada y probada aparte. Las tablas nuevas entran a la compuerta de aislamiento del Bloque 1.

**Tech Stack:** Next.js 16 App Router, TypeScript, Supabase (Postgres, Storage), next-intl, Vitest, `sharp` (nueva), `tsx` (nueva, solo desarrollo).

**Spec:** `docs/superpowers/specs/2026-11-10-bloque-2-catalogo-design.md` (continúa `docs/superpowers/specs/2026-11-09-table-st-design.md`). Léanse ambas; `AGENTS.md` avisa que esta versión de Next difiere de las conocidas: consultar la documentación incluida en `node_modules/next/dist/docs/` antes de escribir páginas o acciones de servidor.

## Global Constraints

- Importes en centavos enteros, con IVA incluido; tasas en puntos base (1600 = 16 %); `kind` de impuesto es `rate` o `exempt`.
- Toda tabla nueva lleva `org_id` y RLS; las referencias entre tablas usan claves foráneas compuestas `(org_id, id)`; lectura para miembros activos del negocio; escritura solo con el permiso `catalog.manage`.
- Un producto no se borra: se desactiva. Nombres sin espacios sobrantes, máximo 120 caracteres.
- Precio de una línea = `base_price_cents` + suma de las opciones elegidas (precio de su sección para ese producto, o su `price_cents` fijo).
- Un producto con grupos por sección no puede activarse sin precio en todas las secciones de esos grupos.
- Funciones SQL nuevas: `security definer` solo si hace falta, `set search_path = ''`, `revoke all ... from public, anon, authenticated` y `grant` explícito (el Bloque 1 cierra los privilegios por defecto). Toda tabla con `org_id` necesita fila en `seedOrgData` de `tests/db/isolation.test.ts` y decisión en `NOT_READABLE_BY_PLAIN_MEMBER`; ninguna prueba existente se debilita.
- Imágenes: JPEG, PNG o WebP, máximo 5 MB, reducidas a máximo 800 px y convertidas a WebP; bucket `catalog`, rutas `org_id/<uuid>.webp`, sin política de escritura ni borrado para clientes.
- El nombre del producto solo en `src/config/app.ts`; texto de interfaz en `es.json` y `en.json` con las mismas llaves; español por defecto.
- Windows, sin Python; Docker Desktop debe estar corriendo (binario en `C:\Program Files\Docker\Docker\resources\bin`, no está en el PATH); stack local con `npx supabase start`. Las migraciones siguen la numeración (`0010_…` en adelante).
- Fuera de este bloque: aplicar promociones, ventas, inventario, importación desde hoja de cálculo, ordenar arrastrando.

## Review Focus

- Producto con grupo por sección sin precio en alguna sección → el servidor lo rechaza al activar (Task 6).
- Una fila de un negocio que referencia una fila de otro negocio (categoría, impuesto, grupo, producto) → la base la rechaza (Tasks 1-3).
- Archivo subido que no es imagen (renombrado a `.jpg`, SVG, vacío, de 6 MB) → rechazado, el producto se guarda sin foto y se avisa (Task 8).
- Precio escrito como "55", "55.5", "55,50", "-5", "1e3", "", "55.555" → resultado definido y probado (Task 4).
- Script de datos de prueba corrido dos veces, contra un proyecto no local, o con marykekas.com sin conexión → sin duplicados, se niega, sigue sin fotos (Task 13). Promoción con `time_from` ≥ `time_to` o sin días → rechazada (Tasks 3 y 4).

---

### Task 1: Permiso `catalog.manage`, impuestos, categorías y productos (esquema)

**Files:**
- Create: `supabase/migrations/0010_catalog_core.sql`, `tests/db/catalog_core.test.ts`
- Modify: `tests/db/isolation.test.ts` (fila en `seedOrgData` para `categories`, `taxes`, `products`), `tests/db/privileges.test.ts` solo si la prueba de funciones lo exige.

**Interfaces:**
- Consumes: `orgs`, `permissions`, `role_permissions`, `seed_role_permissions()`, `has_permission(uuid, text)`, `auth_org_ids()`.
- Produces: tablas `taxes`, `categories`, `products` con las columnas del spec §1; clave `catalog.manage` en `permissions`; función `seed_catalog_defaults()` (trigger en `orgs`) que crea "IVA 16 %" (1600, rate), "IVA 0 %" (0, rate) y "Exento" (0, exempt); relleno para negocios existentes (permiso a dueño y gerente, impuestos por defecto).

- [ ] **Step 1: Write the failing tests** en `tests/db/catalog_core.test.ts`: `un negocio nuevo nace con IVA 16 %, IVA 0 % y Exento`; `dueño y gerente tienen catalog.manage, cajero y mesero no`; `un miembro lee el catálogo de su negocio y no el de otro`; `un cajero no puede insertar categorías, impuestos ni productos`; `un producto no puede apuntar a una categoría o impuesto de otro negocio` (error de clave foránea); `rate_bps y base_price_cents negativos se rechazan`; `exempt exige rate_bps = 0`; `nombre vacío o de más de 120 caracteres se rechaza`; `un negocio existente antes de la migración recibe el permiso y los impuestos` (simular insertando el negocio con el disparador desactivado en una transacción de prueba o ejecutando la función de relleno directamente).
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_core.test.ts` — Expected: FAIL (tablas inexistentes).
- [ ] **Step 3: Write `0010_catalog_core.sql`** con las tres tablas (`unique (org_id, id)`, claves foráneas compuestas, checks de nombre/importes/`kind`), RLS (select por `org_id in (select auth_org_ids())`, insert/update por `has_permission(org_id, 'catalog.manage')`, sin delete para `products`; delete permitido en `categories` y `taxes` solo si no están en uso gracias a `on delete restrict`), grants explícitos a `authenticated`, la clave del permiso, `seed_catalog_defaults()` con su disparador en `orgs` y el relleno (idempotente).
- [ ] **Step 4: Wire the isolation gate**: añadir las tres tablas a `seedOrgData`; ejecutar `npx supabase db reset` y `npx vitest run tests/db` — Expected: PASS, incluida la compuerta de aislamiento y la de privilegios.
- [ ] **Step 5: Commit** `feat: esquema base del catálogo y permiso catalog.manage`.

### Task 2: Modificadores y precios por sección (esquema)

**Files:**
- Create: `supabase/migrations/0011_catalog_modifiers.sql`, `tests/db/catalog_modifiers.test.ts`
- Modify: `tests/db/isolation.test.ts` (`seedOrgData`: `modifier_groups`, `modifier_sections`, `modifiers`, `section_prices`, `product_modifier_groups`)

**Interfaces:**
- Consumes: `products` de Task 1.
- Produces: `modifier_groups(min_select, max_select)` con `min_select <= max_select`; `modifier_sections(group_id)`; `modifiers(group_id, section_id null, price_cents)` con clave foránea compuesta `(org_id, group_id, section_id)` hacia `modifier_sections` (la sección debe ser del mismo grupo); `section_prices(product_id, group_id, section_id, price_cents)` con clave primaria `(product_id, section_id)`; `product_modifier_groups(product_id, group_id, sort_order)`.

- [ ] **Step 1: Write the failing tests**: `min_select mayor que max_select se rechaza`; `una opción no puede usar una sección de otro grupo`; `no se puede ligar un grupo de otro negocio a un producto`; `un cajero no puede escribir en ninguna de estas tablas y un miembro las lee`; `section_prices rechaza precios negativos y secciones sin grupo ligado al producto` (el grupo de la sección debe estar en `product_modifier_groups` del producto).
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_modifiers.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0011_catalog_modifiers.sql`** con las cinco tablas, claves compuestas, checks, RLS y grants como en Task 1; la regla "sección con grupo ligado" como clave foránea compuesta `(org_id, product_id, group_id)` hacia `product_modifier_groups`.
- [ ] **Step 4: Wire the isolation gate** (filas de siembra) y correr `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: esquema de modificadores y precios por sección`.

### Task 3: Promociones (esquema)

**Files:**
- Create: `supabase/migrations/0012_catalog_promotions.sql`, `tests/db/catalog_promotions.test.ts`
- Modify: `tests/db/isolation.test.ts` (`seedOrgData`: `promotions`, `promotion_targets`)

**Interfaces:**
- Produces: `promotions(kind in ('x_for_y','n_for_price'), buy_qty, pay_qty, qty, price_cents, days_of_week smallint[] , time_from, time_to, valid_from, valid_to, priority, combinable, active)` y `promotion_targets(promotion_id, product_id, section_id null)`.

- [ ] **Step 1: Write the failing tests**: `x_for_y exige buy_qty > pay_qty >= 1 y no admite qty ni price_cents`; `n_for_price exige qty >= 2 y price_cents >= 0`; `days_of_week no puede estar vacío ni tener valores fuera de 1 a 7`; `time_from debe ser menor que time_to cuando ambos existen` y `valid_from no puede ser posterior a valid_to`; `un objetivo no puede apuntar a un producto de otro negocio`; `un cajero no escribe y un miembro lee`.
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_promotions.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write `0012_catalog_promotions.sql`** con checks por `kind`, RLS y grants como en las tareas anteriores.
- [ ] **Step 4: Wire the isolation gate**, `npx supabase db reset` + `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: esquema de reglas de promociones`.

### Task 4: Lógica pura: dinero, precio de línea y validaciones

**Files:**
- Create: `src/lib/catalog/money.ts`, `src/lib/catalog/pricing.ts`, `src/lib/catalog/validate.ts`, `tests/lib/catalog-money.test.ts`, `tests/lib/catalog-pricing.test.ts`, `tests/lib/catalog-validate.test.ts`

**Interfaces:**
- Produces:
  - `parsePesosToCents(input: string): number | null` — acepta "55", "55.5", "55.50", "55,50"; rechaza vacío, negativos, notación científica, más de 2 decimales y valores sobre 9 999 999.99.
  - `formatCents(cents: number, locale: "es" | "en"): string` — pesos mexicanos.
  - `type ProductPricing = { baseCents: number; sectionPrices: Record<string, number> }`, `type OptionRef = { sectionId: string | null; priceCents: number }`.
  - `optionPrice(option: OptionRef, pricing: ProductPricing): number` — lanza `MissingSectionPriceError` si la sección no tiene precio.
  - `priceLine(pricing: ProductPricing, options: OptionRef[]): number`.
  - `validateName(name: string): string | null` (devuelve el nombre recortado o `null` si es vacío o de más de 120).
  - `validateGroup(g: { minSelect: number; maxSelect: number }): boolean`.
  - `missingSectionPrices(sectionIdsRequired: string[], priced: string[]): string[]`.
  - `validatePromotion(p: PromotionInput): PromotionError[]` con los mismos checks de Task 3 (tipo y parámetros, días 1 a 7 no vacíos, `timeFrom < timeTo`, `validFrom <= validTo`).

- [ ] **Step 1: Write the failing tests**: `parsePesosToCents("55") === 5500`, `"55.5" → 5550`, `"55,50" → 5550`, `"-5" → null`, `"1e3" → null`, `"" → null`, `"55.555" → null`; `priceLine`: quesadilla de sección verde $40 + guisado extra de sección verde +$10 + crema +$8 = 5800 centavos; pambazo de sección negra $75 (7500); sin precio de sección lanza `MissingSectionPriceError`; `missingSectionPrices(["negra","roja"],["negra"]) → ["roja"]`; `validatePromotion` rechaza 3x2 con `buyQty <= payQty`, días vacíos y horario invertido.
- [ ] **Step 2: Run** `npx vitest run tests/lib/catalog-*.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** las funciones en los tres archivos (funciones puras, sin acceso a base de datos).
- [ ] **Step 4: Run** `npx vitest run tests/lib` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: lógica pura del catálogo (dinero, precio de línea, validaciones)`.

### Task 5: Servicio y acciones: categorías, impuestos y opciones

**Files:**
- Create: `src/lib/catalog/context.ts`, `src/lib/catalog/service-core.ts`, `src/lib/catalog/service-options.ts`, `src/app/catalog/actions.ts`, `tests/db/catalog_service_core.test.ts`

**Interfaces:**
- Consumes: Tasks 1-4; `resolveSessionContext` y `can` de `src/lib/auth`.
- Produces:
  - `type CatalogCtx = { db: SupabaseClient; orgId: string }`; `type CatalogResult<T> = { ok: true; data: T } | { ok: false; error: "unauthenticated" | "forbidden" | "invalid" | "not_found" | "conflict" | "failed" }`.
  - `requireCatalogCtx(): Promise<CatalogResult<CatalogCtx>>` en `context.ts`: resuelve la sesión, exige `catalog.manage` y devuelve el cliente con la sesión del que llama (RLS activa).
  - `service-core.ts`: `listCategories`, `createCategory`, `updateCategory`, `moveCategory(ctx, id, "up" | "down")`, `setCategoryActive`; `listTaxes`, `createTax`, `updateTax`.
  - `service-options.ts`: `listGroups`, `createGroup`, `updateGroup`, `createSection`, `renameSection`, `createModifier`, `updateModifier`, `setModifierActive`, `moveSection`, `moveModifier`.
  - Acciones de servidor en `actions.ts` que llaman `requireCatalogCtx()` antes de cada función de servicio.

- [ ] **Step 1: Write the failing tests** (`tests/db/catalog_service_core.test.ts`, contra la base local con `createOrgWithOwner`): `un cajero que llama una acción recibe forbidden y no se escribe nada`; `crear, renombrar, ordenar y ocultar una categoría`; `moveCategory intercambia el orden con la vecina y no sale del rango`; `no se puede crear un impuesto exento con tasa distinta de cero`; `un grupo con minSelect > maxSelect devuelve invalid`; `una opción con sección de otro grupo devuelve invalid`; `todo lo creado por el negocio A es invisible para el B`.
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_service_core.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** los módulos; las funciones de servicio validan con `validate.ts` antes de escribir y traducen errores de Postgres (23503, 23505, 23514, 42501) a `CatalogResult`.
- [ ] **Step 4: Run** `npx vitest run tests/db` — Expected: PASS (suite completa).
- [ ] **Step 5: Commit** `feat: servicio de categorías, impuestos y opciones`.

### Task 6: Servicio y acciones: productos, precios por sección y copiar precios

**Files:**
- Create: `src/lib/catalog/service-products.ts`, `tests/db/catalog_service_products.test.ts`
- Modify: `src/app/catalog/actions.ts`

**Interfaces:**
- Consumes: Tasks 4-5.
- Produces: `listProducts(ctx)`, `getProduct(ctx, id)` (con grupos, secciones y precios), `createProduct`, `updateProduct`, `setProductActive(ctx, id, active)` (al activar comprueba con `missingSectionPrices` y devuelve `{ ok: false, error: "invalid", missing: string[] }`), `setProductGroups(ctx, productId, groupIds: string[])`, `setSectionPrices(ctx, productId, prices: { groupId: string; sectionId: string; priceCents: number }[])`, `copySectionPrices(ctx, fromProductId, toProductId)`.

- [ ] **Step 1: Write the failing tests**: `activar un producto con grupo por sección y una sección sin precio devuelve invalid y lista la sección faltante`; `con todos los precios se activa`; `copySectionPrices copia solo los grupos que ambos productos comparten`; `quitar un grupo de un producto elimina sus precios de sección`; `un producto con base 0 y guisado de $40 calcula 4000 con priceLine usando los precios leídos de la base`; `un cajero no puede crear productos`.
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_service_products.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** el servicio y las acciones.
- [ ] **Step 4: Run** `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: servicio de productos y precios por sección`.

### Task 7: Servicio y acciones: promociones

**Files:**
- Create: `src/lib/catalog/service-promotions.ts`, `tests/db/catalog_service_promotions.test.ts`
- Modify: `src/app/catalog/actions.ts`

**Interfaces:**
- Produces: `listPromotions`, `createPromotion(ctx, input: PromotionInput, targets: { productId: string; sectionId: string | null }[])`, `updatePromotion`, `setPromotionActive`, `setPromotionTargets`.

- [ ] **Step 1: Write the failing tests**: `crear el 3x2 de pambazos de miércoles y jueves`; `crear 3 por $100 en quesadillas de sección verde con objetivo de sección`; `una promoción con días vacíos o horario invertido devuelve invalid sin escribir`; `un objetivo con producto de otro negocio devuelve invalid`; `un cajero no puede crear promociones`.
- [ ] **Step 2: Run** `npx vitest run tests/db/catalog_service_promotions.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** servicio y acciones (validación con `validatePromotion` antes de escribir; objetivos e inserción de la promoción en una sola transacción mediante una función SQL `create_promotion_with_targets` si el cliente no puede agruparlas; en ese caso añadir la migración `0013_...` con `revoke`/`grant` explícitos y su entrada en `AUTHENTICATED_FUNCTIONS`).
- [ ] **Step 4: Run** `npx vitest run tests/db` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: servicio de reglas de promociones`.

### Task 8: Imágenes (bucket, subida y borrado)

**Files:**
- Create: `supabase/migrations/0014_catalog_storage.sql` (número según la siguiente libre), `src/lib/catalog/images.ts`, `tests/lib/catalog-images.test.ts`, `tests/db/catalog_storage.test.ts`
- Modify: `package.json` (añadir `sharp`), `src/app/catalog/actions.ts`

**Interfaces:**
- Produces: `processImage(input: Buffer, mime: string): Promise<{ webp: Buffer; width: number; height: number }>` (valida tipo real con `sharp`, no solo la extensión; rechaza SVG, vacíos y más de 5 MB; reduce a máximo 800 px); `uploadCatalogImage(orgId: string, file: Buffer, mime: string): Promise<CatalogResult<{ path: string }>>` (cliente administrador, ruta `org_id/<uuid>.webp`); `deleteCatalogImage(path: string): Promise<void>`; acciones `setProductImage(productId, formData)`, `setCategoryImage(categoryId, formData)` con comprobación de `catalog.manage`, que borran el archivo anterior y devuelven `{ ok: false, error: "invalid" }` sin tocar el producto si la imagen es inválida.

- [ ] **Step 1: Write the failing tests**: `una imagen de 2000x1000 queda en 800x400 y es WebP`; `un archivo de texto renombrado .jpg se rechaza`; `un SVG se rechaza`; `un archivo vacío y uno de 6 MB se rechazan`; en `catalog_storage.test.ts`: `el bucket catalog existe y es de lectura pública`; `un usuario del negocio A con su sesión no puede subir ni borrar en la carpeta del negocio B ni en la suya (solo el servidor escribe)`; `cambiar la foto de un producto borra el archivo anterior`.
- [ ] **Step 2: Run** `npx vitest run tests/lib/catalog-images.test.ts tests/db/catalog_storage.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** la migración del bucket (público, sin políticas de escritura para `authenticated`), `images.ts` con `sharp` y las acciones; `npm install sharp`.
- [ ] **Step 4: Run** `npx vitest run` — Expected: PASS, incluida la compuerta de aislamiento.
- [ ] **Step 5: Commit** `feat: imágenes del catálogo en Storage`.

### Task 9: Pantallas: sección Catálogo, categorías e impuestos

**Files:**
- Create: `src/app/catalog/layout.tsx`, `src/app/catalog/page.tsx` (lista de pasos guiados), `src/app/catalog/categories/page.tsx`, `src/app/catalog/taxes/page.tsx`, componentes en `src/app/catalog/_components/`
- Modify: `src/app/dashboard/page.tsx` (enlace a Catálogo para quien tenga `catalog.manage`), `src/i18n/messages/es.json`, `src/i18n/messages/en.json`, `src/proxy.ts` solo si hace falta proteger la ruta.

**Interfaces:**
- Consumes: Task 5 (acciones y servicio).
- Produces: navegación de la sección con pestañas (Productos, Categorías, Opciones, Impuestos, Promociones) que usarán las Tasks 10-12; componente `CatalogNav`; claves de traducción `catalog.*` con las mismas llaves en es y en.

- [ ] **Step 1: Write the failing test**: `tests/i18n/messages.test.ts` ya exige llaves idénticas; añadir primero las llaves `catalog.*` solo a `es.json` y comprobar que falla; `tests/app/catalog-guard.test.ts`: la función pura `canSeeCatalog(permissions: string[]): boolean` devuelve `true` solo con `catalog.manage`.
- [ ] **Step 2: Run** `npx vitest run tests/i18n tests/app` — Expected: FAIL.
- [ ] **Step 3: Implement** el diseño, las pantallas de categorías (crear, renombrar, subir, bajar, ocultar, imagen) e impuestos (lista y edición), la lista de pasos para un catálogo vacío y las llaves en ambos idiomas; sin el nombre del producto fijo en componentes.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: todo PASS y sin errores.
- [ ] **Step 5: Commit** `feat: pantallas de catálogo, categorías e impuestos`.

### Task 10: Pantalla de opciones (grupos, secciones y opciones)

**Files:**
- Create: `src/app/catalog/options/page.tsx`, `src/app/catalog/options/_components/*`
- Modify: `es.json`, `en.json`

**Interfaces:**
- Consumes: `service-options` vía acciones de Task 5; `CatalogNav` de Task 9.

- [ ] **Step 1: Write the failing test**: llaves nuevas solo en `es.json` (falla la paridad); prueba de la función pura `describeSelection(min: number, max: number, locale): string` ("Obligatorio, elige 1", "Opcional, hasta 10") en `tests/lib/catalog-describe.test.ts`.
- [ ] **Step 2: Run** `npx vitest run tests/i18n tests/lib/catalog-describe.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** la pantalla con crear grupo, secciones y opciones, mínimo y máximo, activar y ordenar con botones, y los textos en ambos idiomas.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pantalla de opciones del catálogo`.

### Task 11: Pantallas de productos (lista, formulario, cuadrícula de precios, copiar, foto)

**Files:**
- Create: `src/app/catalog/products/page.tsx`, `src/app/catalog/products/[id]/page.tsx`, `src/app/catalog/products/_components/*`
- Modify: `es.json`, `en.json`

**Interfaces:**
- Consumes: Tasks 4, 6 y 8 (`parsePesosToCents`, `formatCents`, `setProductGroups`, `setSectionPrices`, `copySectionPrices`, `setProductImage`).

- [ ] **Step 1: Write the failing test**: paridad de llaves; `tests/lib/catalog-grid.test.ts` para la función pura `buildPriceGrid(sections, prices): GridRow[]` (filas por sección con precio o `null`) y `gridToPayload(rows): { sectionId; priceCents }[]` que rechaza celdas inválidas con `parsePesosToCents`.
- [ ] **Step 2: Run** `npx vitest run tests/i18n tests/lib/catalog-grid.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** lista agrupada por categoría con miniatura, búsqueda e interruptor de activo; formulario con precio en pesos, impuesto, claves SAT, grupos, cuadrícula de precios por sección, botón "copiar precios de otro producto", subida de foto con el aviso de la Task 8 y mensaje de secciones faltantes al intentar activar.
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pantallas de productos`.

### Task 12: Pantalla de promociones

**Files:**
- Create: `src/app/catalog/promotions/page.tsx`, `src/app/catalog/promotions/_components/*`
- Modify: `es.json`, `en.json`

**Interfaces:**
- Consumes: Task 7 (servicio y acciones) y `validatePromotion` de Task 4.

- [ ] **Step 1: Write the failing test**: paridad de llaves; `tests/lib/catalog-promo-form.test.ts` para `promotionFormToInput(form): { input: PromotionInput; errors: PromotionError[] }` con días como casillas, horas "HH:MM" y fechas opcionales.
- [ ] **Step 2: Run** `npx vitest run tests/i18n tests/lib/catalog-promo-form.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** la pantalla (lista, formulario con tipo, parámetros, días, horario, fechas, prioridad, combinable y objetivos con sección opcional) y el aviso en pantalla de que "las promociones se aplican con la caja".
- [ ] **Step 4: Run** `npx vitest run`, `npm run build`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pantalla de promociones`.

### Task 13: Script de datos de prueba de Mary Kekas

**Files:**
- Create: `scripts/seed/marykekas.ts`, `scripts/seed/marykekas.data.ts`, `scripts/seed/seed.env.example`, `tests/db/seed_marykekas.test.ts`
- Modify: `package.json` (script `seed:marykekas` con `tsx`; dependencia de desarrollo `tsx`), `.gitignore` si hace falta

**Interfaces:**
- Consumes: Tasks 5-8 (servicio con `CatalogCtx` de cliente administrador), `loadLocalEnv` de `tests/db/helpers/local-env.ts` (o una copia de la guardia en `scripts/seed/` para no importar desde pruebas).
- Produces: `seedMaryKekas(opts: { fetchImage?: (url: string) => Promise<Buffer | null> }): Promise<{ orgId: string }>`; datos tipados con el apéndice del spec (4 categorías, 6 productos, grupo Guisado con 4 secciones y 15 opciones, grupo Guisado extra con `min_select = 0` y `max_select = 10`, grupo Complementos extra de +800, 3 bebidas de 3500, 2 promociones: 3x2 en pambazos miércoles y jueves; 3 por $100 en quesadillas de sección verde martes y miércoles).

- [ ] **Step 1: Write the failing tests** (`tests/db/seed_marykekas.test.ts`, con `fetchImage` simulado): `crea 4 categorías, 6 productos de comida y 3 bebidas`; `los precios por sección coinciden con el apéndice (quesadilla verde 4000, pambazo negra 7500)`; `correrlo dos veces no duplica nada`; `se niega a correr cuando la URL de Supabase no es local`; `si fetchImage devuelve null el producto queda sin foto y el script termina bien`; `el dueño de prueba puede leer el catálogo y un cajero no puede editarlo`.
- [ ] **Step 2: Run** `npx vitest run tests/db/seed_marykekas.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** el script y los datos; las credenciales del dueño de prueba salen de `scripts/seed/seed.env.example` (valores de ejemplo, no reales); las fotos se bajan de `https://marykekas.com/img/...` al correr y pasan por `processImage`; imprime un resumen sin credenciales.
- [ ] **Step 4: Run** `npx vitest run`; después `npm run seed:marykekas` contra el Supabase local — Expected: resumen sin errores; segunda corrida sin cambios.
- [ ] **Step 5: Commit** `feat: script de datos de prueba de Mary Kekas`.

### Task 14: Recorrido manual, documentación y cierre del bloque

**Files:**
- Modify: `PROJECT_CONTEXT.md`, `docs/HISTORIAL.md`, `docs/PRE_PRODUCCION.md`
- Create: `docs/RECORRIDO_BLOQUE_2.md` (lista de lo verificado a mano)

- [ ] **Step 1:** `npx supabase db reset`, `npm run seed:marykekas`, `npm run dev` y recorrer en el navegador integrado con el dueño de prueba: ver las 4 categorías, abrir un producto y su cuadrícula de precios, cambiar el precio de la sección verde, copiar precios, subir y quitar una foto, crear una promoción, y crear un negocio nuevo desde cero (registro → lista de pasos → categoría → grupo → producto). Verificar también en inglés y con tema oscuro, y con un cajero (sin acceso a Catálogo). Registrar en `docs/RECORRIDO_BLOQUE_2.md` qué se probó y qué falló o quedó sin probar.
- [ ] **Step 2:** `npm test` (dos veces), `npm run build`, `npm run lint` — Expected: sin errores; anotar los conteos.
- [ ] **Step 3:** Actualizar `PROJECT_CONTEXT.md` (estado del Bloque 2 y siguiente paso: bloque de caja), añadir una línea a `docs/HISTORIAL.md`, y añadir a `docs/PRE_PRODUCCION.md` lo nuevo (bucket `catalog` y su política en el proyecto alojado, claves SAT obligatorias para CFDI, `sharp` en el despliegue, el script de datos de prueba no se despliega).
- [ ] **Step 4: Commit** `docs: cierre del bloque 2`.

---

## Autorevisión del plan

- **Cobertura de la especificación:** §1 datos → Tasks 1-3 y 4; permisos e impuestos por defecto → Task 1; §2 pantallas → Tasks 9-12; imágenes → Tasks 8 y 11; datos de prueba → Task 13; pruebas y recorrido manual → todas y Task 14; fuera de alcance respetado.
- **Consistencia de tipos:** `CatalogCtx`, `CatalogResult`, `PromotionInput`, `ProductPricing` y `OptionRef` se definen en Tasks 4-5 y se usan con el mismo nombre en 6-13.
- **Review Focus:** cada línea tiene su prueba en la tarea indicada.
