# Recorrido manual del Bloque 4 (reloj checador, horarios y resumen)

Fecha: 2026-11-17. Rama `bloque-4`. App local (`npm run dev`, panel de vista previa) contra Supabase local recién reiniciada (`supabase db reset`) y con el script de datos (`npm run seed:marykekas`, dos corridas sin duplicados). Credenciales de `scripts/seed/seed.env.example`: dueño `owner@marykekas.test`; Cajero Uno (PIN de caja 1111), Mesero Uno (2222); Gerente Uno con PIN de autorización 654321. PIN de checada de prueba: **Ana 4321** (sin cuenta, puesto Cocina) y **Cajero Uno 5111** (enlazado a su cuenta); turnos de lunes a viernes de 9:00 a 17:00 de la semana actual (16–22 nov 2026). La computadora se vinculó como caja (sucursal Matriz, zona America/Cancun).

Método: el panel del navegador integrado estaba **oculto** (viewport 0x0, sin capturas), así que se trabajó con texto, árbol de la página y clics/campos por JavaScript (mismo método que 3B). Solo medición y texto: no se revisó el diseño a ojo. PASS solo si se ejecutó y se vio. Los errores se anotan sin corregir en Hallazgos.

Datos manipulados solo en la base local (para ver retardo y extras sin esperar al reloj, como pide el plan): se movió con SQL (disparador `time_entries_guard` desactivado un instante y vuelto a activar) la entrada de Ana de hoy a ayer 9:12; se borraron con SQL las 10 filas de `clock_pin_failures` (disparador desactivado un instante) para desbloquear el checador tras la prueba de bloqueo; la foto de la fila 15 se subió con la API de Storage y se ligó a la checada con SQL. Todo se limpia con `supabase db reset`.

## Resultado

