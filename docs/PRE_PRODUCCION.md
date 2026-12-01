# Requisitos previos a producción (Bloques 1, 2, 3A, 3B, 4, 5, Dispositivos, Impresión, Cocina, Personalización y Reportes)

Lista consolidada de lo que debe resolverse antes de publicar. Fuente entre paréntesis (informe de la tarea). Los informes originales viven en `.superpowers/` (no versionado).

## BLOQUEOS DE DESPLIEGUE

- [ ] Send-Email hook en el proyecto alojado que rechace el dominio interno `@staff.invalid`; sin él una cuenta interna puede pedir OTP/recuperación y adivinar el código desde fuera de la caja (T5).
- [ ] Dimensionar el límite de verificaciones de GoTrue (`token_verifications`): cada entrada con PIN consume una, todas salen de la IP del servidor; el valor de fábrica (30 cada 5 min) no alcanza para un cambio de turno (T5).
- [ ] Confirmar en el alojado el disparador `users_guard_staff` sobre `auth.users` y que `revoke_staff_sessions` puede borrar de `auth.sessions`: correr `tests/db/pin_access.test.ts` contra un proyecto de pruebas (T5).
- [ ] Decidir confirmación de correo en el alojado (la app soporta ambos modos; en local está desactivada) (T4).
- [ ] Longitud mínima de contraseña 8 en el alojado (T4).
- [ ] Configurar límites de tasa de Auth y CAPTCHA en el alojado (T4).
- [ ] NUNCA correr `supabase config push` con los valores locales (`sign_in_sign_ups = 10000`, `token_verifications = 10000`): reescribir el comentario o usar `[remotes.prod]` (T4, T3).
- [ ] `PIN_PEPPER` y `DEVICE_COOKIE_SECRET`: aleatorios, mínimo 32 caracteres, solo servidor. Cambiar `PIN_PEPPER` invalida todos los PIN; cambiar `DEVICE_COOKIE_SECRET` desvincula todas las cajas (T5).
- [ ] Tope de sesión en el alojado igual que en local: `timebox = 12h`, `inactivity_timeout = 8h` (`config.toml` no configura producción) (T5).
- [ ] `enable_manual_linking = false` y accesos por teléfono y anónimos desactivados (T5).
- [ ] Dominio interno `staff.invalid` coincide entre `src/config/app.ts` y el SQL de la migración 0005 (`tests/config/staff-domain.test.ts` lo vigila) (T5).
- [ ] Privilegios por defecto de objetos creados por `supabase_admin` en `public` (los creados desde el dashboard nacen abiertos): revisar y revocar (T3).
- [ ] Vistas nuevas necesitan cobertura de aislamiento añadida a mano en las pruebas (T3).
- [ ] JWT ya emitido sigue valiendo hasta 1 h contra la API de datos aunque se revoque la sesión; acortar exige bajar `jwt_expiry` o comprobar sesión en RLS (T5).
- [ ] Vinculación de caja solo en el proxy de Next: un token exfiltrado funciona contra GoTrue/PostgREST hasta revocar o 1 h (T5).

## REQUISITOS PARA EL BLOQUE DE VENTAS

- [x] El recibo de autorización no está atado a la venta objetivo: RESUELTO en el Bloque 3A (columna `subject_id`; el recibo se canjea en la misma transacción que la operación y el diálogo muestra qué línea o cuenta se anula). Para cancelar una cuenta el recibo lleva además la versión de la cuenta que vio el gerente (columna `subject_version`, migración 0022): si la cuenta cambia después de autorizar, la base lo rechaza (T6, revisión final del 3A).
- [ ] El MOTIVO de una anulación o cancelación no está atado al recibo en la base: solo lo compara la pantalla. Un cajero que llame a la acción directamente puede guardar un motivo distinto del que vio el gerente (no cambia qué se anula ni quién autorizó). Si se quiere cerrar: guardar el motivo, o su huella, en `pin_authorizations` (revisión final del 3A).
- [ ] Recibo no canjeado queda legible por quien tenga `staff.manage` (`authorizeWithManagerPin`) (T6).
- [ ] Usuarios con correo en varios negocios no tienen selección de negocio actual para autorizar (T6). Relacionado (M4 de la revisión final del 3A): las acciones de caja (`src/app/caja/orders-actions.ts`) aceptan un `orgId` opcional y el diálogo de autorización (`src/lib/auth/authorize.ts`) no; hoy ninguna pantalla de caja lo pasa, así que ambos resuelven el mismo negocio. Antes de que una pantalla lo pase, hay que pasarlo también a `authorizeAction` (o quitar el parámetro), o el recibo saldría de otro negocio y la anulación respondería `forbidden`.
- [ ] Crecimiento de `access_log` en las rutas de fallo; falta índice `(org_id, created_at)` en `pin_authorize_failures` (T6).
- [ ] Función de folio e inmutabilidad de ventas se implementan con la tabla `orders` (plan del Bloque 1).
- [ ] Las promociones solo se guardan, no se aplican: el bloque de ventas debe implementarlas (Bloque 2).
- [ ] `days_of_week` es ISO 1=lunes..7=domingo (`getDay` de JS usa 0=domingo); horas y fechas no llevan zona horaria: evaluar en hora local del negocio, `valid_to` inclusivo (Bloque 2).
- [ ] `priority` y `combinable` de las promociones aún no tienen semántica definida (Bloque 2).
- [ ] La regla "activar exige precio en cada sección de cada grupo asociado" vive solo en la capa de servicio (un llamador confiable con `catalog.manage` vía PostgREST podría saltarla): el bloque de ventas debe manejar `MissingSectionPriceError` a la defensiva (Bloque 2).
- [ ] El negocio, dueño y fotos de prueba sembrados persisten en la base local (Bloque 2).

## PENDIENTES MENORES / DECISIONES DE PRODUCTO

- [ ] Dueño que atiende su propia caja: el bloqueo de 2 min inactivos le cierra la sesión; sin salida definida (p. ej. cuenta interna de cajero) (T5).
- [ ] El tope 12 h / 8 h también aplica a dueños y gerentes: reingresan con correo cada turno (T5).
- [ ] PIN de 4 dígitos agotable en ~7 días con 5 intentos/5 min; considerar bloqueo progresivo o alerta al dueño (T5).
- [ ] Un cajero puede bloquear la autorización de un gerente hasta 24 h; el dueño no puede limpiar el bloqueo ni recibe alerta (T6).
- [ ] La migración 0008 borra los PIN de autorización existentes de gerentes/dueños y exige que midan exactamente 6 dígitos: avisar en notas de versión (T6).
- [ ] La re-verificación de contraseña al fijar PIN no tiene límite de intentos a nivel de app (T6).
- [ ] `no_permission` vs `invalid` revela el rol del objetivo (T6).
- [ ] No hay límite por IP ni a nivel de app en `unlockWithPin`; 5 PIN erróneos bloquean 5 min a un empleado para quien tenga la cookie de la caja (revisión final).
- [ ] `enable_signup` sigue en true en el alojado: el disparador de la migración 0005 es lo que protege el dominio interno reservado, así que 0005 debe estar aplicada antes de abrir registros (revisión final).
- [ ] `src/proxy.ts` construye su propio cliente admin: `SUPABASE_SERVICE_ROLE_KEY` debe estar en el entorno de ejecución del despliegue; considerar extraer una fábrica común (revisión final).
- [ ] La migración 0007 deja `register_pin_failure_as` sin uso (retirarla en una migración posterior); el comentario de 0001 sobre `unique(org_id, pin_hash)` quedó desactualizado desde 0008 (revisión final).
- [ ] Otros menores de T5: usuario auth huérfano (sin sesiones desde la migración 0009, pero la cuenta interna sigue existiendo) al borrar membresía por cliente; inundación de escritura en `log_email_login`; cookie de caja no revocable individualmente y sobrevive a la baja de quien vinculó; contador de bloqueo nunca decae; `unlockWithPin` no revalida sucursal; bloqueo por inactividad lo dispara el navegador (T5).
- [ ] Menores de T4: enumeración de cuentas por mensaje `signInFailed`; límite de tasa por IP compartido desde el servidor Next; `btrim` no cubre NBSP/ancho cero en nombres (importa en tickets); constantes 120/8 duplicadas; sin pista de reenvío en estado `confirmEmail` (T4).
- [ ] Menores de T3/T2: huérfanos si falla el setup parcial (`helpers.ts`); guardia de entorno local solo por hostname; claves de permiso nuevas necesitan relleno para dueños (T3, T2).
- [ ] Menores de T1: sin `prefers-color-scheme` por defecto; regla turbopack en `next.config.ts` rompe con `--webpack`; páginas dinámicas (cookie de idioma) (T1).
- [ ] Hallazgo cosmético D del Bloque 1: el panel muestra los enlaces Empleados y Permisos a un cajero, y las pestañas del catálogo se pintan en la pantalla de sin acceso.
- [ ] Pruebas manuales: la interfaz del Bloque 1 NUNCA se ejercitó completa a mano en navegador (el catálogo del Bloque 2 sí: ver docs/RECORRIDO_BLOQUE_2.md). Cubierto solo por pruebas automáticas (511 pasan, 21 omitidas) y compilación; sin verificar en navegador: flujo de registro/confirmación, entrada con PIN, limpieza de cookies del proxy, bloqueo por inactividad y pantalla de autorización (T4, T5).

