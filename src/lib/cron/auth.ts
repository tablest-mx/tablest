import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Autorización de las tareas programadas (Vercel Cron u otro programador): la petición trae
 * `Authorization: Bearer <CRON_SECRET>`. Vercel Cron la envía sola cuando el proyecto tiene la
 * variable `CRON_SECRET`.
 *
 *  - 503: `CRON_SECRET` falta o es corto (la tarea no está configurada; nunca se corre abierta).
 *  - 401: cabecera ausente, mal formada o con otro secreto.
 *  - 200: secreto exacto.
 *
 * Se comparan los SHA-256 de los dos valores con `timingSafeEqual`: mismo largo siempre, así
 * que ni el contenido ni el largo del secreto se filtran por el tiempo de respuesta.
 */

export const MIN_CRON_SECRET_LENGTH = 32;

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function checkCronAuth(header: string | null | undefined, secret: string | undefined): 200 | 401 | 503 {
  if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return 503;
  const m = /^Bearer (.+)$/i.exec(header ?? "");
  const given = m ? m[1] : "";
  // Siempre se compara (también sin cabecera), para que el tiempo no dependa de la entrada.
  const same = timingSafeEqual(digest(given), digest(secret));
  return same && given.length > 0 ? 200 : 401;
}
