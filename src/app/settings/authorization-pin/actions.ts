"use server";

import { setOwnAuthorizationPin, type OwnPinError } from "@/lib/auth/authorize";
import { verifyAccountPassword } from "@/lib/auth/reauth";
import { publicEnv } from "@/lib/supabase/env";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export interface AuthPinState {
  error?: OwnPinError;
  done?: boolean;
}

/**
 * El gerente o dueño con sesión de correo se fija SU PIN de autorización. El negocio
 * del formulario solo elige entre sus propias membresías (se comprueba con su sesión).
 * Exige la contraseña actual de la cuenta, que se comprueba en un cliente aparte (no
 * toca las cookies de esta sesión). Ni el PIN ni la contraseña se devuelven al
 * navegador ni se escriben en ningún registro.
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
    const { url, anonKey } = publicEnv();
    const result = await setOwnAuthorizationPin(
      await createServerClient(),
      createAdminClient(),
      { orgId: field("orgId"), pin: field("pin"), password: field("password") },
      (email, password) => verifyAccountPassword(url, anonKey, email, password),
    );
    return result.ok ? { done: true } : { error: result.error };
  } catch (e) {
    console.error("setAuthorizationPinAction falló", e instanceof Error ? e.message : "error");
    return { error: "failed" };
  }
}
