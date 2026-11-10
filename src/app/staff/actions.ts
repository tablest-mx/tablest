"use server";

import { revalidatePath } from "next/cache";
import {
  createStaff,
  resetStaffPin,
  setStaffActive,
  type StaffError,
  type StaffRole,
} from "@/lib/auth/staff";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export interface StaffFormState {
  error?: StaffError;
  done?: boolean;
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/**
 * Las tres acciones delegan en `src/lib/auth/staff.ts`, que identifica a quien las
 * pide por SU sesión y comprueba `staff.manage` en la base antes de escribir. Lo que
 * llega del formulario (negocio, membresía, puesto) no se da por bueno.
 * El PIN nunca se devuelve al navegador ni se escribe en ningún registro.
 */

export async function createStaffAction(
  _prev: StaffFormState,
  form: FormData,
): Promise<StaffFormState> {
  try {
    const result = await createStaff(await createServerClient(), createAdminClient(), {
      orgId: field(form, "orgId"),
      role: field(form, "role") as StaffRole,
      displayName: field(form, "displayName"),
      pin: field(form, "pin"),
    });
    if (!result.ok) return { error: result.error };
  } catch (e) {
    console.error("createStaffAction falló", e instanceof Error ? e.message : "error");
    return { error: "failed" };
  }
  revalidatePath("/staff");
  return { done: true };
}

export async function resetPinAction(
  _prev: StaffFormState,
  form: FormData,
): Promise<StaffFormState> {
  try {
    const result = await resetStaffPin(await createServerClient(), createAdminClient(), {
      orgId: field(form, "orgId"),
      membershipId: field(form, "membershipId"),
      pin: field(form, "pin"),
    });
    if (!result.ok) return { error: result.error };
  } catch (e) {
    console.error("resetPinAction falló", e instanceof Error ? e.message : "error");
    return { error: "failed" };
  }
  revalidatePath("/staff");
  return { done: true };
}

export async function setActiveAction(
  _prev: StaffFormState,
  form: FormData,
): Promise<StaffFormState> {
  try {
    const result = await setStaffActive(await createServerClient(), createAdminClient(), {
      orgId: field(form, "orgId"),
      membershipId: field(form, "membershipId"),
      active: field(form, "active") === "true",
    });
    if (!result.ok) return { error: result.error };
  } catch (e) {
    console.error("setActiveAction falló", e instanceof Error ? e.message : "error");
    return { error: "failed" };
  }
  revalidatePath("/staff");
  return { done: true };
}