## BLOQUE 2 (CATÁLOGO): REQUISITOS DE DESPLIEGUE Y MENORES

- [ ] Bucket `catalog` y su política en el proyecto alojado: la migración lo crea con `on conflict do nothing`, así que NO corrige un bucket que ya exista hecho a mano (revisar que sea público de lectura, tope y tipos permitidos). No debe haber políticas de escritura para clientes: todo se sube/borra desde el servidor con la llave de servicio (Bloque 2).
- [ ] `max_rows` del API de datos en el alojado debe ser >= 1000: el código pagina de 1000 en 1000 (local usa `max_rows = 1000`); un valor menor truncaría catálogos grandes en silencio (Bloque 2).
- [ ] `sharp`: confirmar que los binarios precompilados existen para el runtime alojado (Vercel/Cloudflare); en Cloudflare Workers `sharp` no corre y habría que cambiar el procesado de imágenes (Bloque 2).
- [ ] Claves SAT (producto y unidad) son opcionales en el catálogo pero OBLIGATORIAS para el bloque de CFDI: exigirlas o completarlas antes de timbrar (Bloque 2).
- [ ] El límite de cuerpo de las acciones de servidor (`experimental.serverActions.bodySizeLimit = "6mb"`, pensado para fotos de hasta 5 MB) aplica a TODAS las acciones de la app, no solo a las de imágenes (Bloque 2).
- [ ] El UUID del negocio aparece en las URL públicas de las fotos (`.../catalog/<org_id>/<archivo>.webp`): no es secreto, pero no debe tratarse como tal (Bloque 2).
- [ ] El script de datos de prueba (`scripts/seed/`) y `tsx` no se despliegan ni se corren contra el alojado (el script rechaza URLs no locales). Volver a correrlo revierte ediciones manuales a los productos sembrados y no actualiza elementos que ya existen por nombre (Bloque 2).
- [ ] Claves de permiso nuevas (`catalog.manage`) no se otorgan solas a dueños existentes: toda clave nueva necesita relleno explícito en una migración para los negocios ya registrados (Bloque 2; ya anotado en T3/T2).
- [ ] Escrituras de varios pasos no atómicas (`setProductGroups`, `createSection` + desactivación, edición de promoción = update + borrar/insertar en `setPromotionTargets`, `moveInList`): pasarlas a funciones SQL transaccionales antes de producción (Bloque 2).
- [ ] Storage puede acumular archivos huérfanos (carreras al reemplazar/quitar, compensación fallida): añadir un barrido periódico (Bloque 2).
- [ ] Sin tope de decodificaciones `sharp` concurrentes: fijar `sharp.concurrency` o un semáforo (Bloque 2).
- [ ] Añadir una prueba de que `anon` y `authenticated` no pueden llamar `createSignedUploadUrl`/TUS/S3 sobre el bucket `catalog` (Bloque 2).
- [ ] Revisar en navegador el remontaje/avisos tras las rondas de correcciones: aviso de desactivado, "precios guardados", promociones "regla guardada, productos no" (Bloque 2).
- [ ] Recorrido manual del Bloque 2: ver `docs/RECORRIDO_BLOQUE_2.md` (lo no probado y los hallazgos están ahí).

## BLOQUE 3A (cuentas y turnos) — requisitos y pendientes

- [ ] **Multi-sucursal (Fase 3):** las funciones de escritura del 3A que solo reciben el negocio (`add_cash_movement`, `add_item`, `update_item`, `remove_item`, `send_to_kitchen`, `void_item`, `cancel_order`) no verifican la sucursal de la caja; los permisos son por negocio. Antes de usar más de una sucursal: añadir `p_branch` y comprobarlo contra `orders.branch_id` / `shifts.branch_id` (revisión de la Tarea 7). `close_shift` ya recibe `p_branch` desde la migración 0029.
- [ ] Borrar una sucursal o a un empleado que abrió turnos falla (sin cascada, para no perder historial de efectivo): el personal se desactiva, no se borra; el negocio completo sí se puede borrar (Tarea 2).
- [ ] El filtro de `readDevice` solo verifica la firma de la cookie de la caja: una caja desvinculada sigue operando hasta que la cookie venza (patrón existente del Bloque 1).
- [ ] Sin Realtime: las pantallas consultan cada pocos segundos (`src/lib/orders/poll.ts` es el único punto a cambiar; la pantalla de cocina, cada 4 s). Desde Impresión (fusionada), "Enviar a cocina" y "Cobrar" imprimen la comanda de la ronda en modalidad Impresora; la pantalla de cocina (fusionada a `main`) es la modalidad Tablet.
- [ ] Sondeo: hoy son 3 acciones de servidor cada 5 s por dispositivo abierto en la caja; reducirlo a UNA sola acción que devuelva mesas, cuentas abiertas y turno antes de tener muchos dispositivos.
- [x] Comprobante de gerente atado al objetivo: resuelto en el 3A (columna `subject_id`); el diálogo de autorización muestra qué línea o cuenta se anula. Desde la migración 0022 el comprobante guarda también la versión de la cuenta vista (`subject_version`): `cancel_order` la exige igual a la versión vigente y `void_item` la compara cuando el comprobante la trae.
- [x] Un producto activo de una categoría desactivada ya no se puede agregar a una cuenta (`add_item` y cambio de opciones en `update_item` responden `invalid`; migración 0022).
- [ ] El nombre del grupo de opciones (p. ej. "Guisado", "Complementos extra") no se guarda en la línea: la cuenta lo reconstruye del catálogo. Si la impresión de comandas o tickets necesita fijarlo, añadir una columna snapshot en `order_item_modifiers` (migración).
- [ ] Sin pruebas de componentes (no hay jsdom ni Testing Library): la interfaz de la caja solo se cubre con pruebas de lógica pura, de base de datos y el recorrido manual (`docs/RECORRIDO_BLOQUE_3A.md`).
- [ ] Orden de las opciones en `send_to_kitchen` sale del orden actual del catálogo (no hay posición guardada): si la impresión necesita estabilidad total, añadir columna de posición.
- [ ] `close_shift`: el efectivo contado se limita a $1,000,000.00; un esperado mayor no se puede contar exacto (nota aceptada).
- [ ] Una cuenta cancelada anula todas sus líneas (total $0.00); los reportes del 3B no necesitan filtrar importes de cuentas canceladas, pero sí su estado.

