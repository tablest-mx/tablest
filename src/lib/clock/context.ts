import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { createServerClient } from "@/lib/supabase/server";

/**
 * Contexto de las pantallas del equipo (`/equipo`, Bloque 4): negocio de la sesión y sucursal.
 *
 * Las membresías no tienen sucursal, así que la sucursal sale:
 *   1. de la caja vinculada (cookie firmada), si es del mismo negocio de la sesión;
 *   2. si no, de la ÚNICA sucursal del negocio;
 *   3. con varias sucursales y sin caja vinculada: `no_device` (no se adivina).
 * Nunca de un dato del navegador. El checador NO usa esto: no tiene sesión (ver `punch.ts`).
 */

export type ClockPermission = "clock.view" | "clock.correct" | "clock.export" | "schedule.manage" | "staff.manage";

/** `db` es el cliente de la sesión: el RLS y `auth.uid()` siguen activos en cada llamada. */
export type ClockCtx = { db: SupabaseClient; orgId: string; branchId: string; timezone: string };

type BranchRow = { id: string; timezone: string };

/** Núcleo de `requireClockCtx` con la sesión y la vinculación dadas (lo que se prueba). */
export async function clockCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  permission: ClockPermission,
): Promise<OrderResult<ClockCtx>> {
  const ctx = await resolveSessionContext(session, device, null);
  if (!ctx) return fail("unauthenticated");

  const { data, error } = await session
    .from("branches")
    .select("id, timezone")
    .eq("org_id", ctx.orgId)
    .order("id", { ascending: true })
    .limit(100);
  if (error) {
    console.error("reloj: lectura de sucursales falló", error.code || "sin codigo");
    return fail("failed");
  }
  const branches = (data ?? []) as BranchRow[];
  const linked =
    device && device.orgId.toLowerCase() === ctx.orgId
      ? branches.find((b) => b.id.toLowerCase() === device.branchId.toLowerCase())
      : undefined;
  const branch = linked ?? (branches.length === 1 ? branches[0] : undefined);
  if (!branch) return fail("no_device");

  const allowed = await session.rpc("has_permission", { p_org: ctx.orgId, p_key: permission });
  if (allowed.error) return fail("failed");
  if (allowed.data !== true) return fail("forbidden");

  return {
    ok: true,
    data: { db: session, orgId: ctx.orgId, branchId: branch.id.toLowerCase(), timezone: branch.timezone },
  };
}

/** Contexto del reloj para la petición actual. Comprueba el permiso como comodidad; la base lo exige de nuevo. */
export async function requireClockCtx(permission: ClockPermission): Promise<OrderResult<ClockCtx>> {
  try {
    return await clockCtxFrom(await createServerClient(), await readDevice(), permission);
  } catch (e) {
    console.error("requireClockCtx falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}
