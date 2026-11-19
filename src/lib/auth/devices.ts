import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { authorizeDeviceManager } from "./link";

/**
 * Dispositivos: las computadoras/tabletas vinculadas como caja (tabla `devices`, 0037).
 *
 * - Leer y renombrar va con la sesión de quien lo pide (`caller`): aplica el RLS (solo
 *   dueño o gerente activo con correo de ese negocio) y además se comprueba aquí con
 *   `authorizeDeviceManager`.
 * - Crear y eliminar va con el cliente de servicio (el cliente no tiene esos privilegios),
 *   SIEMPRE después de autorizar y SIEMPRE filtrando por el negocio autorizado: un id de
 *   otro negocio no encuentra nada.
 * - Eliminar la fila corta el acceso del equipo: `readDevice` deja de aceptar su cookie.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 60;
const DEFAULT_PREFIX = "Caja";

export interface DeviceRow {
  id: string;
  name: string;
  branchId: string;
  branchName: string;
  linkedByName: string | null;
  linkedAt: string;
  lastSeenAt: string | null;
}

export type RenameResult = "ok" | "invalid" | "not_found" | "forbidden";
export type RemoveResult = "ok" | "not_found" | "forbidden";

/**
 * Nombre por defecto de un equipo nuevo: "Caja N" con el menor N (desde 1) que no use ya
 * otro equipo de la sucursal. Compara sin distinguir mayúsculas ni espacios de más.
 */
export function defaultDeviceName(existing: string[]): string {
  const used = new Set<number>();
  const pattern = new RegExp(`^${DEFAULT_PREFIX}\\s+([1-9][0-9]{0,5})$`, "i");
  for (const raw of Array.isArray(existing) ? existing : []) {
    if (typeof raw !== "string") continue;
    const m = pattern.exec(raw.trim());
    if (m) used.add(Number(m[1]));
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `${DEFAULT_PREFIX} ${n}`;
}

/**
 * Caracteres que no pueden ir en un nombre de equipo (igual que el check de la migración
 * 0038): de control (U+0000–U+001F, U+007F), de ancho cero y marcas de dirección
 * (U+200B–U+200F) y de incrustación/aislamiento de dirección (U+202A–U+202E,
 * U+2066–U+2069). Servirían para que dos equipos se vean iguales o para voltear el texto.
 */
const FORBIDDEN_NAME_CHARS = /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/u;

/**
 * Nombre de equipo limpio (sin espacios al borde, de 1 a 60 caracteres, sin caracteres
 * de control, invisibles ni de dirección de texto) o `null` si no vale.
 */
export function normalizeDeviceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (FORBIDDEN_NAME_CHARS.test(name)) return null;
  // Caracteres (puntos de código), como `char_length` de Postgres.
  const length = [...name].length;
  return length >= 1 && length <= NAME_MAX ? name : null;
}

/** El equipo que se quería reemplazar ya lo reemplazó otra petición (índice único de 0047). */
export class DuplicateLinkError extends Error {
  constructor() {
    super("createDevice: ya reemplazado");
    this.name = "DuplicateLinkError";
  }
}

/**
 * Registra un equipo. Quien llama ya autorizó la vinculación (`authorizeDeviceLink`).
 * `replacesDeviceId` es el equipo anterior de esta computadora (si lo había): solo una fila
 * puede reemplazarlo, y un segundo intento lanza `DuplicateLinkError` (doble envío).
 * Lanza si el nombre no vale o si la base lo rechaza (p. ej. sucursal de otro negocio).
 */
export async function createDevice(
  admin: SupabaseClient,
  input: { orgId: string; branchId: string; membershipId: string; name: string; replacesDeviceId?: string | null },
): Promise<{ id: string }> {
  const name = normalizeDeviceName(input.name);
  if (!name) throw new Error("createDevice: nombre inválido");
  const { data, error } = await admin
    .from("devices")
    .insert({
      org_id: input.orgId,
      branch_id: input.branchId,
      linked_by: input.membershipId,
      name,
      replaces_device_id: input.replacesDeviceId ?? null,
    })
    .select("id")
    .single<{ id: string }>();
  if (error?.code === "23505") throw new DuplicateLinkError();
  if (error || !data) throw new Error(`createDevice: ${error?.code ?? "sin datos"}`);
  return { id: data.id };
}

/**
 * Equipos del negocio, con su sucursal y quién los vinculó, para dueño o gerente.
 * Quien no administra equipos de ese negocio recibe una lista vacía. Lanza si falla la
 * consulta (la pantalla muestra el error en vez de una lista vacía que mienta).
 */