## BLOQUE 3B (cobro, propinas y reembolsos) — requisitos y pendientes

Despliegue y base de datos
- [ ] **HTTPS obligatorio en la red local:** el POS se abre por `http://192.168.x.x`, donde `crypto.randomUUID()` no existe (contexto no seguro). `newRequestId` tiene un respaldo con `crypto.getRandomValues`, pero producción debe servirse por HTTPS (Tarea 8).
- [ ] **Numeración de migraciones:** `0029` (corte por forma de pago) se aplicó en desarrollo DESPUÉS de `0030` a `0032` porque se escribió en otro orden; en una base ya migrada hay que usar `supabase db push --include-all`. En una base nueva el orden de archivos es el correcto. Las funciones redefinidas tras `0029` (`_consume_subject_authorization`, `consume_pin_authorization`, `pay_order`, `refund_order`) viven en `0030` a `0033`; no volver a redefinirlas en una migración con número menor (Tareas 2, 6 y 7).
- [ ] **Validar `branches.timezone` como zona IANA:** hoy se escribe solo con service_role, pero una zona inválida rompería el recálculo de promociones (`_promotion_eval`) y el corte. Añadir un trigger o `check` contra `pg_timezone_names` antes de dar un editor de zona horaria (Tareas 1 y 4).
- [ ] **Selección de negocio sin caja vinculada:** `/settings/tips` y la configuración que resuelve el negocio desde la caja responden `unauthenticated` si no hay caja vinculada y la persona pertenece a varios negocios; falta una pantalla para elegir el negocio (Tarea 9).
- [ ] **Motivos de descuento y de promoción quitada sin check de control en la base:** `apply_discount`, `remove_promotion`, `order_adjustments.reason` y `pin_authorizations.subject_reason` (0024, 0025, 0026) aceptan caracteres de control; desde esta ronda los rechazan las acciones de servidor (`applyDiscountAction`, `removePromotionAction`) y la interfaz, igual que reembolso, referencia y nota del corte. Un cliente que llame a la base directo (service_role o RPC) aún puede guardarlos; si se quiere blindar, migración posterior a 0033 con `create or replace` de ambas funciones y `check` en las dos columnas.
- [ ] **Alcance por sucursal:** las funciones del 3B (`pay_order`, `refund_order`, `apply_discount`, `remove_promotion`, `close_shift`) SÍ comprueban la sucursal (reciben `p_branch`, llaman a `_assert_branch_in_org` y filtran por `orders.branch_id` / `shifts.branch_id`). El hueco real son las funciones de escritura del 3A que solo reciben `p_org` (ver Bloque 3A). Además, en multi-sucursal `listTipMembers` y `close_shift` toman a todos los empleados activos del negocio (las membresías no tienen sucursal) y el corte los marca presentes por defecto.
- [ ] **Folio por sucursal:** el folio se repite entre sucursales (`folio_counters` es uno por sucursal); un reporte del negocio debe identificar la venta por sucursal + folio, no solo por folio.
- [ ] **Reparto de propinas sembrado con service_role:** `shift_tip_shares` se llena dentro de `close_shift`; si alguien inserta reparto con service_role en un turno abierto, el corte falla con 23505 (índice por turno y posición). No sembrar a mano (Tarea 7).
- [ ] `service_role` puede avanzar `folio_counters`, cerrar una cuenta sin turno abierto o saltarse la versión; no se usa desde la aplicación, pero cualquier script de mantenimiento debe pasar por `pay_order`/`refund_order` (Tareas 5 y 7).

Autorización de gerente
- [ ] **`consume_pin_authorization` genérica:** devuelve nulo si el comprobante trae motivo, importe o versión (0030); no sirve para autorizar acciones con importe. Toda acción nueva con importe debe usar `_consume_subject_authorization` con sus nueve argumentos (Tarea 2).
- [ ] **M1, el método del reembolso no está atado al comprobante:** el comprobante de un reembolso autoriza motivo e importe (más propina), pero no la forma de pago ni el reparto importe/propina; un cajero podría cambiarlos entre la autorización y el envío. Requiere una columna nueva en `pin_authorizations` y su uso en `refund_order` (Tarea 6).
- [ ] **`remove_promotion` no ata CUÁL promoción** se quita: el comprobante cubre la cuenta y la versión (Tarea 4, spec).
- [ ] **La repetición idéntica de un cobro o reembolso no vuelve a verificar la autorización:** con el mismo `request_id` y el mismo cuerpo devuelve el resultado guardado sin mirar el comprobante; con otro cuerpo responde `conflict` (Tareas 5 y 6).

Cobro y reembolso
- [ ] **Cobro atómico sin integración bancaria:** el cobro con tarjeta registra monto, propina y referencia que teclea el cajero; no hay conexión con la terminal ni conciliación. La confirmación de la terminal es de la persona (Tarea 5).
- [ ] **Reembolso por monto:** no devuelve inventario y NO valida que haya efectivo suficiente en el cajón; el corte mostrará la diferencia (Tarea 6).
- [ ] **Bloqueo del reembolso tras `failed`:** tras un resultado ambiguo la pantalla bloquea reenviar hasta recargar la venta; se libera con la PRIMERA recarga correcta. Con un reembolso ambiguo todavía en curso en el servidor podría duplicarse; reforzar con una consulta explícita del `request_id` (revisión T12).
- [ ] **Precio promocionable:** `_recalc_order` usa el catálogo vigente en cada recálculo; una promoción editada o un precio cambiado afecta a las cuentas abiertas en su siguiente cambio (Tarea 4). `promotion_removed` es irreversible para esa cuenta.
- [x] **Presentes del reparto marcados a mano (resuelto en el Bloque 4, Tarea 11):** en modo `staff` el corte propone como presentes a quienes checaron dentro del turno de caja (`shift_clocked_members`); quien cierra sigue pudiendo ajustar a mano (decisión de 3B). Sin reloj en la sucursal, sin lectura del reloj o sin nadie que haya checado, se conserva el comportamiento anterior (todos marcados) con un aviso. Queda abierto que lo propuesto es solo una propuesta: la asistencia no se valida contra el reparto.
- [ ] `set_tip_config` limpia el área de empleados cuyas áreas se desactivan en la misma transacción (0033); las áreas no se borran, solo se desactivan (el tope de 20 cuenta también las inactivas).
- [ ] El texto "solo el dueño" de la pantalla de propinas debe seguir al permiso `settings.manage`, que es configurable (revisión T9).
- [ ] Recorrido manual del Bloque 3B: ver `docs/RECORRIDO_BLOQUE_3B.md` (lo no probado y los hallazgos están ahí).

## BLOQUE 4 (reloj checador) — requisitos y pendientes

