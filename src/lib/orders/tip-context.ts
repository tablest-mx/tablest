import "server-only";
import { resolveSessionContext } from "@/lib/auth/context";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { fail, type OrderResult } from "./errors";
import type { TipCtx } from "./tips";

/**
 * Contexto de la configuración de propinas: negocio de la sesión (nunca del navegador) y
 * `settings.manage` comprobado como comodidad; la base lo exige de nuevo en cada función. No
 * necesita caja vinculada. Con varios negocios y sin caja vinculada no hay negocio actual.
 */
export async function requireTipCtx(): Promise<OrderResult<TipCtx>> {
  try {
    const session = await createServerClient();
    const ctx = await resolveSessionContext(session, await readDevice(), null);
    if (!ctx) return fail("unauthenticated");
    const { data, error } = await session.rpc("has_permission", {
      p_org: ctx.orgId,
      p_key: "settings.manage",
    });
    if (error) return fail("failed");
    if (data !== true) return fail("forbidden");
    return { ok: true, data: { db: session, orgId: ctx.orgId } };
  } catch (e) {
    console.error(
      "requireTipCtx falló",
      e instanceof Error ? e.message : "error",
    );
    return fail("failed");
  }
}
