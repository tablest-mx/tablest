"use server";

import { fail } from "@/lib/orders/errors";
import {
  getBusinessProfile,
  removeBusinessLogo,
  saveBusinessName,
  uploadBusinessLogo,
  type BrandingResult,
  type BusinessProfile,
} from "@/lib/branding/service";
import { createServerClient } from "@/lib/supabase/server";

/**
 * Nombre y logo del negocio. Puntos de entrada PÚBLICOS: la entrada no es de fiar. Cada función del
 * servicio comprueba que quien llama es dueño o gerente activo con correo de ESE negocio (y la base
 * lo exige otra vez en `set_business_profile`). Las escrituras no devuelven el perfil, así que
 * después de escribir se vuelve a LEER (con URLs firmadas nuevas) para que la pantalla muestre lo
 * guardado de verdad.
 */

type Out = BrandingResult<BusinessProfile>;

async function reread(db: Awaited<ReturnType<typeof createServerClient>>, orgId: string): Promise<Out> {
  const profile = await getBusinessProfile({ db, orgId });
  return profile.ok ? profile : fail(profile.error);
}

async function run(
  orgId: unknown,
  write: (ctx: { db: Awaited<ReturnType<typeof createServerClient>>; orgId: string }) => Promise<BrandingResult<null>>,
): Promise<Out> {
  try {
    if (typeof orgId !== "string") return fail("invalid");
    const db = await createServerClient();
    const done = await write({ db, orgId });
    if (!done.ok) return done;
    return await reread(db, orgId);
  } catch (e) {
    console.error("acción del negocio falló", e instanceof Error ? e.message : "error");
    return fail("failed");
  }
}

export async function saveBusinessNameAction(orgId: unknown, name: unknown): Promise<Out> {
  return run(orgId, (ctx) => saveBusinessName(ctx, name));
}

/** `FormData` con `orgId` y `file`. */
export async function uploadBusinessLogoAction(form: unknown): Promise<Out> {
  if (!(form instanceof FormData)) return fail("invalid");
  const file = form.get("file");
  if (!(file instanceof File)) return fail("invalid");
  return run(form.get("orgId"), (ctx) => uploadBusinessLogo(ctx, file));
}

export async function removeBusinessLogoAction(orgId: unknown): Promise<Out> {
  return run(orgId, (ctx) => removeBusinessLogo(ctx));
}