Límite de intentos del PIN de checada (riesgos aceptados para la Fase 1; revisión de la Tarea 1)
- [ ] **M1, bloqueo de toda la sucursal (DoS):** 10 PIN equivocados en 15 min dejan a la sucursal sin checar hasta que el décimo fallo más reciente cumple 15 min. Bloqueada no se cuentan más fallos, así que basta un fallo cada 1 a 2 min tras vencer el bloqueo para mantenerla bloqueada indefinidamente; con una cookie de vinculación robada se puede hacer a distancia. Hace falta la tableta o su cookie. Valorar un aviso al gerente o un límite por dispositivo, y mostrar `retry_at` en `/checador` (Tarea 6). El reintento legítimo de una checada también responde `locked` mientras dure el bloqueo (el bloqueo se revisa antes del `request_id`).
- [ ] **M3, `forbidden` e `inactive` no cuentan como fallo:** confirman que ese PIN existe en el negocio (persona de otra sucursal o dada de baja). Desde la tableta de la sucursal A se pueden sacar PINs válidos de la sucursal B, sumando los intentos de ambas. Opciones: contar también esos casos como fallo, o aceptarlo junto con "PIN de 4 dígitos adivinable".
- [ ] **M4, `staff.manage` puede descubrir PINs ajenos por la unicidad:** `staff_set_pin`/`staff_upsert` responden `conflict` si el PIN ya lo usa otra persona del negocio (`unique (org_id, clock_pin_hash)`, necesaria para buscar por PIN), sin límite de intentos. Un gerente podría así checar por otra persona sin dejar registro de cambio de PIN. Riesgo aceptado; mitigaciones posibles: auditoría de altas y cambios de PIN, o límite de intentos en esas funciones.

Correcciones de checadas, fotos y presentes del corte (riesgos aceptados para la Fase 1; revisión de la Tarea 2, `0035`). Ya resueltos: el comprobante se ata a la checada (I1), `clock_photo_forget` anota `clock_photo_forgotten` en `access_log` (M6) y `shift_clocked_members` es `volatile` (M8).
- [ ] **M1, autoautorización y horas propias:** nada impide que quien pide y quien autoriza sean la misma membresía, ni que la persona corregida esté enlazada a cualquiera de los dos: un gerente con persona enlazada puede sumarse horas con su propio PIN. Es coherente con el resto del sistema (no hay separación de funciones en ningún flujo). Opción: `forbidden` cuando `staff.membership_id` sea quien pide o quien autoriza.
- [ ] **M2, el reintento caduca al purgarse el comprobante:** cada `pin_authorize` correcto borra los comprobantes del negocio vencidos hace más de un día. Un reintento de `clock_correct` con el mismo `request_id` pasado ese tiempo responde `forbidden` aunque la corrección exista. Falla cerrado; las Tareas 5 y 8 no deben tratar un `forbidden` de reintento como "no se guardó" (recargar el día).
- [ ] **M3, sin cota inferior al agregar y 24 h encadenables:** una checada agregada (`p_entry` nulo) puede ir a cualquier fecha pasada (antes del alta de la persona o en semanas ya exportadas), y como una corrección se puede corregir, N correcciones mueven una hora N×24 h. Cada paso pide comprobante, así que no evade la autorización. Opciones: acotar `p_at >= staff.created_at - 1 día` o medir las 24 h contra la original de la cadena.
- [ ] **M4, una anulación no se deshace:** `void` no se corrige (`invalid`); si se anula por error, la salida es agregar otra checada a esa hora. La Tarea 8 debe explicarlo en la interfaz.
- [ ] **M5, la regla de "dos entradas seguidas" también bloquea pares que ya existían:** al quitar la original se revisa el par que queda alrededor, aunque ese par `in`-`in` ya existiera (p. ej. tras subir `stale_open_hours`). Se rechaza con `conflict` una corrección que no crea el par. Falla cerrado.
- [ ] **M7, persona desactivada que trabajó el turno:** `shift_clocked_members` exige persona activa además de membresía activa; si alguien trabaja el turno y lo dan de baja antes del corte, no aparece en los presentes propuestos (el ajuste manual del corte lo cubre). Decidir si basta la membresía activa.

Resumen semanal y exportación CSV (Tarea 10)
- [ ] **La exportación de CSV no deja registro en `access_log` (candidato):** `exportSummaryCsvAction` y `exportEntriesCsvAction` exigen `clock.export` pero no anotan quién exportó, qué rango ni cuándo; el CSV lleva nombres y horas de personas. Valorar un evento `clock_exported` (membresía, tipo y rango) como el de `clock_photo_forgotten`.

Presentes propuestos del corte (Tarea 11)
- [ ] **Propuesta de presentes depende de la persona activa y enlazada:** quien trabajó el turno y no tiene persona enlazada a su cuenta, o fue dada de baja antes del corte (ver M7), sale desmarcado con la nota "Sin checada en este turno"; el ajuste manual lo cubre. Un turno de caja largo o que cruza dos jornadas propone a todos los que checaron en cualquier momento de él.
- [ ] **El reloj no se relee tras confirmar la revisión:** se vuelve a leer al pulsar "Revisar corte" y, si algo cambió, se pide revisar de nuevo; una checada que entre entre la confirmación y el cierre no cambia lo ya confirmado (la lista marcada es la que se manda a `close_shift`).

Horario, cálculo y checador (riesgos aceptados para la Fase 1; revisión de las Tareas 3 a 5). Ya resueltos: borrar el turno de una persona inactiva y quitar sus turnos por venir al darla de baja (I1), `week_starts_on` fijo una vez creadas semanas (I2), reintento de checada tras foto fallida u olvidada sin `conflict` y sin sobrescribir la foto (I3, M7), `list_present` con la regla de turno de `computeAttendance` y con las inactivas que siguen dentro (I4) y acotado a `stale_open_hours` (M4).
- [ ] **Cookie de vinculación de 1 año sin revocación (M8):** es firmada y sin estado (`src/lib/auth/device.ts`, `verifyDevice`). En `/checador` cookie más PIN bastan para checar, y los PINs los eligen dueño o gerente: con un navegador vinculado se puede checar por otra persona desde fuera del local (la foto es opcional). Valorar vinculaciones con registro en base (revocables), caducidad más corta, o foto obligatoria. Va junto a "PIN de 4 dígitos adivinable".
- [ ] **Cambios a turnos pasados sin rastro (decisión pendiente del Sr Wayne):** `schedule_set_slot` no limita fechas (tampoco ±1 año, M9), así que quien tenga `schedule.manage` puede cambiar o borrar turnos pasados y con eso cambiar retardos y faltas ya calculados, sin dejar registro (las checadas, en cambio, piden comprobante). Opciones: anotar en `access_log` los cambios a turnos con fecha pasada, o rechazar cambios anteriores a hoy menos N días.
- [ ] **Dar de baja no se deshace en el horario:** `staff_set_active(false)` borra los turnos que aún no empiezan (descansos: los de días posteriores a hoy); reactivar no los devuelve, hay que volver a ponerlos.
- [ ] **`sharp` procesa la foto también con la sucursal bloqueada (M6):** `punchAtDevice` convierte la imagen (hasta 5 MB) antes de llamar a `clock_punch`, aunque la respuesta sea `locked`. Con la cookie se puede gastar CPU sin límite. Opciones: consultar el bloqueo antes, o procesar después de un `ok` (cambia el contrato del reintento).
- [ ] **Foto `failed` de la cámara llega como `none`:** si la cámara falla en la tableta (`photoStatusFor` → `failed`), la acción no manda foto ni marca de cámara negada y el servidor guarda `none`. En Checadas no se distingue "sin cámara" de "la cámara falló". Valorar un campo explícito del estado de la foto en `punchAction`.
- [x] **`ThemeToggle` de 30 px (resuelto en la corrección final):** el botón de tema y el selector de idioma miden ahora 44 px de alto (`min-h-11`) en todas las pantallas.
- [ ] **Asignación de turno (M1, M2 de la revisión):** llegar más de `early_clock_in_min` antes de un turno que empieza tras medianoche deja ese turno como falta y suma las horas al día anterior (regla literal del plan); y `lateMin` toma la primera entrada del día aunque caiga fuera de la ventana del turno (una entrada a las 17:30 en un turno de 9 a 17 sale con 510 min de retardo). Decidir si un par encimado con la ventana lo reclama y si el retardo solo cuenta entradas dentro de la ventana.
- [ ] **Emparejado sin corte por `stale_open_hours` (M3):** `computeAttendance` empareja una entrada con una salida agregada 30 h después (30 h trabajadas); `clock_punch` sí corta. Solo pasa con correcciones.
- [ ] **Correcciones en el borde del margen de `attendance_between` (M5):** si una corrección mueve una checada del margen `p_from − 2` fuera de la ventana, la corrección no llega y la original parece efectiva. Solo afecta días fuera del rango salvo pares en el borde.
- [ ] **Horas locales inexistentes o ambiguas en `list_present`:** con cambio de horario, un turno que empieza en la hora que no existe o que se repite se ubica con la regla de Postgres (`at time zone`) y no exactamente con la de `zonedToUtc`; el retardo de Presentes puede diferir unos minutos del de Checadas esa noche.
- [ ] **`presentLate` no distingue una segunda entrada del día (Tarea 7/8):** al volver de comer, `/equipo/presentes` mostraría retardo (la fila de `list_present` solo trae la entrada abierta y se compara contra el inicio del turno) aunque el checador dijo 0. Se arreglaría haciendo que `list_present` indique si es la primera entrada del turno (p. ej. `first_in_of_shift`) y que `presentLate` devuelva 0 si no lo es.

