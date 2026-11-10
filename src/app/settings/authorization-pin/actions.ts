"use server";

import { setOwnAuthorizationPin, type OwnPinError } from "@/lib/auth/authorize";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export interface AuthPinState {
  error?: OwnPinError;
  done?: boolean;
}

/**
 * El gerente o dueño con sesión de correo se fija SU PIN de autorización. El negocio
 * del formulario solo elige entre sus propias membresías (se comprueba con su sesión).
 * El PIN nunca se devuelve al navegador ni se escribe en ningún registro.
 */
export async function setAuthorizationPinAction(
  _prev: AuthPinState,
  form: FormData,
): Promise<AuthPinState> {
  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  try {
    const result = await setOwnAuthorizationPin(await createServerClient(), createAdminClient(), {
      orgId: field("orgId"),
      pin: field("pin"),
    });
    return result.ok ? { done: true } : { error: result.error };
  } catch (e) {
    console.error("setAuthorizationPinAction falló", e instanceof Error ? e.message : "error");
    return { error: "failed" };
  }
}
