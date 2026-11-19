import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizeDeviceManager } from "@/lib/auth/link";
import { fail, mapRpcError, ok, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import { getPrintConfig } from "@/lib/print/config";
import { createAdminClient } from "@/lib/supabase/server";
import { LogoError, MAX_LOGO_BYTES, monoWidthFor, processLogo, type LogoErrorCode } from "./images";
import { createLimiter } from "./limiter";
import { fallbackBusinessName, normalizeBusinessName } from "./names";
import type { BusinessProfile } from "./types";

/**
 * Perfil del negocio (Personalización, Tarea 2): nombre comercial y logo.
 *
 * Lectura con la sesión de quien llama (RLS de `business_profile`, 0046: cualquier miembro activo).
 * Escritura: dueño o gerente activo CON CORREO (`authorizeDeviceManager` aquí, y la base lo exige
 * otra vez en `set_business_profile`). Los archivos los sube y borra SOLO el servidor con la clave
 * de servicio; el bucket no tiene políticas de escritura para clientes.
 *
 * CÓMO SE SIRVE EL LOGO (decisión): el bucket `business-logos` es PRIVADO y la app entrega URLs
 * FIRMADAS de corta duración (`LOGO_URL_TTL_SECONDS`). `getBusinessProfile` firma con el cliente
 * que recibe: en tablero, caja, ajustes y tickets es la SESIÓN de quien pide, y Storage aplica al
 * firmar la política de lectura del bucket (0046), así que nadie obtiene la URL del logo de otro
 * negocio aunque conozca su ruta. EXCEPCIÓN: la pantalla de PIN (`/caja/unlock`) no tiene sesión de
 * nadie y usa `getDeviceBrand` con la clave de servicio, acotada al negocio de la cookie de
 * vinculación (firmada y verificada): solo nombre y logo de color, firmado por 120 s. Se eligió sobre una ruta de app con control de acceso porque no agrega
 * superficie (ni ruta pública nueva ni proxy de archivos) y el control queda en la base. Si la URL
 * caduca con la pantalla abierta, la imagen ya cargada sigue en pantalla; una carga nueva falla y
 * se muestra solo el texto.
 *
 * Un fallo con el logo NUNCA rompe: si firmar falla (archivo inexistente, error de Storage), el
 * perfil se devuelve igual con `logoUrl`/`logoMonoUrl` en null.
 */

export const BUSINESS_LOGO_BUCKET = "business-logos";
/** Vida de las URLs firmadas del logo (15 min). */
export const LOGO_URL_TTL_SECONDS = 15 * 60;
/** Vida de la URL del logo en la pantalla de PIN (firmada con la clave de servicio): 2 min. */
export const DEVICE_LOGO_URL_TTL_SECONDS = 120;

export type BrandingCtx = { db: SupabaseClient; orgId: string };

export type { BusinessProfile };

/** Error de subida: los de siempre más el motivo concreto del archivo (para el mensaje). */
export type BrandingResult<T> = { ok: true; data: T } | { ok: false; error: OrderErrorKey | LogoErrorCode };

type LogoPair = { color: string; mono: string };
type Stored = { name: string | null; logo: LogoPair | null };
type Change = { name: string | null } | { logo: LogoPair | null };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
/** Escrituras de más si otra escritura se cruza (ver `writeProfile`). */
const MAX_RETRIES = 3;
/** Como mucho 2 logos procesándose a la vez por proceso del servidor (CPU y memoria acotadas). */
const logoSlots = createLimiter(2);

/** ¿La ruta es `<orgId>/<uuid>.<ext>` en minúsculas, dentro de la carpeta del negocio? */
function isLogoPath(orgId: string, path: unknown, ext: "webp" | "png"): path is string {
  return (
    typeof path === "string" &&
    UUID_RE.test(orgId) &&
    new RegExp(`^${orgId.toLowerCase()}/${UUID}\\.${ext}$`).test(path)
  );
}

const sameLogo = (x: LogoPair | null, y: LogoPair | null) =>
  x === y || (x !== null && y !== null && x.color === y.color && x.mono === y.mono);

function logFailure(where: string, error: { code?: string; message?: string }) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("marca: error de base", where, error.code || "sin codigo");
  return fail(key);
}