Cierre del Bloque 4 (Tarea 12): lo que queda abierto para producción
- [ ] **HTTPS también por la cámara del checador:** `getUserMedia` solo existe en contexto seguro (HTTPS o `localhost`). Con el checador abierto por `http://192.168.x.x` la cámara no arranca y todos checan sin foto. Sirve la app por HTTPS (ya se pedía por `crypto.randomUUID()`) y **prueba la cámara en la tableta real**: el recorrido (`docs/RECORRIDO_BLOQUE_4.md`, fila 11) no pudo probar la cámara ni la subida de la foto desde el navegador; sigue NO PROBADO.
- [ ] **Aviso de privacidad al empleado por la foto:** la foto de la checada es un dato personal. Antes de usarla, el negocio debe darle al empleado un aviso de privacidad (qué se guarda, para qué —verificar la checada—, quién la ve —quien tiene `clock.view`— y cuánto se conserva) y, si su contador o abogado lo pide, su consentimiento. La foto es opcional para la persona (puede negar la cámara) y se puede borrar foto por foto.
- [ ] **Retención de fotos: borrado automático construido, falta activarlo en producción.** Plazo decidido: mes en curso + 10 días en la zona de la sucursal. La tarea diaria `/api/cron/clock-photos` (Vercel Cron, `vercel.json`) borra el archivo y pone `photo_path` en nulo (`docs/PILOTO.md` 3.7). Falta poner `CRON_SECRET` en el hospedaje y confirmar que corre; sin él responde 503 y la retención sigue siendo indefinida.
- [ ] **Bucket `clock-photos` en el proyecto alojado:** la migración 0034 lo crea (privado, 2 MB, solo `image/webp`, sin políticas); confirma en el Supabase alojado que existe con esos límites y que no es público.
- [ ] **PIN de checada de 6 dígitos recomendado:** se aceptan de 4 a 6 dígitos que elige el dueño o gerente; uno de 4 dígitos son solo 10 000 combinaciones y el límite es de 10 fallos en 15 min por sucursal. Recomienda 6 dígitos al dar de alta (y valora exigir 6 en producción). El PIN de checada es propio y no sirve en la caja ni para autorizar.
- [x] **Objetos de foto huérfanos si falla el borrado en Storage:** "Borrar foto" pone `photo_path` en nulo y luego borra el objeto; si el borrado en Storage falla, el objeto queda sin fila que lo apunte. Resuelto: la tarea diaria `/api/cron/clock-photos` borra los archivos sin checada de más de 60 minutos (activa cuando `CRON_SECRET` esté configurado).
- [ ] **`/equipo` en negocios con varias sucursales sin caja vinculada:** las membresías no tienen sucursal; sin caja vinculada y con más de una sucursal la pantalla responde `no_device` (no se adivina la sucursal). No se probó en pantalla; se resuelve con el bloque de multi-sucursal (Fase 3).
- [ ] **Reconocimiento facial:** la verificación es PIN más foto opcional; el reconocimiento facial queda para un bloque posterior y el método de verificación es una pieza intercambiable. Antes de usarlo hacen falta el aviso de privacidad, el consentimiento y la política de retención de arriba.
- [ ] **CSV abiertos en Excel o LibreOffice:** el contenido, el BOM y el escape de `=`, `+`, `-`, `@` se comprobaron en el recorrido, pero no se abrieron en Excel. Ábrelos una vez con un nombre `=1+1` antes de entregarlos.
- [x] **Hallazgos menores del recorrido (resueltos en la corrección final):** el aviso de "se copiaron N turnos" se quita al guardar una casilla o las reglas; Tema e idioma miden 44 px de alto en todas las pantallas que los usan; la casilla de horas extra pasa de 20 a 24 px dentro de una etiqueta de 44 px de alto que también la marca; `declined` se lee "Sin foto: cámara sin permiso" (no culpa a la persona; sigue sin distinguir "no hay cámara" de "permiso negado", ver "Foto `failed` de la cámara llega como `none`").

Revisión final del Bloque 4 (`final-review.md`). Ya resueltos: `/checador` no muestra el teclado con una sesión abierta y ofrece "Cerrar sesión y abrir el checador" (I1); el reintento del checador caduca a los 2 min (M1); la pestaña Horarios se ve con `clock.view` (M2, parte de las pestañas); el PIN de checada usa `autoComplete="new-password"` y un `name` no reconocible (M5); las unidades "h"/"min" salen de `equipo.units` (M6); el CSV escapa también `\n` inicial y `＝ ＋ － ＠` (M8).
- [ ] **El enlace "Equipo" del panel solo exige `clock.view` (M2):** quien tenga solo `staff.manage` (o solo `schedule.manage`) no ve el enlace aunque `/equipo/empleados` le funciona escribiendo la URL. Con los roles por omisión no pasa (tienen todos los permisos juntos). Alinear `canSeeTeamLink` con "cualquier pestaña visible" si el dueño empieza a separar permisos.
- [ ] **Borrar una foto puede dejar el archivo en Storage (M3):** si la base ya quitó `photo_path` y `storage.remove` falla, el objeto queda sin fila y la pantalla dice "Foto borrada". Para una petición de privacidad el borrado queda incompleto en silencio. La limpieza diaria de huérfanos de `/api/cron/clock-photos` lo repara en la siguiente corrida (como mucho un día después); sigue pendiente valorar avisar en pantalla cuando el borrado en Storage falla.
- [ ] **Una lectura fallida del reloj cambia las marcas del corte (M4):** si al pulsar "Revisar corte" solo falla la lectura del reloj (`clocked: null`), la propuesta pasa de `clock` a `unread` y vuelve a marcar a quien no checó, deshaciendo los desmarcados de quien cierra. Se avisa y se pide revisar de nuevo, no toca dinero ni `close_shift`. Arreglo: conservar las marcas manuales cuando la nueva lectura falla (`shift-view.ts`).
- [ ] **Cualquier miembro lee horarios y reglas (M7, decisión anotada):** `shift_schedule_*` y `attendance_settings` se leen con RLS por `auth_org_ids()` (un mesero o cajero ve ids de persona y horas, sin nombres), mientras `staff_members` y `time_entries` exigen `clock.view`. Aceptado para la Fase 1; si se quiere cerrar, exigir `clock.view` en esas políticas.
- [ ] **Formato `H:MM` del CSV fijo en el código (M6):** es un formato numérico igual en es y en, no un texto; se deja en `csv.ts`.