export async function listDevices(caller: SupabaseClient, orgId: string): Promise<DeviceRow[]> {
  const allowed = await authorizeDeviceManager(caller, orgId);
  if (!allowed.ok) return [];
  const { data, error } = await caller
    .from("devices")
    .select("id, name, branch_id, linked_by, linked_at, last_seen_at")
    .eq("org_id", allowed.orgId)
    .order("linked_at", { ascending: true });
  if (error) throw new Error(`listDevices: ${error.code}`);
  const devices = (data ?? []) as {
    id: string;
    name: string;
    branch_id: string;
    linked_by: string | null;
    linked_at: string;
    last_seen_at: string | null;
  }[];
  if (devices.length === 0) return [];

  const branchIds = [...new Set(devices.map((d) => d.branch_id))];
  const memberIds = [...new Set(devices.map((d) => d.linked_by).filter((v): v is string => v !== null))];
  const [branches, members] = await Promise.all([
    caller.from("branches").select("id, name").eq("org_id", allowed.orgId).in("id", branchIds),
    memberIds.length > 0
      ? caller.from("memberships").select("id, display_name").eq("org_id", allowed.orgId).in("id", memberIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (branches.error) throw new Error(`listDevices: ${branches.error.code}`);
  if (members.error) throw new Error(`listDevices: ${members.error.code}`);
  const branchName = new Map(
    ((branches.data ?? []) as { id: string; name: string }[]).map((r) => [r.id, r.name]),
  );
  const memberName = new Map(
    ((members.data ?? []) as { id: string; display_name: string }[]).map((r) => [r.id, r.display_name]),
  );

  return devices.map((d) => ({
    id: d.id,
    name: d.name,
    branchId: d.branch_id,
    branchName: branchName.get(d.branch_id) ?? "",
    linkedByName: d.linked_by ? (memberName.get(d.linked_by) ?? null) : null,
    linkedAt: d.linked_at,
    lastSeenAt: d.last_seen_at,
  }));
}

const DETAIL_MAX = 200;

/**
 * `detail` de la bitácora para un evento de equipo (`device_linked`, `device_unlinked`,
 * `device_removed`, `device_renamed`): id y nombre del equipo, recortado a 200 caracteres.
 */
export function deviceLogDetail(id: string, name: string): string {
  return `${id} ${name}`.slice(0, DETAIL_MAX);
}

/** Anota en la bitácora; si falla, solo se informa (la acción ya ocurrió). */
async function logDeviceEvent(
  admin: SupabaseClient | null,
  orgId: string,
  actorMembershipId: string,
  event: "device_renamed" | "device_removed",
  detail: string,
): Promise<void> {
  try {
    const { error } = await (admin ?? createAdminClient())
      .from("access_log")
      .insert({ org_id: orgId, actor_membership_id: actorMembershipId, event, detail: detail.slice(0, DETAIL_MAX) });
    if (error) console.error("access_log falló", { code: error.code });
  } catch {
    console.error("access_log falló");
  }
}

/** Renombra un equipo del negocio. Solo dueño o gerente activo con correo. */
export async function renameDevice(
  caller: SupabaseClient,
  orgId: string,
  id: string,
  name: string,
  admin: SupabaseClient | null = null,
): Promise<RenameResult> {
  const clean = normalizeDeviceName(name);
  if (!clean) return "invalid";
  const allowed = await authorizeDeviceManager(caller, orgId);
  if (!allowed.ok) return "forbidden";
  if (typeof id !== "string" || !UUID.test(id)) return "not_found";

  // Con la sesión de quien lo pide: el RLS vuelve a exigir que administre ese negocio.
  const { data, error } = await caller
    .from("devices")
    .update({ name: clean })
    .eq("id", id.toLowerCase())
    .eq("org_id", allowed.orgId)
    .select("id");
  if (error) throw new Error(`renameDevice: ${error.code}`);
  if (!data || data.length === 0) return "not_found";
  await logDeviceEvent(
    admin,
    allowed.orgId,
    allowed.membershipId,
    "device_renamed",
    deviceLogDetail(id.toLowerCase(), clean),
  );
  return "ok";
}

/**
 * Elimina un equipo del negocio: su cookie deja de valer de inmediato (siguiente petición).
 * Solo dueño o gerente activo con correo; el borrado se limita al negocio autorizado.
 */
export async function removeDevice(
  caller: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
  id: string,
): Promise<RemoveResult> {
  const allowed = await authorizeDeviceManager(caller, orgId);
  if (!allowed.ok) return "forbidden";
  if (typeof id !== "string" || !UUID.test(id)) return "not_found";

  const { data, error } = await admin
    .from("devices")
    .delete()
    .eq("id", id.toLowerCase())
    .eq("org_id", allowed.orgId)
    .select("id, name");
  if (error) throw new Error(`removeDevice: ${error.code}`);
  const removed = (data ?? []) as { id: string; name: string }[];
  if (removed.length === 0) return "not_found";
  await logDeviceEvent(
    admin,
    allowed.orgId,
    allowed.membershipId,
    "device_removed",
    deviceLogDetail(removed[0].id, removed[0].name),
  );
  return "ok";
}
