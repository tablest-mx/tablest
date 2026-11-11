import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveSessionContext } from "@/lib/auth/context";
import type { DeviceLink } from "@/lib/auth/device";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import type { CatalogCtx, CatalogResult } from "./service-core";

export type { CatalogCtx, CatalogResult } from "./service-core";

/** Núcleo de `requireCatalogCtx` con la sesión y la vinculación dadas (lo que se prueba). */
export async function catalogCtxFrom(
  session: SupabaseClient,
  device: DeviceLink | null,
  explicitOrgId?: string | null,
): Promise<CatalogResult<CatalogCtx>> {
  const ctx = await resolveSessionContext(session, device, explicitOrgId);
  if (!ctx) return { ok: false, error: "unauthenticated" };
  const { data, error } = await session.rpc("has_permission", {
    p_org: ctx.orgId,
    p_key: "catalog.manage",
  });
  if (error) return { ok: false, error: "failed" };
  if (data !== true) return { ok: false, error: "forbidden" };
  // El cliente es el de la sesión de quien llama: el RLS sigue activo en cada escritura.
  return { ok: true, data: { db: session, orgId: ctx.orgId } };
}

/**
 * Contexto del catálogo para la petición actual. El negocio sale de la sesión (y de la
 * cookie de vinculación firmada), nunca de un dato del navegador; `explicitOrgId` solo
 * sirve para elegir entre negocios propios (mismo mecanismo que `/staff?org=`).
 * Exige `catalog.manage`.
 */
export async function requireCatalogCtx(
  explicitOrgId?: string | null,
): Promise<CatalogResult<CatalogCtx>> {
  try {
    return await catalogCtxFrom(await createServerClient(), await readDevice(), explicitOrgId);
  } catch (e) {
    console.error("requireCatalogCtx falló", e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}