## BLOQUE 5 (sistema de diseño) — pendientes
- Hecho: `Keypad`/`quickAmounts` en "Recibido" del cobro en efectivo; pie Guardar/Cobrar en la cuenta; mediciones a 768/512/320 px en la cuenta.
- Pendiente: teclado propio en propina e importe por monto (siguen con teclado nativo).
- Pendiente: `Modal`, `PageShell`, `Tabs`, `Segmented`, `Button`, `Card`, `Field`, `Notice`, `Badge`, `ProductTile` y `TableTile` no se usan fuera de `/dev/ui` (las pantallas usan las clases de `ui.ts`); pantallas PIN, login y cobro en una columna, sin la maqueta; radios `rounded`/`rounded-md` fuera de la escala.
- Pendiente: revisión visual en claro/oscuro de login, PIN, checador, cobro, recibo y diálogos (el de PIN de gerente y el de reembolso sin captura propia).
- Botón de cocina: decidido por Luis (2026-11-17) que se queda como "Enviar a cocina"; el pie tiene ese botón (secundario/primario según la maqueta) y Cobrar. Solo probar la caja con el equipo.
- Fotos reales de producto y logo/slogan (bloque de Personalización). `/dev/ui` solo existe en desarrollo.
- Inter se descarga de Google Fonts en la compilación (next/font): revisar si se quiere autoalojar.

## DISPOSITIVOS (fusionado a `main`) — requisitos y pendientes
- [ ] **Re-vincular cada equipo una vez** después de desplegar: las cookies de vinculación v1 ya no valen (la v2 lleva el id del equipo). Hasta re-vincularla, la computadora queda en "vincula esta computadora".
- [ ] **Probar la cámara del checador con HTTPS en la tableta real** (`docs/PRUEBA_CAMARA_HTTPS.md`, `npm run dev:https`).
- [ ] **Fila de otro negocio al re-vincular:** si una computadora vinculada al negocio A la vuelve a vincular el dueño o gerente de B (que no administra A), la fila de A se queda en su lista (no hay autoridad para borrarla). No da acceso (la cookie ya es de B); el dueño o gerente de A debe eliminarla desde `/dispositivos`.
- [x] **Doble envío al RE-vincular:** resuelto en la rama `piloto` (migración 0047, `replaces_device_id` único por negocio): el segundo envío con la cookie vieja ya no crea otra fila.
- [ ] **Primer vínculo (sin cookie previa) enviado a la vez desde dos pestañas** aún puede crear dos filas (una sin cookie): no hay equipo anterior que reclamar. Desde un mismo formulario no pasa. Se elimina la sobrante desde `/dispositivos`.
- [ ] **Una consulta más por petición para sesiones de empleado:** el proxy llama a `device_exists` (consulta por llave primaria) en cada petición de una sesión con PIN. Desde la rama `cocina`, un error de lectura se reintenta una vez y, si sigue, el proxy responde 503 sin cerrar la sesión (antes la cerraba). Vigilar la latencia en producción.
- [ ] Sin verificar en navegador: `/dispositivos` a 320 px, "última vez en uso" a ojo y el cierre de la sesión de empleado tras eliminar su equipo (ver `docs/RECORRIDO_DISPOSITIVOS.md`).

## IMPRESIÓN (fusionada a `main`) — requisitos y pendientes

- [ ] **Probar con la impresora real de Mary** (lista al final de `docs/IMPRESION_CAJA.md`): nada se ha impreso en papel todavía.
- [ ] **Modo kiosk obligatorio en cada caja**: abrir Chrome con `--kiosk-printing` (acceso directo de `docs/IMPRESION_CAJA.md`). Sin él, `window.print()` del marco oculto bloquea la pantalla de la caja hasta cerrar el diálogo de impresión de Chrome.
- [ ] La cola de impresión vive en la pestaña: una recarga completa o cerrar la pestaña pierde los tickets en espera (la navegación de la app no). Un ticket que tarda más de 120 s en avisar que terminó se marca fallido; reintentarlo puede imprimirlo dos veces.
- [ ] Sin verificar en navegador tras la revisión: la cola (Enviar y Cobrar seguidos), el aviso global "No se pudo imprimir" y la marca REIMPRESA (ver `docs/RECORRIDO_IMPRESION.md`).
- [ ] Emoji y CJK se miden con rangos aproximados (2 celdas); una fuente de impresora sin esos glifos puede dibujarlos distinto. Revisar con la impresora real si el menú los usa.

## COCINA (fusionada a `main`) — requisitos y pendientes

- [x] Cocina fusionada a `main`; migraciones 0041 a 0045 en orden.
- [ ] **Probar en la tablet real** (`docs/RECORRIDO_COCINA.md`): pantalla encendida, pantalla completa, red inestable, botón Bloquear, dos tablets sobre la misma ronda, 320/768 px y tema oscuro. Nada de las correcciones de la revisión se probó en navegador.
- [ ] **Modalidad por negocio, no por sucursal:** todas las sucursales de un negocio usan Impresora o todas Tablet. Si una sucursal tiene tablet y otra impresora, hace falta modalidad por sucursal (migración).
- [ ] **Lectura RLS amplia del cocinero:** las membresías no son por sucursal, así que un cocinero (o cualquiera con `kitchen.manage` u `order.manage`) puede leer por la API las filas de `kitchen_rounds` de todas las sucursales del negocio, y `kitchen_board(p_org, otra_sucursal)` le responde si la pide directo. La app siempre pide con la sucursal de su equipo y el CAMBIO de estado ya está atado a la sucursal (0044). Cerrarlo exige sucursal en la membresía o comprobar el equipo en la base (Fase 3, multi-sucursal).
- [ ] **El teclado de PIN lista a los cocineros en todas las computadoras** del negocio (`list_pin_staff`): los equipos no tienen tipo (caja o cocina), así que no hay forma simple y segura de mostrar solo a quien corresponde. Un cocinero que entra en una caja solo ve `/cocina`.
- [ ] **Tablet sin red:** no recibe rondas nuevas y no hay comanda impresa de respaldo en modalidad Tablet. Ante una caída, cambiar a Impresora o usar **Reimprimir comanda** en la caja.
- [ ] **Inactividad del cocinero de 10 h** (`KITCHEN_IDLE_LOCK_MS`): elegida para cubrir un turno largo; ajustar si el negocio la quiere más corta.
- [ ] **Rondas pendientes de un turno cerrado** se ofrecen 12 horas tras el cierre (0045); después dejan de verse aunque nadie las haya marcado.
- [ ] El proxy responde **503 "no disponible"** a una sesión de empleado cuando no puede leer su puesto o su equipo (tras un reintento): es texto plano, sin la página de la app; la tablet se recupera recargando y el sondeo reintenta solo.

## PERSONALIZACIÓN (fusionada a `main`) — requisitos y pendientes

