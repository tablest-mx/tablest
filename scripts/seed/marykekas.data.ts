/**
 * Datos de PRUEBA de Mary Kekas (solo desarrollo local, `npm run seed:marykekas`): negocio de
 * prueba, empleados con PIN conocidos, propinas y checador. El catálogo (menú, precios,
 * promociones, mesas de ejemplo) vive en `catalogo.marykekas.ts` y se reexporta aquí.
 * El seed de producción NO importa este archivo.
 */

export * from "./catalogo.marykekas";

export const ORG_NAME = "Mary Kekas (prueba)";
export const BRANCH_NAME = "Matriz";
export const OWNER_DISPLAY_NAME = "Mary Kekas (dueña de prueba)";
/**
 * Empleados de PRUEBA (Bloque 3B). Los PIN son valores de ejemplo para el entorno local, no reales.
 * Cajero, mesero y cocina entran con PIN de 5 o 6 dígitos (los PIN nuevos no admiten 4 desde la 0056;
 * un negocio sembrado antes conserva 1111/2222/3333, que siguen entrando); el gerente y el dueño tienen cuenta con correo
 * y su PIN de AUTORIZACIÓN (exactamente 6 dígitos) firma descuentos y reembolsos de un cajero.
 */
export const STAFF = [
  { role: "cashier", displayName: "Cajero Uno", pin: "11111", tipArea: "Caja" },
  { role: "waiter", displayName: "Mesero Uno", pin: "22222", tipArea: "Servicio" },
  { role: "cook", displayName: "Cocinero Uno", pin: "33333", tipArea: "Cocina" },
] as const;
export const MANAGER_DISPLAY_NAME = "Gerente Uno";
export const MANAGER_AUTH_PIN = "654321";
export const OWNER_AUTH_PIN = "123456";

/** Propinas por defecto: modo `staff`, áreas que suman 100 % (puntos base). */
export const TIP_MODE = "staff" as const;
export const TIP_AREAS = [
  { name: "Servicio", shareBps: 6000 },
  { name: "Cocina", shareBps: 3000 },
  { name: "Caja", shareBps: 1000 },
] as const;

/**
 * Personas que CHECAN en el reloj checador (Bloque 4). El PIN de checada es propio, distinto del
 * PIN de caja (valores de ejemplo para el entorno local, no reales). Ana no tiene cuenta en el
 * sistema; Cajero Uno se enlaza a su membresía. Turnos de lunes a viernes de la semana actual.
 */
export const CLOCK_STAFF = [
  { name: "Ana", roleTitle: "Cocina", clockPin: "4321", linkedTo: null },
  { name: "Cajero Uno", roleTitle: "Caja", clockPin: "5111", linkedTo: "Cajero Uno" },
] as const;
export const CLOCK_SHIFT = { startsAt: "09:00", endsAt: "17:00", days: 5 } as const;
