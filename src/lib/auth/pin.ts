import "server-only";
import bcrypt from "bcryptjs";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Hash del PIN de empleado.
 *
 *   hashPin(orgId, pin) = bcrypt( HMAC-SHA256(PIN_PEPPER, orgId + ":" + pin), sal fija del negocio )
 *
 * - Es DETERMINISTA por negocio a propósito: la base exige `unique (org_id, pin_hash)`
 *   para que dos empleados del mismo negocio no compartan PIN. La sal sale del
 *   `orgId` (y del secreto), así que el mismo PIN en dos negocios da hashes distintos.
 * - Un PIN tiene como mucho un millón de valores: bcrypt solo no lo protege de quien
 *   robe la base. La protección real es PIN_PEPPER, un secreto que vive únicamente en
 *   el servidor: sin él los hashes no se pueden probar fuera de línea.
 * - Cambiar PIN_PEPPER o el costo invalida todos los PIN guardados (hay que
 *   restablecerlos) porque el hash deja de coincidir.
 */

const BCRYPT_COST = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** PIN de 4 a 6 dígitos ASCII, sin nada más. */
export function isValidPin(pin: string): boolean {
  return typeof pin === "string" && /^[0-9]{4,6}$/.test(pin) && pin.length <= 6;
}

/**
 * PIN de entrada NUEVO (alta o restablecimiento de cajero, mesero o cocina): 5 o 6 dígitos.
 * Los de 4 dígitos que ya existen siguen entrando (`isValidPin`), pero ya no se dan de alta:
 * con el bloqueo escalonado (0056) un PIN de 5 dígitos resiste años con la cookie del equipo.
 * La base lo exige también (disparador `memberships_new_pin_length`).
 */
export function isValidNewPin(pin: string): boolean {
  return typeof pin === "string" && /^[0-9]{5,6}$/.test(pin) && pin.length <= 6;
}

/**
 * PIN de AUTORIZACIÓN (gerente o dueño): exactamente 6 dígitos. Es una firma que se
 * puede intentar desde la sesión de cualquier empleado, así que no se admiten los de
 * 4 o 5 dígitos que sí valen para entrar a la caja. La base lo exige también.
 */
export function isValidAuthorizationPin(pin: string): boolean {
  return typeof pin === "string" && /^[0-9]{6}$/.test(pin) && pin.length === 6;
}

/** Secreto del servidor. Falla cerrado: sin secreto (o corto) no se hashea nada. */
function pepper(): string {
  const value = process.env.PIN_PEPPER;
  if (!value || value.length < 32) {
    throw new Error("Falta PIN_PEPPER o es demasiado corto (mínimo 32 caracteres)");
  }
  return value;
}

function hmac(secret: string, message: string): Buffer {
  return createHmac("sha256", secret).update(message, "utf8").digest();
}

/** Sal de bcrypt fija: 16 bytes derivados del secreto y de la etiqueta (dominio + `orgId`). */
function fixedSalt(secret: string, label: string): string {
  const bytes = hmac(secret, label).subarray(0, 16);
  return `$2b$${BCRYPT_COST}$${bcrypt.encodeBase64(bytes, 16)}`;
}

/**
 * bcrypt( HMAC(PIN_PEPPER, `${prefix}${org}:${pin}`), sal de HMAC(PIN_PEPPER, `${saltLabel}:${org}`) ).
 * El prefijo y la etiqueta de la sal separan dominios: el mismo PIN da hashes sin relación.
 */
async function pepperedHash(fn: string, orgId: string, pin: string, prefix: string, saltLabel: string) {
  const secret = pepper();
  const org = typeof orgId === "string" ? orgId.toLowerCase() : "";
  if (!UUID.test(org)) throw new Error(`${fn}: negocio inválido`);
  if (!isValidPin(pin)) throw new Error(`${fn}: el PIN debe tener de 4 a 6 dígitos`);
  // 44 caracteres en base64: por debajo del límite de 72 bytes de bcrypt y sin nulos.
  const peppered = hmac(secret, `${prefix}${org}:${pin}`).toString("base64");
  return bcrypt.hash(peppered, fixedSalt(secret, `${saltLabel}:${org}`));
}

export async function hashPin(orgId: string, pin: string): Promise<string> {
  return pepperedHash("hashPin", orgId, pin, "", "pin-salt");
}

/**
 * Hash del PIN de CHECADA (Bloque 4): mismo esquema que `hashPin` (determinista por
 * negocio, porque la base exige `unique (org_id, clock_pin_hash)` y busca a la persona por
 * él), pero con separación de dominio: el PIN de checada no sirve como PIN de caja ni de
 * autorización y viceversa.
 *
 *   hashClockPin(orgId, pin) = bcrypt( HMAC(PIN_PEPPER, "clock:" + orgId + ":" + pin),
 *                                      sal de HMAC(PIN_PEPPER, "clock-pin-salt:" + orgId) )
 */
export async function hashClockPin(orgId: string, pin: string): Promise<string> {
  return pepperedHash("hashClockPin", orgId, pin, "clock:", "clock-pin-salt");
}

/** Compara en tiempo constante el hash del PIN tecleado con el guardado. */
export async function verifyPin(orgId: string, pin: string, hash: string): Promise<boolean> {
  pepper();
  if (!isValidPin(pin) || typeof hash !== "string") return false;
  const computed = Buffer.from(await hashPin(orgId, pin), "utf8");
  const stored = Buffer.from(hash, "utf8");
  return computed.length === stored.length && timingSafeEqual(computed, stored);
}
