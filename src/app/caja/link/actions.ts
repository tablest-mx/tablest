"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEVICE_COOKIE, deviceCookieOptions, signDevice } from "@/lib/auth/device";
import { authorizeDeviceLink, authorizeDeviceManager, type LinkError } from "@/lib/auth/link";
import { endSession, readDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export interface LinkState {
  error?: LinkError;
}

async function log(orgId: string, membershipId: string, event: string): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("access_log")
      .insert({ org_id: orgId, membership_id: membershipId, actor_membership_id: membershipId, event });
    if (error) console.error("access_log falló", { code: error.code });
  } catch {
    console.error("access_log falló");
  }
}

/**
 * Vincula esta computadora a una sucursal. Solo un dueño o gerente activo de ese
 * negocio con sesión de correo (se comprueba en el servidor con su sesión; lo que
 * manda el formulario no se da por bueno). Después cierra su sesión en esta
 * computadora: la caja queda en la pantalla de PIN, sin una sesión de dueño abierta.
 */
export async function linkDeviceAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  const raw = form.get("target");
  const [orgId = "", branchId = ""] = typeof raw === "string" ? raw.split(":") : [];

  const supabase = await createServerClient();
  const allowed = await authorizeDeviceLink(supabase, { orgId, branchId });
  if (!allowed.ok) return { error: allowed.error };

  // Registro del equipo (provisional hasta que la vinculación pida un nombre).
  const created = await createAdminClient()
    .from("devices")
    .insert({ org_id: allowed.orgId, branch_id: allowed.branchId, name: "Caja", linked_by: allowed.membershipId })
    .select("id")
    .single<{ id: string }>();
  if (created.error || !created.data) return { error: "invalid" };

  const store = await cookies();
  store.set(
    DEVICE_COOKIE,
    signDevice({ orgId: allowed.orgId, branchId: allowed.branchId, deviceId: created.data.id }),
    deviceCookieOptions(),
  );
  await log(allowed.orgId, allowed.membershipId, "device_linked");
  await endSession(supabase, "local");
  redirect("/caja/unlock");
}

/** Desvincula esta computadora. Solo un dueño o gerente del negocio al que está vinculada. */
export async function unlinkDeviceAction(): Promise<void> {
  const device = await readDevice();
  if (device) {
    const supabase = await createServerClient();
    const allowed = await authorizeDeviceManager(supabase, device.orgId);
    if (allowed.ok) {
      const store = await cookies();
      store.delete(DEVICE_COOKIE);
      await log(allowed.orgId, allowed.membershipId, "device_unlinked");
    }
  }
  redirect("/caja/link");
}
