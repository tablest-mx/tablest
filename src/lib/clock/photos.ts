import "server-only";
import { isUuid } from "@/lib/catalog/service-core";
import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";
import { createAdminClient } from "@/lib/supabase/server";
import type { ClockCtx } from "./context";

/**
 * Fotos de checada (Bloque 4). El bucket es privado y sin políticas: solo el servidor lo toca con
 * la clave de servicio. Quién puede ver una foto lo decide la LECTURA DE LA FILA con la sesión
 * (RLS `clock.view`, mismo negocio y sucursal); solo entonces se firma una URL de 60 s.
 */

export const CLOCK_BUCKET = "clock-photos";

const SIGNED_URL_SECONDS = 60;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PHOTO_PATH = new RegExp(`^${UUID}/${UUID}/${UUID}\\.webp$`);

/** La ruta tiene la forma `org/branch/request_id.webp` y es de la sucursal del contexto. */
const ownPath = (ctx: ClockCtx, path: unknown): path is string =>
  typeof path === "string" && PHOTO_PATH.test(path) && path.startsWith(`${ctx.orgId}/${ctx.branchId}/`);

export async function signedClockPhotoUrl(ctx: ClockCtx, entryId: string): Promise<OrderResult<{ url: string }>> {
  if (!isUuid(entryId)) return fail("invalid");
  const { data, error } = await ctx.db
    .from("time_entries")
    .select("photo_path")
    .eq("org_id", ctx.orgId)
    .eq("branch_id", ctx.branchId)
    .eq("id", entryId.toLowerCase())
    .maybeSingle<{ photo_path: string | null }>();
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed") console.error("reloj: lectura de foto falló", error.code || "sin codigo");
    return fail(key);
  }
  if (!data || !ownPath(ctx, data.photo_path)) return fail("not_found");
  try {
    const signed = await createAdminClient().storage.from(CLOCK_BUCKET).createSignedUrl(data.photo_path, SIGNED_URL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) {
      console.error("reloj: firma de foto falló");
      return fail("failed");
    }
    return ok({ url: signed.data.signedUrl });
  } catch {
    console.error("reloj: firma de foto falló");
    return fail("failed");
  }
}

/**
 * Borra la foto de una checada: primero la base (`clock_photo_forget`, `clock.correct`, deja
 * bitácora), después el objeto. Si Storage falla solo se registra: la fila ya no apunta a él.
 */
export async function forgetClockPhoto(ctx: ClockCtx, entryId: string): Promise<OrderResult<{ entryId: string }>> {
  if (!isUuid(entryId)) return fail("invalid");
  const id = entryId.toLowerCase();
  const { data, error } = await ctx.db.rpc("clock_photo_forget", {
    p_org: ctx.orgId,
    p_branch: ctx.branchId,
    p_entry: id,
  });
  if (error) {
    const key = mapRpcError(error);
    if (key === "failed") console.error("reloj: clock_photo_forget falló", error.code || "sin codigo");
    return fail(key);
  }
  const oldPath = (data as { old_path?: unknown } | null)?.old_path;
  if (ownPath(ctx, oldPath)) {
    try {
      const removed = await createAdminClient().storage.from(CLOCK_BUCKET).remove([oldPath]);
      if (removed.error) console.error("reloj: borrado de foto en Storage falló");
    } catch {
      console.error("reloj: borrado de foto en Storage falló");
    }
  }
  return ok({ entryId: id });
}
