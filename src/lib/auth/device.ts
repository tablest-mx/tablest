import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Vinculación de la computadora de caja: una cookie firmada que dice a qué negocio
 * y sucursal está ligada esta computadora.
 *
 * La cookie NO da acceso a nada por sí sola: solo decide qué lista de empleados se
 * muestra y contra qué negocio se verifica un PIN. Quien la tenga todavía necesita
 * el PIN de un empleado activo de ese negocio. Aun así va firmada (HMAC-SHA256 con
 * DEVICE_COOKIE_SECRET) y se verifica en cada uso, para que nadie pueda apuntar su
 * navegador al negocio de otro y ver los nombres de su personal o probar PIN.
 *
 * Formato: base64url(JSON {v, o, b, t}) + "." + base64url(firma).
 */

export const DEVICE_COOKIE = "caja_device";

export interface DeviceLink {
  orgId: string;
  branchId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = 1;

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

/** Valor de la cookie para esta vinculación. Falla si falta el secreto. */
export function signDevice(link: DeviceLink): string {
  const key = secret();
  const orgId = link.orgId.toLowerCase();
  const branchId = link.branchId.toLowerCase();
  if (!UUID.test(orgId) || !UUID.test(branchId)) throw new Error("signDevice: vinculación inválida");
  const payload = Buffer.from(
    JSON.stringify({ v: VERSION, o: orgId, b: branchId, t: Date.now() }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${sign(key, payload).toString("base64url")}`;
}

/**
 * Devuelve la vinculación si la firma es válida; si no (ausente, alterada, firmada
 * con otro secreto o sin secreto configurado), `null`: la computadora se trata como
 * no vinculada. Nunca lanza: se usa en cada petición.
 */
export function verifyDevice(value: string | undefined | null): DeviceLink | null {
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
    };
    if (data.v !== VERSION || typeof data.o !== "string" || typeof data.b !== "string") return null;
    if (!UUID.test(data.o) || !UUID.test(data.b)) return null;
    return { orgId: data.o, branchId: data.b };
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
    maxAge: 60 * 60 * 24 * 365,
  };
}