| # | Prueba | Resultado | Qué se vio |
|---|--------|-----------|------------|
| 1 | Datos de prueba: seed idempotente con Ana, Cajero Uno y turnos | PASS | `db reset` + `seed:marykekas` dos veces: "personas que checan: 2", sin duplicados (la prueba `seed_marykekas` cuenta 2 personas y 10 turnos antes y después de la segunda corrida). |
| 2 | `/checador` en una computadora vinculada y sin sesión | PASS | Carga "Checador / Teclea tu PIN para checar", teclado 0–9, Borrar, Checar (deshabilitado hasta tener 4 dígitos), "0 de 6 dígitos". |
| 3 | PIN incorrecto (9999) | PASS | "PIN incorrecto. Inténtalo de nuevo."; una fila en `clock_pin_failures`. |
| 4 | Entrada de Ana (4321) | PASS | "Hola Ana, entrada 7:35" y "Listo"; vuelve solo al teclado. La checada queda con `photo_status declined` (sin cámara). |
| 5 | Doble toque / reintento: otra checada de la misma persona dentro de 60 s | PASS | "Ya checaste tu entrada a las 7:35. Espera un minuto para volver a checar."; sin fila nueva. Dos clics seguidos en "Checar" (Cajero Uno): una sola entrada en la base. |
| 6 | Salida (Cajero Uno, 5111) | PASS | "Hola Cajero Uno, salida 7:36". Una checada de salida inmediata después responde "Ya checaste tu salida a las 7:36…" (too_soon) en vez de otra entrada. |
| 7 | Entrada olvidada (Ana con entrada de ayer sin salida): la siguiente checada es entrada | PASS | Con la entrada de ayer 9:12 sin salida (más de 16 h), "Hola Ana, entrada 7:37" (no salida). |
| 8 | Bloqueo por intentos: 10 PIN incorrectos seguidos | PASS | "Demasiados intentos con PIN incorrecto. El checador se desbloquea a las 7:50."; 10 filas en `clock_pin_failures`. |
| 9 | PIN correcto (4321) con el checador bloqueado | PASS | Mismo aviso de bloqueo; no se creó ninguna checada (2 filas en `time_entries` antes y después). |
| 10 | Cámara negada (el panel bloquea la cámara) | PASS | Aviso "Sin permiso de cámara: checarás sin foto."; checa sin foto. |
| 11 | Cámara permitida: vista previa, foto de la checada y subida | NO PROBADO | La cámara real no se puede probar en el panel (bloqueada) y `getUserMedia` exige HTTPS fuera de localhost. Pendiente de prueba con HTTPS y un dispositivo real (ver `docs/PRE_PRODUCCION.md`). |
| 12 | Alta de empleado en `/equipo/empleados` (nombre `=1+1`, puesto `+cmd`, PIN 6789) | PASS | "PIN guardado para =1+1. No se vuelve a mostrar."; aparece en la lista. |
| 13 | PIN repetido al dar de alta (4321 de Ana) | PASS | "Ese PIN ya lo usa otra persona."; no se creó. |
| 14 | Presentes ahora (`/equipo/presentes`) | PASS | Lista a Ana (puesto, "Entró a las 7:37") y, tras la salida, deja de aparecer Cajero Uno; "Sin turno" mientras falta más de la entrada anticipada (30 min) para el turno de las 9:00. |
| 15 | Checadas: día anterior con retardo | PASS | Ana, lun 16: "Sin salida", "Turno 09:00–17:00 · Retardo 12 min", entrada 9:12. |
| 16 | Corrección: agregar la salida olvidada (17:30) con motivo y PIN de gerente | PASS | El diálogo de gerente muestra persona, tipo, hora y motivo. PIN incorrecto (111111): "PIN incorrecto." y no se registra. Con 654321 de Gerente Uno: "Listo: la corrección quedó registrada." Ana queda "Completo · Trabajó 8 h 18 min · Retardo 12 min · Extra 18 min" (el caso de la spec §0 al minuto); la salida dice "Corrección · Motivo · Corrigió Mary Kekas · Autorizó Gerente Uno". |
| 17 | Corrección: reemplazar la hora (entrada de hoy 7:37 → 7:30) | PASS | Se ve la fila nueva "Entrada 7:30 · Corrección · Motivo…" y la original "Entrada 7:37 · Corregida por Mary Kekas…" sin borrarse. |
| 18 | Corrección: anular una checada (la salida de Cajero Uno) | PASS | El diálogo advierte "Anular no se puede deshacer…", pide motivo y PIN; Cajero Uno queda "Con entrada abierta", la salida queda en el historial. |
| 19 | Ver y borrar foto | PASS (con foto inyectada) | Se subió una foto de prueba a `clock-photos` y se ligó a la entrada de Cajero Uno. "Ver foto" muestra la imagen (URL firmada, 320 px); "Borrar foto" → "Sí, borrar" → "Foto borrada."; la base deja `photo_path` nulo y `photo_status taken`, el objeto desaparece de Storage y `access_log` anota `clock_photo_forgotten`. La foto no vino de la cámara. |
| 20 | Horarios: editar un turno a mano (`9:00-17:00`) y `descanso` | PASS | El turno de `=1+1` (mié) y el descanso de Ana (sáb) se guardaron al salir de la casilla (comprobado en la base). |
| 21 | Horarios: texto inválido (`abc`) | PASS | "No se entiende el horario. Usa 9:00-17:00, «descanso» o déjalo vacío; inicio y fin no pueden ser iguales."; no se guarda. |
| 22 | Copiar semana anterior a la semana siguiente (23–29 nov) | PASS | "Listo: se copiaron 12 turnos. Las personas dadas de baja no se copian."; en la semana copiada aparecen 11 turnos y 1 descanso y el botón queda con "Esta semana ya tiene turnos: no se puede copiar encima". |
| 23 | Reglas: valor fuera de rango y valor válido | PASS | Tolerancia 200: "Revisa los campos marcados: deben ser números enteros dentro del rango."; 15: "Listo: reglas guardadas."; se devolvió a 10. |
| 24 | Resumen semanal | PASS | Ana: Horas 8 h 18 min, Retardos 12 min en 1 día, Extras 18 min, Incompletos 1 (hoy, con entrada abierta); Cajero Uno: Faltas 1 (lunes sin checar), Incompletos 1; "Ver días" detalla cada día ("lun 16: Completo… Entró 9:12, salió 17:30…"). |
| 25 | Exportar resumen (CSV) | PASS (contenido) | Archivo `asistencia-resumen-2026-11-16.csv`, empieza con BOM UTF-8 (239,187,191), comillas en cada texto, `\r\n`; el nombre `=1+1` sale como `'=1+1` y el puesto `+cmd` como `'+cmd`; Ana `8:18`, 12, 1, `0:18`, 0, 1. No se abrió en Excel ni LibreOffice (ver No probado). |
| 26 | Exportar checadas (CSV) | PASS (contenido) | `asistencia-checadas-2026-11-16_2026-11-22.csv`: cada checada con fecha local, tipo, origen, motivo, quien corrigió y autorizó y estado (Vigente / Sustituida / Anulación); incluye la anulación y la corrección. Sin fotos ni PIN. |
| 27 | Corte de caja: presentes propuestos desde las checadas | PASS | Con Cajero Uno (1111) se abrió turno con fondo $500.00 y Cajero Uno tenía la entrada abierta: en `/caja/turno` "Propuestos por el reloj checador; puedes ajustar.", Cajero Uno marcado y Mesero Uno desmarcado con "Sin checada en este turno"; Cocina "Esta área no tiene empleados asignados." No se cerró el turno (el cierre y el reparto son de 3B). |
| 28 | Mesero (sin `clock.view`) | PASS | Con PIN 2222: el inicio solo ofrece "Caja" (sin "Equipo"); `/equipo` y sus cinco pestañas por URL dicen "No tienes permiso para ver esta sección." |
| 29 | Un negocio nuevo ("Negocio de prueba 4", registrado en el momento) no ve nada de Mary Kekas | PASS | `/equipo/empleados` muestra "Nobody clocks in yet."; presentes, checadas, resumen y horarios no traen ninguna persona de Mary Kekas. |
| 30 | Inglés y tema oscuro: `/checador` y las cinco pestañas de `/equipo` | PASS (medición) | Clase `dark` (fondo rgb(10,10,10)), `lang=en`; textos "Clock", "Wrong PIN. Try again.", "Hi Ana, clocked out 7:42 AM", "Present now", "Time entries", "Weekly summary", etc.; sin claves crudas en las pantallas leídas. Solo texto y colores medidos. |
| 31 | 375 px en `/checador` y las cinco pestañas | PASS (medición) | `scrollWidth` = 375 en las seis; sin botones de menos de 44 px salvo los de Tema/idioma (ver hallazgo D) y la casilla de horas extra (hallazgo E). |
| 32 | 768 px en las cinco pestañas | PASS (medición) | `scrollWidth` 753–768 (la diferencia es la barra de desplazamiento): sin desbordar. |
| 33 | Editar, cambiar PIN y dar de baja a una persona | NO PROBADO | No se ejercitó en pantalla (cubierto por pruebas de base de datos y de capa de servicio). |
| 34 | Diálogos de corrección y de foto a 375 px; pantalla revisada a ojo | NO PROBADO | Solo se midieron las páginas; el panel estaba oculto y sin capturas. |