function toStored(name: unknown, color: unknown, mono: unknown): Stored {
  return {
    name: typeof name === "string" ? name : null,
    logo: typeof color === "string" && typeof mono === "string" ? { color, mono } : null,
  };
}

/** URLs firmadas con la sesión de quien pide; null por cada una que falle. Nunca lanza. */
async function signLogo(db: SupabaseClient, logo: LogoPair): Promise<[string | null, string | null]> {
  try {
    const { data, error } = await db.storage
      .from(BUSINESS_LOGO_BUCKET)
      .createSignedUrls([logo.color, logo.mono], LOGO_URL_TTL_SECONDS);
    if (error || !data) return [null, null];
    const url = (path: string) => {
      const item = data.find((d) => d.path === path);
      return item && !item.error && item.signedUrl ? item.signedUrl : null;
    };
    return [url(logo.color), url(logo.mono)];
  } catch {
    return [null, null];
  }
}

/**
 * Perfil del negocio para pantallas y tickets. Si el negocio no es visible para la sesión (otro
 * negocio, sin sesión o membresía inactiva): `forbidden`.
 */
export async function getBusinessProfile(ctx: BrandingCtx): Promise<OrderResult<BusinessProfile>> {
  const profile = await ctx.db
    .from("business_profile")
    .select("display_name, logo_path, logo_mono_path")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ display_name: string | null; logo_path: string | null; logo_mono_path: string | null }>();
  if (profile.error) return logFailure("business_profile", profile.error);

  const org = await ctx.db.from("orgs").select("name").eq("id", ctx.orgId).maybeSingle<{ name: string }>();
  if (org.error) return logFailure("orgs", org.error);
  if (!org.data) return fail("forbidden");

  const row = profile.data;
  const stored = toStored(row?.display_name, row?.logo_path, row?.logo_mono_path);
  const [logoUrl, logoMonoUrl] = stored.logo ? await signLogo(ctx.db, stored.logo) : [null, null];
  return ok({
    displayName: stored.name ?? fallbackBusinessName(org.data.name),
    commercialName: stored.name,
    hasLogo: stored.logo !== null,
    logoUrl,
    logoMonoUrl,
  });
}

/**
 * Marca para la pantalla de PIN de la caja (sin sesión): `admin` es el cliente con clave de
 * servicio y `orgId` sale de la cookie de vinculación ya verificada. Lee SOLO el nombre y la ruta
 * del logo de color (nunca la versión de ticket) y firma solo ese archivo con vida corta
 * (`DEVICE_LOGO_URL_TTL_SECONDS`). null si el negocio no existe o la lectura falla. Nunca lanza.
 */
export async function getDeviceBrand(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ displayName: string; logoUrl: string | null } | null> {
  try {
    const org = await admin.from("orgs").select("name").eq("id", orgId).maybeSingle<{ name: string }>();
    if (org.error || !org.data) return null;
    const profile = await admin
      .from("business_profile")
      .select("display_name, logo_path")
      .eq("org_id", orgId)
      .maybeSingle<{ display_name: string | null; logo_path: string | null }>();
    if (profile.error) return null;
    const name = profile.data?.display_name;
    const path = profile.data?.logo_path;
    let logoUrl: string | null = null;
    if (isLogoPath(orgId, path, "webp")) {
      const signed = await admin.storage.from(BUSINESS_LOGO_BUCKET).createSignedUrl(path, DEVICE_LOGO_URL_TTL_SECONDS);
      logoUrl = !signed.error && signed.data?.signedUrl ? signed.data.signedUrl : null;
    }
    return { displayName: typeof name === "string" ? name : fallbackBusinessName(org.data.name), logoUrl };
  } catch {
    return null;
  }
}

/**
 * Solo el nombre a mostrar (para el título de la pestaña): sin firmar URLs ni tocar Storage. Con la
 * sesión de quien llama; null si el negocio no es visible o la lectura falla. Nunca lanza.
 */
