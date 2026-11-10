"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { createServerClient } from "@/lib/supabase/server";
import {
  classifySignUp,
  mapRegisterOrgError,
  validateRegistration,
  type RegisterErrorKey,
} from "./logic";

export interface RegisterState {
  error?: RegisterErrorKey;
  /** Alta hecha, falta confirmar el correo: no hay sesión todavía. */
  confirmEmail?: boolean;
  values?: { email: string; orgName: string; displayName: string };
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/**
 * Crea el usuario en Auth y, como ESE usuario, llama a register_org.
 * - Con sesión ya abierta (usuario sin negocio): solo crea el negocio.
 * - Si el alta sale bien pero register_org falla, la sesión queda abierta sin
 *   negocio; /register entonces ofrece crear solo el negocio.
 * - Con confirmación de correo activada no hay sesión: se pide confirmar.
 */
export async function registerAction(
  _prev: RegisterState,
  form: FormData,
): Promise<RegisterState> {
  const input = {
    email: field(form, "email").trim(),
    password: field(form, "password"),
    orgName: field(form, "orgName").trim(),
    displayName: field(form, "displayName").trim(),
  };
  const values = { email: input.email, orgName: input.orgName, displayName: input.displayName };

  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  const signedIn = Boolean(auth.user);

  const invalid = validateRegistration(input, signedIn ? "orgOnly" : "full");
  if (invalid) return { error: invalid, values };

  if (!signedIn) {
    const signUp = await supabase.auth.signUp({ email: input.email, password: input.password });
    const outcome = classifySignUp({
      errorCode: signUp.error?.code,
      hasUser: Boolean(signUp.data?.user),
      hasSession: Boolean(signUp.data?.session),
    });
    if (outcome.kind === "error") return { error: outcome.error, values };
    if (outcome.kind === "confirmEmail") return { confirmEmail: true, values };
    if (outcome.kind === "trySignIn") {
      // Cuenta existente (o alta a medias): solo entra con la contraseña correcta.
      const signIn = await supabase.auth.signInWithPassword({
        email: input.email,
        password: input.password,
      });
      if (signIn.error) return { error: outcome.onFail, values };
    }
  }

  const t = await getTranslations("register");
  const { error } = await supabase.rpc("register_org", {
    p_org_name: input.orgName,
    p_branch_name: t("defaultBranch"),
    p_display_name: input.displayName,
  });
  if (error) {
    console.error("register_org falló", { code: error.code, message: error.message });
    return { error: mapRegisterOrgError(error), values };
  }

  redirect("/dashboard");
}
