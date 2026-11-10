export const APP_NAME = "Table St.";

/** Inactividad tras la que la caja se bloquea y cierra la sesión del empleado (2 minutos). */
export const IDLE_LOCK_MS = 120_000;

/**
 * Dominio de los correos internos de las cuentas de empleado (`<uuid>@staff.invalid`).
 * `.invalid` está reservado (RFC 2606): no existe ni puede recibir correo. La base de
 * datos usa este mismo valor en `is_staff_email` y en el disparador de `auth.users`
 * (migración 0005): si se cambia aquí hay que cambiarlo allá.
 */
export const STAFF_EMAIL_DOMAIN = "staff.invalid";
