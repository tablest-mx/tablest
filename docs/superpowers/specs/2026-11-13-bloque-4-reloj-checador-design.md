# Table St. — Especificación del Bloque 4: Reloj checador

Fecha: 2026-11-13 · Estado: diseño aprobado en conversación por el Sr Wayne (Luis) el 2026-11-13; pendiente su revisión de este documento.
Continúa `docs/superpowers/specs/2026-11-09-table-st-design.md` (tabla `time_clock`, punto 4 del alcance de la Fase 1). Los bloques 1, 2, 3A y 3B están en `main` (migraciones 0001 a 0033); este bloque empieza en la 0034.

## 0. Alcance, intención y criterios de éxito

- **Qué:** que el negocio registre la asistencia de **todos** sus empleados (usen o no el sistema de caja), los compare contra un horario semanal y obtenga horas trabajadas, retardos, horas extra y faltas, con exportación a Excel (CSV). Los presentes del reparto de propinas salen de las checadas.
- **Para quién:** cualquier empleado (checa con su PIN), gerente y dueño (ven, corrigen, arman el calendario, exportan).
- **Decisiones del Sr Wayne (no se reabren):**
  1. Verificación por **PIN más foto opcional**; el reconocimiento facial queda para un bloque posterior y el método de verificación es una pieza intercambiable.
  2. Alcance **ampliado**: horarios, retardos, horas extra y exportación, además de checar y corregir.
  3. Horarios en **calendario semanal que se arma cada semana** (con "copiar semana anterior").
  4. **Todos** los empleados checan: se dan de alta con nombre, puesto y PIN de checada propio, separado del PIN de caja.
- **Éxito:** con el negocio de prueba, Ana (sin cuenta en el sistema) checa entrada con su PIN a las 9:12 de un turno de 9:00 y el sistema la marca con 12 minutos de retardo (tolerancia 10), checa salida a las 17:30 y el resumen da 8 h 18 min, 12 min de retardo y 18 min extra; el gerente corrige una salida olvidada con motivo y su PIN y la corrección queda visible sin borrar nada; el corte de caja propone como presentes a quienes checaron durante el turno; el dueño exporta el resumen semanal a CSV. Un negocio nunca ve ni toca datos de otro.
- **Restricciones:** las de los bloques anteriores (Next.js App Router, TypeScript, Supabase con RLS, `org_id` y `branch_id`, es/en, tema claro/oscuro, botones de 44 px y 375 px sin desplazamiento horizontal, textos solo en es/en json, nombre del producto solo en `src/config/app.ts`, funciones `security definer` con `search_path = ''` para toda escritura, clientes de solo lectura, tablas de historial inmutables).
- **Fuera del bloque:** reconocimiento facial; cálculo de nómina en pesos; integración con sistemas de nómina; ubicación por GPS; checada desde teléfonos personales; vacaciones, incapacidades y permisos; impresión; reportes del panel de la Fase 2.

## 1. Datos

Mismas reglas que 3A/3B: `org_id` y `branch_id` en cada tabla, claves foráneas compuestas, RLS de lectura por `auth_org_ids()`, sin privilegios de escritura para clientes, disparadores de inmutabilidad que valen también para `service_role`. Los detalles exactos de columnas se fijan en el plan contra el código vigente.

- `staff_members(id, org_id, branch_id, name, role_title, clock_pin_hash, clock_pin_lookup, membership_id null, active, created_at)`: la persona que checa. `membership_id` la enlaza con su cuenta si la tiene. El PIN de checada es propio, distinto del PIN de caja, único dentro del negocio, guardado con hash. Nunca se borra; se desactiva.
- `time_entries(id, org_id, branch_id, staff_id, kind 'in'|'out', occurred_at (hora del servidor), photo_path null, photo_status 'taken'|'none'|'declined'|'failed', source 'pin'|'correction', corrects_entry_id null, reason null, corrected_by null, authorized_by null, request_id)`. Solo inserción, nunca se edita ni se borra. Una corrección es una fila nueva `source = 'correction'` que apunta a la original y lleva motivo, autor y autorizador; la lectura efectiva de un día aplica las correcciones sin tocar la historia.
- `pin_attempts` (o reutilizar el límite de intentos existente) para frenar el adivinado de PIN de checada por dispositivo.
- `shift_schedule_weeks(id, org_id, branch_id, week_start date)` y `shift_schedule_slots(id, org_id, branch_id, week_id, staff_id, work_date, starts_at time null, ends_at time null, is_rest boolean)`. Un turno puede cruzar la medianoche (`ends_at <= starts_at` significa día siguiente). Único por `(week_id, staff_id, work_date)`.
- `attendance_settings(org_id pk, branch_id, late_tolerance_min default 10, daily_hours_limit default 8, weekly_hours_limit default 48, early_clock_in_min default 30, stale_open_hours default 16, week_starts_on default 1)`: reglas ajustables por sucursal; valores por omisión razonables. Se recomienda al dueño que un contador valide las reglas de horas extra antes de usarlas para nómina.
- Almacenamiento privado `clock-photos` (Supabase Storage, bucket privado) con ruta `org/branch/staff/entry`; lectura por URL firmada de corta vida solo para quien tiene el permiso de ver checadas; borrado posible para cumplir con privacidad (la fila conserva `photo_status` y queda sin ruta).
- Permisos nuevos: `clock.view` (ver presentes y checadas), `clock.correct` (corregir con autorización), `schedule.manage` (editar calendario y reglas), `clock.export`. Checar no requiere permiso: lo autoriza el PIN de la persona. Dueño y gerente los reciben por omisión.

