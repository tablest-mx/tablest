"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEVICE_COOKIE, deviceCookieOptions, signDevice, verifyDevice } from "@/lib/auth/device";
import { createDevice, defaultDeviceName, DuplicateLinkError, deviceLogDetail, normalizeDeviceName } from "@/lib/auth/devices";
import { authorizeDeviceLink, authorizeDeviceManager, type LinkError } from "@/lib/auth/link";
import { endSession, readDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export interface LinkState {
  /** `name`: el nombre del equipo no es válido; `failed`: no se pudo registrar el equipo. */
  error?: LinkError | "name" | "failed";
}

/** Anota en la bitácora con el id y el nombre del equipo (`deviceLogDetail`). No lanza. */
async function log(
  orgId: string,
  membershipId: string,
  event: "device_linked" | "device_unlinked",
  device: { id: string; name: string },
): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("access_log")
      .insert({
        org_id: orgId,
        membership_id: membershipId,
        actor_membership_id: membershipId,
        event,
        detail: deviceLogDetail(device.id, device.name),
      });
    if (error) console.error("access_log falló", { code: error.code });
  } catch {
    console.error("access_log falló");
  }
}

/**
 * Borra la fila del equipo `deviceId` del negocio `orgId` (con la clave de servicio: el
 * cliente no borra equipos). Quien llama ya comprobó que administra ese negocio.
 * Devuelve la fila borrada (id y nombre) o `null` si no borró nada; no lanza.
 */
async function deleteDeviceRow(orgId: string, deviceId: string): Promise<{ id: string; name: string } | null> {
  try {
    const { data, error } = await createAdminClient()
      .from("devices")
      .delete()
      .eq("id", deviceId)
      .eq("org_id", orgId)
      .select("id, name");
    if (error) {
      console.error("borrar equipo falló", { code: error.code });
      return null;
    }
    return ((data ?? []) as { id: string; name: string }[])[0] ?? null;
  } catch {
    console.error("borrar equipo falló");
    return null;
  }
}

/** Nombre por defecto para un equipo nuevo de esa sucursal ("Caja N"). */
async function defaultNameFor(orgId: string, branchId: string): Promise<string> {
  const { data, error } = await createAdminClient()
    .from("devices")
    .select("name")
    .eq("org_id", orgId)
    .eq("branch_id", branchId);
  if (error) throw new Error(`nombre por defecto: ${error.code}`);
  return defaultDeviceName(((data ?? []) as { name: string }[]).map((d) => d.name));
}

/**
 * Vincula esta computadora a una sucursal. Solo un dueño o gerente activo de ese
 * negocio con sesión de correo (se comprueba en el servidor con su sesión; lo que
 * manda el formulario no se da por bueno). Registra el equipo con el nombre del
 * formulario (sin campo: "Caja N"), firma la cookie v2 con su id y cierra su sesión en
 * esta computadora: la caja queda en la pantalla de PIN, sin una sesión de dueño abierta.
 *
 * Si la computadora ya estaba vinculada (cookie válida) a un negocio que quien vincula
 * administra, la fila anterior se borra: un equipo físico es una sola fila en la lista.
 * Un doble envío no deja filas huérfanas: el formulario desactiva el botón mientras
 * envía (y React encola los envíos del mismo formulario) y, al re-vincular, solo el
 * envío que logra borrar la fila anterior crea la nueva. Y si el segundo envío llega con la
 * cookie vieja cuando la fila ya no existe, la nueva fila lleva `replaces_device_id` (único
 * por negocio, migración 0047): la segunda inserción choca y no crea nada.
 */
export async function linkDeviceAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  const raw = form.get("target");
  const [orgId = "", branchId = ""] = typeof raw === "string" ? raw.split(":") : [];
  const rawName = form.get("name");
  const typedName = rawName === null ? null : normalizeDeviceName(rawName);
  if (rawName !== null && !typedName) return { error: "name" };

  const supabase = await createServerClient();
  const allowed = await authorizeDeviceLink(supabase, { orgId, branchId });
  if (!allowed.ok) return { error: allowed.error };

  // Re-vincular: la fila anterior se reclama (borra) ANTES de crear la nueva. Si otro
  // envío simultáneo ya la borró, este es un duplicado y no crea nada (sin huérfanas).
  // Si la computadora estaba vinculada a un negocio que quien vincula no administra, esa
  // fila no se puede borrar (no hay autoridad) y se queda en la lista de ese negocio
  // hasta que su dueño o gerente la elimine (ver docs/RECORRIDO_DISPOSITIVOS.md).
  const previous = await readDevice();
  // Equipo que esta cookie nombra (aunque su fila ya no exista): solo una fila nueva puede reemplazarlo.
  const cookieLink = verifyDevice((await cookies()).get(DEVICE_COOKIE)?.value);
  const replacesDeviceId = cookieLink && cookieLink.orgId === allowed.orgId ? cookieLink.deviceId : null;
  let unlinked: { orgId: string; membershipId: string; device: { id: string; name: string } } | null = null;
  if (previous) {
    const manager = await authorizeDeviceManager(supabase, previous.orgId);
    if (manager.ok) {
      const removed = await deleteDeviceRow(manager.orgId, previous.deviceId);
      if (!removed) return { error: "failed" };
      unlinked = { orgId: manager.orgId, membershipId: manager.membershipId, device: removed };
    }
  }

  let deviceId: string;
  let name: string;
  try {
    name = typedName ?? (await defaultNameFor(allowed.orgId, allowed.branchId));
    ({ id: deviceId } = await createDevice(createAdminClient(), {
      orgId: allowed.orgId,
      branchId: allowed.branchId,
      membershipId: allowed.membershipId,
      name,
      replacesDeviceId,
    }));
  } catch (e) {
    if (e instanceof DuplicateLinkError) {
      // Otro envío simultáneo ya reemplazó este equipo y fijará su cookie: este no crea nada.
      if (unlinked) await log(unlinked.orgId, unlinked.membershipId, "device_unlinked", unlinked.device);
      redirect("/caja/unlock");
    }
    console.error("vincular equipo falló", e instanceof Error ? e.message : "error");
    if (unlinked) {
      // La fila anterior ya no existe: esta computadora queda sin vincular (se reintenta).
      (await cookies()).delete(DEVICE_COOKIE);
      await log(unlinked.orgId, unlinked.membershipId, "device_unlinked", unlinked.device);
    }
    return { error: "failed" };
  }

  const store = await cookies();
  store.set(
    DEVICE_COOKIE,
    signDevice({ orgId: allowed.orgId, branchId: allowed.branchId, deviceId }),
    deviceCookieOptions(),
  );
  await log(allowed.orgId, allowed.membershipId, "device_linked", { id: deviceId, name });
  if (unlinked) await log(unlinked.orgId, unlinked.membershipId, "device_unlinked", unlinked.device);

  await endSession(supabase, "local");
  redirect("/caja/unlock");
}

/**
 * Desvincula esta computadora: borra su equipo de la lista y su cookie. Solo un dueño o
 * gerente del negocio al que está vinculada.
 */
export async function unlinkDeviceAction(): Promise<void> {
  const device = await readDevice();
  if (device) {
    const supabase = await createServerClient();
    const allowed = await authorizeDeviceManager(supabase, device.orgId);
    if (allowed.ok) {
      const removed = await deleteDeviceRow(allowed.orgId, device.deviceId);
      const store = await cookies();
      store.delete(DEVICE_COOKIE);
      if (removed) await log(allowed.orgId, allowed.membershipId, "device_unlinked", removed);
    }
  }
  redirect("/caja/link");
}
