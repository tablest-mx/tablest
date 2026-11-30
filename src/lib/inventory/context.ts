import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import type { InvCtx, InvError, InvResult } from "./types";
import { uuidOf } from "./validate";

export type InvCtxOptions = {
  /** Elige entre los negocios propios (mismo mecanismo que `/staff?org=`); nunca da acceso a uno ajeno. */
  orgId?: string | null;
  /** Sucursal de los costos (`?branch=`); debe ser del negocio. */
  branchId?: string | null;
  /** true: escribir (`inventory.manage`); false: leer (`inventory.view`). */
  write: boolean;
};

const ok = <T>(data: T): InvResult<T> => ({ ok: true, data });
const fail = (error: InvError): { ok: false; error: InvError } => ({ ok: false, error });

/**
 * Núcleo de `requireInventoryCtx` con la sesión y la vinculación dadas (lo que se prueba).
 *
 * Exige el permiso del negocio de la sesión (`inventory.view` para leer, `inventory.manage` para
 * escribir) y una sesión CON CORREO (dueño o gerente): una cuenta de empleado con PIN nunca ve
 * costos. La base vuelve a exigir ambas cosas en cada lectura (`inventory_access`) y escritura.
 *
 * La sucursal, a diferencia de reportes, NO es obligatoria: ninguna pantalla debe fallar por no
 * tener una elegible, así que `branchId` puede ser null (las pantallas muestran estado vacío).
 *   1. La elegida (`opts.branchId`), que debe ser una sucursal del negocio (se lee con la sesión:
 *      RLS): mal formada es `invalid`, ajena o inexistente es `forbidden`.
 *   2. Si no se eligió: la de la caja vinculada, si es de este negocio.
 *   3. Si no hay caja: la única sucursal del negocio, si solo tiene una.
 *   4. Si no: null.
 */
export async function inventoryCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  opts: InvCtxOptions,
): Promise<InvResult<InvCtx>> {
  const ctx = await resolveSessionContext(session, device, opts.orgId ?? null);
  if (!ctx) return fail("unauthenticated");
  if (ctx.staff) return fail("forbidden");

  const { data, error } = await session.rpc("has_permission", {
    p_org: ctx.orgId,
    p_key: opts.write ? "inventory.manage" : "inventory.view",
  });
  if (error) return fail("failed");
  if (data !== true) return fail("forbidden");

  // El cliente es el de la sesión de quien llama: el RLS sigue activo en cada lectura y escritura.
  const withBranch = (branchId: string | null) => ok({ db: session, orgId: ctx.orgId, branchId });

  if (opts.branchId != null) {
    const wanted = uuidOf(opts.branchId);
    if (wanted === null) return fail("invalid");
    const branch = await session
      .from("branches")
      .select("id")
      .eq("org_id", ctx.orgId)
      .eq("id", wanted)
      .maybeSingle<{ id: string }>();
    if (branch.error) return fail("failed");
    if (!branch.data) return fail("forbidden");
    return withBranch(branch.data.id.toLowerCase());
  }

  if (device && device.branchId && device.orgId.toLowerCase() === ctx.orgId) return withBranch(device.branchId.toLowerCase());

  const branches = await session.from("branches").select("id").eq("org_id", ctx.orgId).order("id").limit(2);
  if (branches.error) return fail("failed");
  const rows = (branches.data ?? []) as { id: string }[];
  return withBranch(rows.length === 1 ? rows[0].id.toLowerCase() : null);
}

/** Contexto de inventario para la petición actual (sesión y caja vinculada reales). */
export async function requireInventoryCtx(opts: InvCtxOptions): Promise<InvResult<InvCtx>> {
  try {
    return await inventoryCtxFrom(await createServerClient(), await readDevice(), opts);
  } catch (e) {
    console.error("requireInventoryCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