## 2. Funciones de base de datos (todas `security definer`, `search_path = ''`)

- `clock_punch(p_org, p_branch, p_pin, p_request_id, p_photo_status, p_photo_path)`: resuelve a la persona por PIN, decide entrada o salida según su último registro efectivo, inserta con hora del servidor; idempotente por `request_id` (reintento idéntico devuelve el resultado guardado). Errores exactos: `invalid_pin` (con límite de intentos), `inactive`, `forbidden`, `invalid`.
- `clock_correct(p_org, p_branch, p_entry_or_staff, p_kind, p_at, p_reason, p_auth_receipt)`: exige comprobante de gerente ligado a la persona, motivo y hora (reutiliza `pin_authorizations`); inserta una corrección; no permite horas futuras.
- `staff_upsert`, `staff_set_active`, `staff_set_pin` (`schedule.manage`/`team.manage`).
- `schedule_set_slot`, `schedule_copy_week(p_from_week, p_to_week)`, `settings_set`.
- `list_present(p_org, p_branch)` y `attendance_between(p_org, p_branch, p_from, p_to)` de solo lectura para las pantallas y el CSV.
- Orden de bloqueo: persona → registros; sin bloqueos cruzados con turnos de caja ni cuentas.

## 3. Cálculo de asistencia (función pura en TypeScript, con pruebas)

`computeAttendance(entries, slots, settings, tz)` por empleado y día en hora local de la sucursal (`branches.timezone`):
- **Horas trabajadas:** pares entrada/salida efectivos del día; un día con entrada sin salida queda `incomplete` y no se adivina (si pasan `stale_open_hours` se marca `no_clock_out`).
- **Retardo:** minutos después del inicio del turno menos la tolerancia (si se pasa de la tolerancia, se cuenta desde el inicio).
- **Horas extra:** lo trabajado por encima del límite diario y del semanal, y lo trabajado fuera del turno cuando el negocio lo configure así; ambos límites son ajustes.
- **Falta:** turno asignado sin ninguna checada ese día.
- Turnos que cruzan medianoche se asignan al día de inicio. Resultado en minutos enteros, sin pesos.

## 4. Pantallas

- `/checador` (tableta del local, sin sesión de empleado): teclado numérico para el PIN, cámara opcional (si se niega o falla, checa igual con `photo_status` correspondiente), confirmación grande "Hola Ana, entrada 9:12 (retardo 12 min)". Requiere el dispositivo vinculado, como la caja. La cámara exige HTTPS (ya está en `PRE_PRODUCCION.md`).
- `/equipo/presentes`: quién está dentro, desde cuándo, con retardo.
- `/equipo/checadas`: lista por día y empleado con foto bajo demanda y corrección con PIN de gerente.
- `/equipo/horarios`: cuadrícula empleados × días, copiar semana anterior, edición de reglas.
- `/equipo/resumen`: horas, retardos, extras y faltas por semana; exportar CSV de resumen y de checadas (hora local, escape de fórmulas para Excel).
- `/equipo/empleados`: alta, baja lógica y cambio de PIN de checada.
- Corte de caja: los presentes propuestos para el reparto de propinas son quienes tienen checada dentro de las horas del turno de caja; quien hace el corte conserva el ajuste manual (decisión de 3B).

## 5. Seguridad y privacidad

- PIN de checada con hash, límite de intentos, y que no sirva para nada más que checar.
- La foto y el nombre son datos personales; la foto es opcional, privada, con URL firmada de corta vida y borrado posible. Se recomienda aviso de privacidad al empleado (pendiente de producción, anotado en `PRE_PRODUCCION.md`).
- Compuertas de pruebas: aislamiento entre negocios, privilegios cerrados (`privileges.test.ts`), esquema (`schema.test.ts`), inmutabilidad de `time_entries`, idempotencia de `clock_punch`, correcciones con comprobante.

## 6. Orden de construcción (cada paso probado antes del siguiente)

1. Base de datos: personas, registros, permisos, `clock_punch`, correcciones (migraciones desde la 0034).
2. Cálculo de asistencia (función pura y pruebas).
3. Horarios y reglas (tablas, funciones, calendario).
4. Pantallas: `/checador`, presentes, checadas, empleados.
5. Resumen semanal, exportación CSV y conexión con el corte de propinas.
6. Recorrido en navegador y cierre (documentación, pendientes de producción).

## 7. Preguntas abiertas para el plan

- Si el PIN de checada se genera automáticamente o lo elige el dueño (por omisión: lo elige el dueño, de 4 a 6 dígitos).
- Si los horarios aplican por sucursal o por negocio (por omisión: por sucursal, como el resto).
- Cuánto tiempo se conservan las fotos (por omisión: ajuste del negocio, sin borrado automático en este bloque).
