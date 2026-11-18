import "server-only";
import { cache } from "react";
import { resolveSessionContext } from "@/lib/auth/context";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { getBusinessProfile } from "./service";
import type { BusinessProfile } from "./types";

/**
 * Marca del restaurante de la sesión actual (nombre comercial y logo), o null si no hay sesión de
 * negocio (sin sesión, o una cuenta con varios negocios y sin caja que diga cuál). Se memoriza por
 * petición (`cache`): el título de la pestaña y la pantalla comparten una sola lectura. NUNCA
 * lanza: cualquier fallo es null y la pantalla sigue con la marca de la plataforma.
 */
export const getCurrentBranding = cache(async (): Promise<BusinessProfile | null> => {
  try {
    const db = await createServerClient();
    const ctx = await resolveSessionContext(db, await readDevice());
    if (!ctx) return null;
    const profile = await getBusinessProfile({ db, orgId: ctx.orgId });
    return profile.ok ? profile.data : null;
  } catch {
    return null;
  }
});
