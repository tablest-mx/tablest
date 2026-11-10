"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { createServerClient } from "@/lib/supabase/server";

export type RegisterErrorKey =
  | "invalidFields"
  | "weakPassword"
  | "invalidEmail"
  | "signInFailed"
  | "registerFailed"
  | "generic";

export interface RegisterState {
  error?: RegisterErrorKey;
  values?: { email: string; orgName: string; displayName: string };
}

const MAX_NAME = 120;
const MIN_PASSWORD = 8;

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/**
 * Crea el usuario en Auth y, como ESE usuario, llama a register_org.
 * Si el alta de usuario sale bien pero register_org falla, la sesión queda abierta
 * sin negocio: se muestra el error y, al reintentar con el mismo correo y
 * contraseña, el correo ya existe, se inicia sesión y se reintenta solo el negocio.
 */
export async function registerAction(
  _prev: RegisterState,
  form: FormData,
): Promise<RegisterState> {
  const email = field(form, "email").trim();
  const password = field(form, "password");
  const orgName = field(form, "orgName").trim();
  const displayName = field(form, "displayName").trim();
  const values = { email, orgName, displayName };

  if (!email || !email.includes("@")) return { error: "invalidEmail", values };
  if (password.length < MIN_PASSWORD) return { error: "weakPassword", values };
  if (
    !orgName || orgName.length > MAX_NAME ||
    !displayName || displayName.length > MAX_NAME
  ) {
    return { error: "invalidFields", values };
  }

  const supabase = await createServerClient();
  const signUp = await supabase.auth.signUp({ email, password });

  if (signUp.error) {
    if (signUp.error.code === "weak_password") return { error: "weakPassword", values };
    if (signUp.error.code !== "user_already_exists") return { error: "generic", values };
    // Reintento tras un alta a medias (o correo ya usado): solo entra con la contraseña correcta.
    const signIn = await supabase.auth.signInWithPassword({ email, password });
    if (signIn.error) return { error: "signInFailed", values };
  } else if (!signUp.data.session) {
    // Con confirmación de correo activada no hay sesión todavía: no se puede crear el negocio.
    return { error: "generic", values };
  }

  const t = await getTranslations("register");
  const { error } = await supabase.rpc("register_org", {
    p_org_name: orgName,
    p_branch_name: t("defaultBranch"),
    p_display_name: displayName,
  });
  if (error) return { error: "registerFailed", values };

  redirect("/dashboard");
}