## Hallazgos

Ninguno corregido en este recorrido. Ninguno bloquea el uso normal.

- A. (Fila 11) La cámara real no se probó: ni la vista previa, ni la foto, ni la subida a `clock-photos` desde el navegador, ni el permiso concedido. Pendiente con HTTPS en un dispositivo real.
- B. (Fila 4) Sin cámara o con el permiso negado la checada queda con `photo_status declined` y en Checadas se lee "No quiso foto"; no se distingue "no hay cámara" de "la persona no quiso". Es aceptable; se anota por si el dueño lo lee como una decisión de la persona.
- C. (Filas 22 y 23) En Horarios, el aviso "Listo: se copiaron 12 turnos…" se queda en pantalla junto a avisos posteriores (reglas guardadas, revisar campos). No confunde pero quedan dos avisos a la vez.
- D. (Fila 31) Los controles de Tema e idioma del pie de `/checador` (componente compartido con el resto de la app) miden 28–30 px de alto, menos de 44 px. Viene de antes del bloque.
- E. (Fila 31) La casilla "Contar como extra el tiempo trabajado fuera del turno" de las reglas mide 20 px; no se comprobó si su etiqueta amplía el área de toque.
- F. (Fila 14) Quien checa más de 30 min antes del turno aparece en Presentes con "Sin turno" hasta que entra en la ventana de entrada anticipada; es lo diseñado (ajuste 16 del plan), pero puede leerse como error.
- G. (Fila 27) En el corte, quien no tiene área de propinas (aquí Gerente Uno) no aparece en la lista de presentes aunque haya checado; es el comportamiento de 3B.
- H. (Filas 5 y 6) El aviso de `too_soon` nombra la hora de la última checada ("Ya checaste tu salida a las 7:36") pero no dice cuántos segundos faltan; el texto pide "Espera un minuto".
- I. El panel del navegador integrado estaba oculto (viewport 0x0): se trabajó sin capturas, igual que en 3B.

## No probado

- Cámara permitida y foto real desde el navegador (fila 11); vista previa, recorte/compresión y subida desde el dispositivo.
- Abrir los dos CSV en Excel o LibreOffice (solo se comprobó el contenido, el BOM y el escape de `=` y `+`).
- Editar, cambiar PIN y dar de baja desde `/equipo/empleados` (fila 33).
- Revisión visual a ojo, diálogos a 375 px y tema oscuro en todas las pestañas (solo medición y texto).
- Cierre del turno con el reparto de propinas por checadas (el cierre es de 3B; aquí solo se vio la propuesta).
- Un negocio con varias sucursales sin caja vinculada (`no_device`).