- [x] Fusionado a `main` tras la verificación en navegador (`docs/RECORRIDO_PERSONALIZACION.md`); migración 0046.
- [ ] **Probar el logo con la impresora real** (58 y 80 mm): nada se ha impreso en papel.
- [ ] **URL firmada del logo de 15 min** (2 min en la pantalla de PIN): una pantalla abierta más tiempo conserva la imagen cargada; una carga nueva falla y queda solo el texto. Si molesta, refrescar la URL o servir el logo por una ruta de app con control de acceso.
- [ ] **SVG en el alojado:** se rasteriza en un proceso hijo de Node (`src/lib/branding/svg-raster.ts`, corte duro a 5 s) que carga `sharp` desde `node_modules` del directorio de trabajo. Confirmar que el runtime permite lanzar procesos y que `sharp` está ahí (si no, todo SVG sale `not_image`; PNG/JPG/WebP siguen funcionando).
- [ ] Logos subidos antes de la corrección (versión de ticket de 576 puntos, solo en bases locales de esta rama) se imprimen limitados a 48 mm: volver a subirlos.

- [ ] **Huérfanos del bucket `business-logos`:** si falla un borrado en Storage al reemplazar o quitar el logo (o la compensación de una subida), el archivo queda sin fila. Barrido: `node scripts/brand/sweep-orphans.mjs` (solo lista; `--delete` borra; `--org=<uuid>` acota; no toca archivos de menos de `--min-age-minutes`, 60 por defecto, para no borrar subidas en curso). Usa la clave de servicio de `.env.local` o del entorno. Programarlo (p. ej. semanal) en el alojado.
- [ ] **No existe flujo para eliminar un negocio.** Cuando exista, debe borrar la carpeta `<org_id>/` del bucket `business-logos` (la fila de `business_profile` se va sola por `on delete cascade`, los archivos NO). Mientras tanto, el barrido los reporta como `org_missing` y los borra con `--delete`.
- [ ] **Lectura del bucket por cualquier miembro activo (decisión: se mantiene).** La política `business_logos_member_read` (0046) deja a todo miembro activo (también cajero, mesero y cocinero con PIN) leer, firmar y LISTAR la carpeta `<org_id>/` de su propio negocio: ve los nombres de los archivos de su logo (y de huérfanos, si los hay). No se restringió a dueño/gerente porque la caja, el tablero y los tickets firman la URL del logo con la sesión del cajero o mesero: restringirla obligaría a firmar con la clave de servicio en todas esas pantallas (más superficie de la clave, al revés de la corrección del PIN). El contenido es el logo del propio negocio. Prueba: `tests/db/brand_sweep.test.ts` (cajero y mesero firman y descargan; otro negocio no lista).
- [ ] El comentario de 0046 (líneas 20-22) dice que el logo se firma siempre con la sesión del usuario; la excepción es la pantalla de PIN, que no tiene sesión y firma solo el logo de color por 120 s con la clave de servicio (`getDeviceBrand`). La migración no se editó (ya aplicada); el comentario correcto está en `src/lib/branding/service.ts`.

## REPORTES DE VENTAS (fusionados a `main`) — requisitos y pendientes

- [ ] **Migraciones 0048, 0049 y 0050 en orden.** 0049 **borra** las filas que daban `reports.view` a cajero, mesero o cocina (no debería haber ninguna: nunca se sembraron) y agrega un disparador que impide darlo a esos puestos; avisar al dueño si alguna vez lo había marcado.
- [ ] **Abrir cada CSV en Excel real** (Windows y Mac) antes de dárselo a contabilidad: BOM y acentos, importes como número, fechas ISO locales, el apóstrofo de las celdas protegidas ("'1-2", "'3/4", "'=…") y el aviso de corte en la primera línea. Solo se probó con pruebas automáticas y en el navegador.
- [ ] **Periodo en curso:** la comparación es contra el mismo tramo del periodo anterior (no contra el periodo completo) y la gráfica y el CSV por día llegan hasta hoy. Explicarlo a Mary al mostrar la pantalla.
- [ ] **Categoría actual:** productos y categorías usan la categoría ACTUAL del producto; si se mueve un producto de categoría, sus ventas pasadas se ven en la nueva. Productos y categorías van antes de reembolsos (la pantalla lo dice).
- [ ] **Tope del CSV de cuentas: 50,000 por archivo** (aviso en pantalla y en la primera línea del archivo). Un mes de Mary queda muy por debajo.
- [ ] **`npm run seed:demo-ventas` es SOLO local** (rechaza URLs de Supabase o Postgres que no sean de esta máquina, también con `?host=`/`?hostaddr=`). Nunca correrlo en el alojado. Si un día falló a medias (turno con nota `demo-ventas-fallido:`), reiniciar la base local.
- [ ] `pg-connection-string` quedó como dependencia de desarrollo explícita (la usa la guarda del seed; ya venía con `pg`).
- [ ] Sin probar con impresora: los reportes no se imprimen (no hay ticket de corte de periodo).

## CLIENTES Y RECOMPENSAS, Etapa 1 (rama `clientes-recompensas`) — requisitos y pendientes

- [ ] **BLOQUEO: no registrar clientes reales sin el aviso de privacidad revisado.** `docs/AVISO_PRIVACIDAD_CLIENTES.md` es un BORRADOR pendiente de revisión por su abogado o contador (finalidades, proveedores en el extranjero, menores, plazos ARCO y de conservación, reforma del 14-11-2025 y Reglamento). Llenar los datos entre corchetes (responsable, domicilio, contacto ARCO, vigencia de sellos) y decidir lo que el documento deja abierto.
- [ ] **Versión del aviso = `CUSTOMER_NOTICE_VERSION`** (`src/lib/customers/notice.ts`, hoy `2026-11-30`). El documento y la constante llevan la misma versión; cualquier cambio de texto sube las dos, porque cada cliente guarda la versión que se le mostró.
- [ ] **Cartel o QR en caja:** imprimir el aviso corto (sección A del documento) con el requisito del premio y la vigencia de sellos si la hay, y un QR o enlace al aviso integral publicado. Sin cartel visible, el cajero no da de alta.
- [ ] **Tratamiento fiscal de la pieza gratis:** lo decide el contador (descuento u obsequio, IVA, ISR, CFDI). Con la Etapa 2 el canje queda en la cuenta como fila `reward` (descuento por línea en `order_items.discount_cents`, columna "Recompensas" en el CSV); confirmar con el contador que ese registro le sirve.
- [ ] **Solicitudes ARCO y baja por inactividad a mano** hasta que llegue la herramienta de exportar y anonimizar (Etapa 4); designar a la persona y el correo de contacto. La propuesta de 24 meses sin visitas es criterio interno, no legal.
- [ ] **Acuerdos de tratamiento de datos** con los proveedores de nube y hospedaje: guardarlos y que el abogado confirme si hacen falta cláusulas específicas.
- [ ] **Migración 0058 a producción solo con autorización explícita de Luis**, después de revisar el aviso y con respaldo previo (`docs/DESPLIEGUE.md`, paso 5).
- [ ] **Recorrido en navegador de la Etapa 1 incompleto** (`docs/RECORRIDO_CLIENTES.md`): el de la Etapa 2 (2026-12-01) pasó por programa, alta, ajuste con PIN, reembolso total y ficha; faltan los pasos 4, 10 y 11 de la Etapa 1 y la edición de la ficha.
- [x] **Revisión de seguridad (T13), corregido:** el comprobante de gerente para "Ajustar sellos" se ataba al cliente, al motivo y a |sellos|, no al signo (un comprobante para "−10 Canje" servía para "+10 Canje"). Ahora el importe atado codifica el signo: +n → n, −n → 100000 + n (`stampAdjustAuthAmount` en `src/lib/customers/validate.ts` y `loyalty_adjust` en 0058, editada en su lugar porque aún no está en producción). Prueba: `tests/db/loyalty_accrual.test.ts`.
- [ ] Menores de la revisión: las altas nuevas de clientes no cuentan para el límite de búsquedas (un empleado podría registrar muchos teléfonos inventados; cada alta queda en `access_log`); el límite se cuenta sin candado (peticiones simultáneas pueden pasar unas cuantas de más); `loyalty_reconcile` borra las filas de `loyalty_failures` que resuelve (queda solo el conteo en `access_log`).

