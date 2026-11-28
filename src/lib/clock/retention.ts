// Plazo de conservación de las fotos del checador (decisión del dueño, 2026-11-28): se
// conservan el mes en curso (calendario, en la zona de la sucursal) y 10 días más. Es decir,
// las fotos de un mes M se borran cuando pasan 10 días del fin de M.
//
// Puro (sin imports de servidor): lo usan el borrado programado y las pruebas.

import { addDays, localDate, zonedToUtc } from "./time";

/** Días de gracia después del fin del mes de la foto. */
export const PHOTO_GRACE_DAYS = 10;

/**
 * Corte de retención en `tz`: toda foto con `occurred_at` ANTERIOR a este instante ya venció.
 * Es la medianoche local del día 1 del mes que contenía (hoy local − 10 días). Ejemplo en
 * Cancún: el 10 de diciembre el corte es el 1 de noviembre (noviembre aún se conserva); el 11
 * de diciembre es el 1 de diciembre (noviembre ya se borra). Lanza si la zona o la fecha no
 * son válidas: nunca se adivina un corte.
 */
export function photoRetentionCutoff(now: Date, tz: string): Date {
  const ms = now.getTime();
  if (!Number.isFinite(ms)) throw new Error("fecha inválida");
  const graceDay = addDays(localDate(now.toISOString(), tz), -PHOTO_GRACE_DAYS);
  return zonedToUtc(`${graceDay.slice(0, 7)}-01`, "00:00", tz);
}

/** ¿La foto de una checada hecha en `occurredAt` ya venció en `now` en la zona `tz`? */
export function isPhotoExpired(occurredAt: string, now: Date, tz: string): boolean {
  const at = Date.parse(occurredAt);
  if (!Number.isFinite(at)) throw new Error("fecha inválida");
  return at < photoRetentionCutoff(now, tz).getTime();
}
