# Requisitos previos a producción (Bloque 1)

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

- [ ] El recibo de autorización no está atado a la venta objetivo: añadir sujeto/hash del payload y canjearlo en la misma transacción que la operación (T6).
- [ ] Recibo no canjeado queda legible por quien tenga `staff.manage` (`authorizeWithManagerPin`) (T6).
- [ ] Usuarios con correo en varios negocios no tienen selección de negocio actual para autorizar (T6).
- [ ] Crecimiento de `access_log` en las rutas de fallo; falta índice `(org_id, created_at)` en `pin_authorize_failures` (T6).
- [ ] Función de folio e inmutabilidad de ventas se implementan con la tabla `orders` (plan del Bloque 1).

## PENDIENTES MENORES / DECISIONES DE PRODUCTO

- [ ] Dueño que atiende su propia caja: el bloqueo de 2 min inactivos le cierra la sesión; sin salida definida (p. ej. cuenta interna de cajero) (T5).
- [ ] El tope 12 h / 8 h también aplica a dueños y gerentes: reingresan con correo cada turno (T5).
- [ ] PIN de 4 dígitos agotable en ~7 días con 5 intentos/5 min; considerar bloqueo progresivo o alerta al dueño (T5).
- [ ] Un cajero puede bloquear la autorización de un gerente hasta 24 h; el dueño no puede limpiar el bloqueo ni recibe alerta (T6).
- [ ] La migración 0008 borra los PIN de autorización existentes de gerentes/dueños y exige que midan exactamente 6 dígitos: avisar en notas de versión (T6).
- [ ] La re-verificación de contraseña al fijar PIN no tiene límite de intentos a nivel de app (T6).
- [ ] `no_permission` vs `invalid` revela el rol del objetivo (T6).
- [ ] Borrar una membresía de empleado desde el cliente no revoca sus sesiones (el disparador solo cubre UPDATE): queda con sesión viva hasta 12 h sin acceso a datos. Añadir disparador de DELETE o quitar DELETE a `authenticated` (revisión final).
- [ ] No hay límite por IP ni a nivel de app en `unlockWithPin`; 5 PIN erróneos bloquean 5 min a un empleado para quien tenga la cookie de la caja (revisión final).
- [ ] `enable_signup` sigue en true en el alojado: el disparador de la migración 0005 es lo que protege el dominio interno reservado, así que 0005 debe estar aplicada antes de abrir registros (revisión final).
- [ ] `src/proxy.ts` construye su propio cliente admin: `SUPABASE_SERVICE_ROLE_KEY` debe estar en el entorno de ejecución del despliegue; considerar extraer una fábrica común (revisión final).
- [ ] `unlockStaff` (`src/lib/auth/pin-access.ts`) solo la llaman las pruebas; la ruta real (`src/app/caja/unlock/actions.ts`) repite la secuencia: hacer que `unlockWithPin` llame a `unlockStaff` (revisión final).
- [ ] La migración 0007 deja `register_pin_failure_as` sin uso (retirarla en una migración posterior); el comentario de 0001 sobre `unique(org_id, pin_hash)` quedó desactualizado desde 0008 (revisión final).
- [ ] Otros menores de T5: usuario auth huérfano al borrar membresía por cliente; inundación de escritura en `log_email_login`; cookie de caja no revocable individualmente y sobrevive a la baja de quien vinculó; contador de bloqueo nunca decae; `unlockWithPin` no revalida sucursal; bloqueo por inactividad lo dispara el navegador (T5).
- [ ] Menores de T4: enumeración de cuentas por mensaje `signInFailed`; límite de tasa por IP compartido desde el servidor Next; `btrim` no cubre NBSP/ancho cero en nombres (importa en tickets); constantes 120/8 duplicadas; sin pista de reenvío en estado `confirmEmail` (T4).
- [ ] Menores de T3/T2: huérfanos si falla el setup parcial (`helpers.ts`); guardia de entorno local solo por hostname; claves de permiso nuevas necesitan relleno para dueños (T3, T2).
- [ ] Menores de T1: `ThemeToggle` con desajuste de hidratación si el tema guardado es oscuro; sin `prefers-color-scheme` por defecto; botón emoji sin `aria-label`; regla turbopack en `next.config.ts` rompe con `--webpack`; páginas dinámicas (cookie de idioma) (T1).
- [ ] Pruebas manuales: la interfaz NUNCA se ejercitó completa a mano en navegador. Cubierto solo por pruebas automáticas (511 pasan, 21 omitidas) y compilación; sin verificar en navegador: flujo de registro/confirmación, entrada con PIN, limpieza de cookies del proxy, bloqueo por inactividad y pantalla de autorización (T4, T5).
