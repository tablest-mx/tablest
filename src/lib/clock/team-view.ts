// Ayudantes puros de /equipo (sin React ni servidor): pestañas por permiso, retardo de los
// presentes, validación de los formularios de empleados y orden de la lista. No importa nada
// de servidor para poder usarse también en el navegador.

import { canSeeTeamLink } from "@/lib/auth/nav-links";
import type { PresentRow } from "./service";

export { canSeeTeamLink };

export type TeamTab = "presentes" | "checadas" | "horarios" | "resumen" | "empleados";

const has = (permissions: unknown, key: string): boolean => Array.isArray(permissions) && permissions.includes(key);

/**
 * Pestañas que ve quien tiene estos permisos (comodidad de la pantalla: las acciones los exigen).
 * Cada pestaña sigue al permiso con que se abre su página: Horarios se abre con `clock.view` (en
 * solo lectura si falta `schedule.manage`; editar lo exigen las acciones y la base).
 */
export function teamTabs(permissions: string[]): TeamTab[] {
  const tabs: TeamTab[] = [];
  if (has(permissions, "clock.view")) tabs.push("presentes", "checadas", "horarios", "resumen");
  if (has(permissions, "staff.manage")) tabs.push("empleados");
  return tabs;
}

/** Rutas ya construidas; las que falten saldrían apagadas con "próximamente". */
const READY_TABS: ReadonlySet<TeamTab> = new Set<TeamTab>(["presentes", "checadas", "horarios", "resumen", "empleados"]);

export type TeamTabItem = { key: TeamTab; href: string; ready: boolean };

export function teamTabItems(permissions: string[]): TeamTabItem[] {
  return teamTabs(permissions).map((key) => ({ key, href: `/equipo/${key}`, ready: READY_TABS.has(key) }));
}

/**
 * Minutos de retardo de quien está dentro: entrada contra el INSTANTE de inicio del turno que la
 * base le asignó (`shift_start`, no la fecha de la entrada: un turno nocturno empieza el día
 * anterior). 0 dentro de la tolerancia o antes del turno; null sin turno o con un dato inválido.
 * Minutos enteros hacia abajo, como `computeAttendance`. `_tz` se conserva por la firma del plan:
 * con instantes absolutos la zona no cambia el resultado.
 */
export function presentLate(row: PresentRow, _tz: string, tolerance: number): number | null {
  if (!row.shift_start) return null;
  const start = Date.parse(row.shift_start);
  const at = Date.parse(row.in_at);
  if (Number.isNaN(start) || Number.isNaN(at)) return null;
  const late = Math.floor((at - start) / 60000);
  return late > tolerance ? late : 0;
}

/** Desactivadas que siguen dentro primero (hay que cerrar su entrada); luego por hora y nombre. */
export function presentSort(rows: readonly PresentRow[]): PresentRow[] {
  return [...rows].sort((a, b) => {
    if (a.inactive !== b.inactive) return a.inactive ? -1 : 1;
    const t = Date.parse(a.in_at) - Date.parse(b.in_at);
    if (t !== 0 && !Number.isNaN(t)) return t;
    return a.name.localeCompare(b.name) || a.staff_id.localeCompare(b.staff_id);
  });
}

const MAX_NAME = 80;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** PIN de checada: de 4 a 6 dígitos ASCII (igual que `isValidPin`, sin importar el módulo de servidor). */
const PIN = /^[0-9]{4,6}$/;

/**
 * Atributos de los campos del PIN de checada (alta y cambio). Los navegadores ignoran
 * `autoComplete="off"` en un `type="password"` y ofrecerían guardar el PIN de un empleado en la
 * computadora del gerente (revisión final, M5): `new-password` no rellena nada guardado, el
 * `name` no se parece a "password"/"pin" y se piden ignorar a los gestores de contraseñas.
 */
export function clockPinInputProps(name: "clock-code-new" | "clock-code-change") {
  return {
    name,
    autoComplete: "new-password",
    autoCorrect: "off",
    spellCheck: false,
    "data-1p-ignore": "true",
    "data-lpignore": "true",
    "data-bwignore": "true",
  } as const;
}

export function newPinError(pin: string | null): "pin" | null {
  return typeof pin === "string" && PIN.test(pin) ? null : "pin";
}

/** Alta o edición de una persona: el PIN solo se exige al crear (al editar se ignora). */
export function staffFormError(input: { name: string; pin: string | null; creating: boolean }): "name" | "pin" | null {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > MAX_NAME || CONTROL.test(name)) return "name";
  if (input.creating && newPinError(input.pin) !== null) return "pin";
  return null;
}

const ERROR_KEYS = [
  "unauthenticated",
  "no_device",
  "forbidden",
  "stale",
  "no_open_shift",
  "shift_already_open",
  "open_orders",
  "invalid",
  "not_found",
  "conflict",
  "failed",
] as const;

/** Llave de `equipo.errors.*` para un error de acción; lo desconocido es `failed`. */
export function teamErrorKey(error: string): (typeof ERROR_KEYS)[number] {
  return (ERROR_KEYS as readonly string[]).includes(error) ? (error as (typeof ERROR_KEYS)[number]) : "failed";
}
