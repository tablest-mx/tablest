export const APP_NAME = "Table St.";

/** Eslogan de la plataforma (marca, igual en todos los idiomas). */
export const APP_TAGLINE = "Tu restaurante, bajo control.";

/** Inactividad tras la que la caja se bloquea y cierra la sesión del empleado (15 minutos). */
export const IDLE_LOCK_MS = 15 * 60 * 1000;

/**
 * Inactividad tras la que se bloquea la pantalla de cocina del cocinero (10 horas). La tablet
 * debe quedar encendida durante el servicio, pero una sesión de empleado olvidada no queda
 * abierta para siempre (cubre un turno largo sin tocar la pantalla).
 */
export const KITCHEN_IDLE_LOCK_MS = 10 * 60 * 60 * 1000;

/**
 * Dominio de los correos internos de las cuentas de empleado (`<uuid>@staff.invalid`).
 * `.invalid` está reservado (RFC 2606): no existe ni puede recibir correo. La base de
 * datos usa este mismo valor en `is_staff_email` y en el disparador de `auth.users`
 * (migración 0005): si se cambia aquí hay que cambiarlo allá.
 */
export const STAFF_EMAIL_DOMAIN = "staff.invalid";
