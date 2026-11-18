import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Vinculación de la computadora de caja: una cookie firmada que dice a qué negocio,
 * sucursal y equipo (fila de `devices`) está ligada esta computadora.
 *
 * La cookie NO da acceso a nada por sí sola: solo decide qué lista de empleados se
 * muestra y contra qué negocio se verifica un PIN. Quien la tenga todavía necesita
 * el PIN de un empleado activo de ese negocio. Aun así va firmada (HMAC-SHA256 con
 * DEVICE_COOKIE_SECRET) y se verifica en cada uso, para que nadie pueda apuntar su
 * navegador al negocio de otro y ver los nombres de su personal o probar PIN.
 *
 * Formato (v2): base64url(JSON {v, o, b, d, t}) + "." + base64url(firma), donde `d` es el
 * id de la fila de `devices` (migración 0037). La firma solo prueba que la cookie la
 * emitió el servidor; que el equipo siga vinculado (no eliminado) lo comprueba
 * `readDevice` (src/lib/auth/session.ts) en la base. Las cookies v1 (sin `d`) ya no
 * valen: hay que volver a vincular cada equipo una vez.
 */

export const DEVICE_COOKIE = "caja_device";

export interface DeviceLink {
  orgId: string;
  branchId: string;
  /** Id de la fila de `devices` de este equipo. */
  deviceId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = 2;
/** Vigencia de una vinculación: pasado un año hay que volver a vincular la computadora. */
export const DEVICE_LINK_MAX_AGE_S = 60 * 60 * 24 * 365;

function secret(): string {
  const value = process.env.DEVICE_COOKIE_SECRET;
  if (!value || value.length < 32) {
    throw new Error("Falta DEVICE_COOKIE_SECRET o es demasiado corto (mínimo 32 caracteres)");
  }
  return value;
}

function sign(key: string, payload: string): Buffer {
  return createHmac("sha256", key).update(`caja-device.v${VERSION}.${payload}`, "utf8").digest();
}

/** Valor de la cookie para esta vinculación. Falla si falta el secreto o un identificador es inválido. */
export function signDevice(link: DeviceLink, now: number = Date.now()): string {
  const key = secret();
  const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");
  const orgId = lower(link.orgId);
  const branchId = lower(link.branchId);
  const deviceId = lower(link.deviceId);
  if (!UUID.test(orgId) || !UUID.test(branchId) || !UUID.test(deviceId)) {
    throw new Error("signDevice: vinculación inválida");
  }
  const payload = Buffer.from(
    JSON.stringify({ v: VERSION, o: orgId, b: branchId, d: deviceId, t: now }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${sign(key, payload).toString("base64url")}`;
}

/**
 * Devuelve la vinculación si la firma es válida y no ha vencido; si no (ausente,
 * alterada, firmada con otro secreto, vencida, de la versión 1 o sin secreto
 * configurado), `null`: la computadora se trata como no vinculada. Nunca lanza: se usa
 * en cada petición. La vigencia se comprueba aquí con la fecha FIRMADA: no depende de
 * que el navegador respete la caducidad de la cookie.
 *
 * Solo verifica la firma; no consulta la base. Fuera del proxy, usa `readDevice`, que
 * además confirma que el equipo no se eliminó.
 */
export function verifyDevice(
  value: string | undefined | null,
  now: number = Date.now(),
): DeviceLink | null {
  if (!value || typeof value !== "string" || value.length > 1024) return null;
  const parts = value.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let key: string;
  try {
    key = secret();
  } catch {
    return null;
  }
  const expected = sign(key, parts[0]);
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
      v?: unknown;
      o?: unknown;
      b?: unknown;
      d?: unknown;
      t?: unknown;
    } | null;
    if (data === null || typeof data !== "object") return null;
    if (data.v !== VERSION) return null;
    if (typeof data.o !== "string" || typeof data.b !== "string" || typeof data.d !== "string") return null;
    if (!UUID.test(data.o) || !UUID.test(data.b) || !UUID.test(data.d)) return null;
    if (typeof data.t !== "number" || !Number.isFinite(data.t)) return null;
    const ageMs = now - data.t;
    // Ni vencida ni fechada en el futuro (más allá de un desfase de reloj razonable).
    if (ageMs > DEVICE_LINK_MAX_AGE_S * 1000 || ageMs < -5 * 60 * 1000) return null;
    return { orgId: data.o, branchId: data.b, deviceId: data.d };
  } catch {
    return null;
  }
}

/** Opciones de la cookie: solo servidor (httpOnly), mismo sitio, un año. */
export function deviceCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: DEVICE_LINK_MAX_AGE_S,
  };
}