export async function getBusinessDisplayName(ctx: BrandingCtx): Promise<string | null> {
  try {
    const [profile, org] = await Promise.all([
      ctx.db
        .from("business_profile")
        .select("display_name")
        .eq("org_id", ctx.orgId)
        .maybeSingle<{ display_name: string | null }>(),
      ctx.db.from("orgs").select("name").eq("id", ctx.orgId).maybeSingle<{ name: string }>(),
    ]);
    if (profile.error || org.error || !org.data) return null;
    const name = profile.data?.display_name;
    return typeof name === "string" ? name : fallbackBusinessName(org.data.name);
  } catch {
    return null;
  }
}

async function readStored(ctx: BrandingCtx): Promise<OrderResult<Stored>> {
  const { data, error } = await ctx.db
    .from("business_profile")
    .select("display_name, logo_path, logo_mono_path")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ display_name: string | null; logo_path: string | null; logo_mono_path: string | null }>();
  if (error) return logFailure("business_profile", error);
  return ok(toStored(data?.display_name, data?.logo_path, data?.logo_mono_path));
}

/** Llama a `set_business_profile`; devuelve lo que había ANTES de escribir. */
async function callSet(ctx: BrandingCtx, next: Stored): Promise<OrderResult<Stored>> {
  const { data, error } = await ctx.db.rpc("set_business_profile", {
    p_org: ctx.orgId,
    p_display_name: next.name,
    p_logo_path: next.logo?.color ?? null,
    p_logo_mono_path: next.logo?.mono ?? null,
  });
  if (error) return logFailure("set_business_profile", error);
  const r = (data ?? {}) as Record<string, unknown>;
  return ok(toStored(r.previous_display_name, r.previous_logo_path, r.previous_logo_mono_path));
}

/**
 * Cambia SOLO una parte del perfil (nombre o logo) y devuelve el logo que la escritura reemplazó
 * (para borrar sus archivos). La función de la base reemplaza la fila completa y devuelve lo
 * anterior bajo bloqueo; si otra escritura se cruzó entre la lectura y la escritura (o entre
 * reintentos), la parte que esta operación no cambia se restaura con el valor de la otra
 * escritura y se vuelve a escribir. Así guardar el nombre mientras alguien sube un logo no
 * revierte el logo a archivos ya borrados ni deja huérfanos.
 */
async function writeProfile(
  ctx: BrandingCtx,
  change: Change,
): Promise<OrderResult<{ replaced: LogoPair | null; final: Stored }>> {
  const current = await readStored(ctx);
  if (!current.ok) return current;
  const changesName = "name" in change;
  let sent: Stored = {
    name: changesName ? change.name : current.data.name,
    logo: "logo" in change ? change.logo : current.data.logo,
  };
  let res = await callSet(ctx, sent);
  if (!res.ok) return res;
  const replaced = changesName ? null : res.data.logo;

  let expected = current.data;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const prev = res.data;
    const next: Stored = { ...sent };
    // En la primera escritura, lo que esta operación cambia gana; después, cualquier diferencia
    // con lo que escribimos es de otra escritura más nueva y se respeta.
    if ((attempt > 0 || !changesName) && prev.name !== expected.name) next.name = prev.name;
    if ((attempt > 0 || changesName) && !sameLogo(prev.logo, expected.logo)) next.logo = prev.logo;
    if (next.name === sent.name && sameLogo(next.logo, sent.logo)) break;
    expected = sent;
    sent = next;
    res = await callSet(ctx, sent);
    if (!res.ok) return res;
  }
  return ok({ replaced, final: sent });
}

/** Borra archivos de logo del negocio. Solo rutas `<orgId>/<uuid>.webp|png`. Nunca lanza. */
async function deleteLogoFiles(orgId: string, logo: LogoPair | null): Promise<void> {
  if (!logo) return;
  const paths = [logo.color, logo.mono].filter(
    (p) => isLogoPath(orgId, p, "webp") || isLogoPath(orgId, p, "png"),
  );
  if (paths.length === 0) return;
  try {
    const { error } = await createAdminClient().storage.from(BUSINESS_LOGO_BUCKET).remove(paths);
    if (error) console.error("marca: borrado de logo falló");
  } catch {
    console.error("marca: borrado de logo falló");
  }
}

