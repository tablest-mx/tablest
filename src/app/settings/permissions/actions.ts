"use server";

import { revalidatePath } from "next/cache";
import {
  setRolePermission,
  type MemberRole,
  type PermissionEditResult,
} from "@/lib/auth/permissions";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

/**
 * Da o quita un permiso a un rol. Delegado en `setRolePermission`, que escribe con la
 * sesión de quien lo pide: el RLS exige `settings.manage` en ESE negocio y nunca deja
 * tocar el rol dueño. Lo que llega del navegador (negocio, rol, permiso) no se da por
 * bueno: solo elige qué fila se intenta escribir.
 */
export async function setRolePermissionAction(
  orgId: string,
  role: string,
  permissionKey: string,
  enabled: boolean,
): Promise<PermissionEditResult> {
  try {
    const result = await setRolePermission(await createServerClient(), createAdminClient(), {
      orgId,
      role: role as MemberRole,
      permissionKey,
      enabled,
    });
    if (result.ok) revalidatePath("/settings/permissions");
    return result;
  } catch (e) {
    console.error("setRolePermissionAction falló", e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}