### Clientes y sellos — hallazgos menores de la revisión final (diferidos)

Revisión independiente de la rama `clientes-recompensas` (informe completo en las notas de la sesión: `revision-clientes-etapa-1.md`). No hay hallazgos críticos ni de seguridad. El importante (la pieza regalada suma su propio sello en el canje manual) se resolvió documentando el ajuste **−(N+1)**; el canje real de la Etapa 2 la excluye.

- [ ] Con "piezas con promoción no suman" apagado, un 3x2 da 0 sellos en vez de 2 (se excluye todo el producto).
- [ ] Posible interbloqueo entre `loyalty_reconcile` y reembolso (bloquear la venta antes que al cliente). No pierde datos.
- [ ] `loyalty_reconcile` con el programa apagado borra la falla sin dar los sellos; una falla persistente impide reconciliar las demás (falta sub-bloque por venta).
- [ ] El recibo imprime "Sellos X/N" aunque el programa esté apagado.
- [ ] Llamando a las RPC directo se salta la normalización del teléfono y la casilla de consentimiento (la normalización solo vive en TS).
- [ ] Las altas exitosas no cuentan para el límite de búsquedas; el límite se revisa sin candado.
- [ ] 0058: `NOT VALID`+`VALIDATE` en la misma transacción y índices no `concurrently` sobre `orders` y `access_log`. Aplicarla fuera de horario.
- [ ] La ficha muestra "Ajustar sellos" aunque el gerente no tenga `loyalty.adjust` (responde "sin permiso", no ofrece PIN).
- [ ] El folio de la ficha enlaza a `/caja/venta/[id]`, que falla sin caja vinculada o si la venta es de otra sucursal.
- [ ] En `/clientes`, buscar un teléfono con espacios o `+` se trata como nombre.
- [ ] `CustomerPanel` enfoca el teléfono en cada cuenta que se abre; probar en la tableta Android del piloto.
- [ ] Al quitar el cliente, el nombre copiado a la cuenta se queda.

## CLIENTES Y RECOMPENSAS, Etapa 2 — canje en caja (rama `clientes-recompensas`, migración 0059)

Verificación y recorrido local del 2026-12-01 en `docs/RECORRIDO_CLIENTES.md`. Revisión independiente (Tarea 10) hecha el 2026-12-01 (informe en las notas de la sesión: `revision-clientes-etapa-2.md`).

- [x] **C1 (crítico) e I1 (importante) de la revisión, corregidos:** un canje con tope podía hacer pagar más que sin canjear tras agregar piezas (3x$100) y debitaba los sellos; se aceptaba un canje que no ahorraba nada (3 pambazos en 3x2). Ahora `_recalc_order` (paso 1b) acepta cada canje solo si baja **estrictamente** el total simulado (`_recalc_order_sim_total`), en cada recálculo; si no, queda en $0 y no se debita. `redeem_reward` rechaza con `conflict` el canje que no ahorra y `loyalty_order_state` no lo ofrece. Detalle y pruebas en `docs/RECORRIDO_CLIENTES.md`. El texto del rechazo (M6) ya menciona el caso "no bajaría el total".
- [ ] **I2 de la revisión, despliegue de 0058 + 0059:** respaldo manual (`supabase db dump` de esquema y datos) y conteo de filas de `orders`, `order_items`, `order_adjustments`, `access_log`; verificar que existan `order_adjustments_kind_check` y `orders_loyalty_on_close` con esos nombres; ensayo restaurando el respaldo en una base local aparte; ventana fuera de horario sin cuentas abiertas y `set lock_timeout = '5s'`; orden 0058 → humo → 0059 → humo → app nueva (la app nueva NO puede ir antes que 0059: `getOrder` lee `item_id, stamps_cost`); script de reversa probado en local (`_recalc_order`, `sales_report`, `sales_orders_page`, `loyalty_on_close` de 0026/0051/0048/0058).
- [ ] Menor (M1): repetir un `request_id` después de **Quitar canje** crea otro canje (`remove_reward` borra la fila que lo guardaba). Riesgo bajo en la UI (cambia de id tras un resultado definitivo), pero un reintento de red tardío volvería a canjear.
- [ ] Menor (M2): dos peticiones simultáneas con el mismo `request_id` → una `ok` y la otra `stale` (la búsqueda idempotente va antes de los candados). Sin daño de dinero.
- [ ] Menor (M3): el comprobante de gerente de `reward.redeem` no ata la línea (`p_item`): sirve para otra línea del mismo importe en esa versión.
- [ ] Menor (M4, por diseño): un canje "sin efecto" ($0: línea anulada o, desde la corrección C1/I1, un canje que ya no ahorra) sigue **reservando** sus sellos y ocupando el cupo `max_rewards_per_order` hasta que alguien pulse **Quitar canje** (así puede volver a valer si la cuenta cambia sin dejar el saldo en negativo). No se debita al cobrar. La cuenta lo muestra con "Canje sin efecto … quítalo para liberarlos".
- [ ] Menor (M5): `loyalty_on_close` corre ahora en todo cobro (también sin cliente); un `exists` indexado sobre `order_adjustments`. Solo nota de rendimiento.

- [ ] **Migración 0059 a producción solo con autorización explícita de Luis**, después de 0058, **fuera de horario** (reemplaza `_recalc_order`, `sales_report` y `sales_orders_page` y añade disparadores a `orders`; aplicarla sin cuentas abiertas) y con respaldo previo. **Hoy no está aplicada** en staging ni en producción.
- [ ] **Decisiones que fijó el plan y Luis debe confirmar** (`docs/superpowers/plans/2026-12-01-clientes-etapa-2-canje.md`): canje **antes** de promociones; se regalan base + opciones obligatorias y se cobran los extras; con tope se cobra la diferencia; por omisión 1 premio por cuenta; mesero con PIN de gerente y motivo; la pieza regalada no suma sello salvo que el dueño lo encienda; el reembolso total devuelve los sellos canjeados.
- [ ] **"Los sellos de la venta en curso sirven para canjear" deshabilitado** en `/clientes/programa` (honrarlo permitiría saldos negativos fuera de reversas). Si Mary lo quiere, es trabajo aparte.
- [ ] **Ventas de total $0** (solo la pieza gratis): se cobran con folio y sin pagos, pero **no se pueden reembolsar** (`refund_order` rechaza un reembolso de $0). Si hay que deshacerla, devolver los sellos con **Ajustar sellos** (+N, motivo "Canje devuelto").
- [ ] Observación del recorrido: con un canje reservado, el panel del cliente sigue diciendo "Sellos 10/10 · Premio disponible" junto a "Disponibles para canjear: 0" (el saldo se descuenta al cobrar). Puede confundir al cajero; valorar ocultar "Premio disponible" cuando lo disponible no alcanza.
- [ ] Observación del recorrido: el motivo de un canje autorizado con PIN se guarda en el canje, pero el historial de la ficha no lo muestra en "Motivo".
- [ ] Sin probar con impresora física: la línea "Recompensa: … −$X" del recibo y de la cuenta impresa (solo vista previa).
- [ ] Nota de desarrollo: en un worktree, `next dev --webpack` sirve la app sin estilos (Tailwind solo entra por el cargador de Turbopack); para recorridos usar Turbopack con `turbopack.root` temporal y no commitearlo.