async function authorize(ctx: BrandingCtx): Promise<OrderResult<BrandingCtx>> {
  const allowed = await authorizeDeviceManager(ctx.db, ctx.orgId);
  if (!allowed.ok) return fail(allowed.error);
  return ok({ db: ctx.db, orgId: allowed.orgId });
}

/**
 * Guarda el nombre comercial (recortado). Vacío o null: sin nombre comercial (vuelve al del
 * negocio). Mal formado: `invalid` sin tocar la base. El logo no cambia.
 */
export async function saveBusinessName(ctx: BrandingCtx, raw: unknown): Promise<OrderResult<null>> {
  let name: string | null = null;
  if (!(raw === null || (typeof raw === "string" && raw.trim() === ""))) {
    name = normalizeBusinessName(raw);
    if (name === null) return fail("invalid");
  }
  const allowed = await authorize(ctx);
  if (!allowed.ok) return allowed;
  const written = await writeProfile(allowed.data, { name });
  return written.ok ? ok(null) : written;
}

/**
 * Sube un logo: valida → procesa (color + mono al ancho del papel configurado) → sube los dos →
 * guarda las rutas → SOLO ENTONCES borra los archivos anteriores. Si la imagen no vale no se sube
 * nada; si la base no acepta la escritura se borran los archivos nuevos (compensación).
 */
export async function uploadBusinessLogo(ctx: BrandingCtx, file: File): Promise<BrandingResult<null>> {
  const f = file as unknown;
  if (typeof f !== "object" || f === null || typeof (f as File).arrayBuffer !== "function") return fail("invalid");
  const size = (f as File).size;
  if (typeof size !== "number" || size <= 0) return { ok: false, error: "empty" };
  if (size > MAX_LOGO_BYTES) return { ok: false, error: "too_big" };

  const allowed = await authorize(ctx);
  if (!allowed.ok) return allowed;
  const actx = allowed.data;

  // Ancho del papel actual; si no se puede leer, 384 (cabe en los dos papeles).
  const print = await getPrintConfig(actx);
  const maxMonoWidth = print.ok ? monoWidthFor(print.data.widthMm) : 384;

  let processed: { color: Buffer; mono: Buffer };
  try {
    const input = Buffer.from(await (f as File).arrayBuffer());
    processed = await logoSlots(() => processLogo(input, { maxMonoWidth }));
  } catch (e) {
    return e instanceof LogoError ? { ok: false, error: e.code } : fail("failed");
  }

  const org = actx.orgId.toLowerCase();
  const fresh: LogoPair = { color: `${org}/${randomUUID()}.webp`, mono: `${org}/${randomUUID()}.png` };
  try {
    const bucket = createAdminClient().storage.from(BUSINESS_LOGO_BUCKET);
    const up1 = await bucket.upload(fresh.color, processed.color, { contentType: "image/webp", upsert: false });
    const up2 = up1.error
      ? up1
      : await bucket.upload(fresh.mono, processed.mono, { contentType: "image/png", upsert: false });
    if (up1.error || up2.error) {
      console.error("marca: subida de logo falló");
      await deleteLogoFiles(org, fresh);
      return fail("failed");
    }
  } catch {
    console.error("marca: subida de logo falló");
    await deleteLogoFiles(org, fresh);
    return fail("failed");
  }

  const written = await writeProfile(actx, { logo: fresh });
  if (!written.ok) {
    await deleteLogoFiles(org, fresh); // compensación
    return written;
  }
  const { replaced, final } = written.data;
  if (replaced && !sameLogo(replaced, final.logo)) await deleteLogoFiles(org, replaced);
  return ok(null);
}

/** Quita el logo: primero la fila (rutas en null), después los dos archivos. */
export async function removeBusinessLogo(ctx: BrandingCtx): Promise<OrderResult<null>> {
  const allowed = await authorize(ctx);
  if (!allowed.ok) return allowed;
  const written = await writeProfile(allowed.data, { logo: null });
  if (!written.ok) return written;
  const { replaced, final } = written.data;
  if (replaced && !sameLogo(replaced, final.logo)) await deleteLogoFiles(allowed.data.orgId, replaced);
  return ok(null);
}
