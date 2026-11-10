"use server";

import { redirect } from "next/navigation";
import { isStaffAccount } from "@/lib/auth/accounts";
import { endSession, readDevice } from "@/lib/auth/session";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";

export type LoginErrorKey = "invalidCredentials" | "tooMany";

export interface LoginState {
  error?: LoginErrorKey;
  values?: { email: string };
}

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/** Anota la entrada en la bitácora de los negocios de ese correo. Nunca interrumpe el login. */
async function logEmailLogin(email: string, ok: boolean): Promise<void> {
  try {
    const { error } = await createAdminClient().rpc("log_email_login", { p_email: email, p_ok: ok });
    if (error) console.error("log_email_login falló", { code: error.code });
  } catch {
    console.error("log_email_login falló");
  }
}

/**
 * Entrada con correo y contraseña (dueño o gerente).
 *
 * El mensaje de error es el mismo para "ese correo no existe" y "contraseña
 * incorrecta": no se le dice a nadie qué correos tienen cuenta.
 * Una cuenta interna de empleado nunca entra por aquí: no tiene contraseña (lo
 * impide la base) y, por si acaso, se rechaza también aquí.
 */
export async function loginAction(_prev: LoginState, form: FormData): Promise<LoginState> {
  const email = field(form, "email").trim();
  const password = field(form, "password");
  const values = { email };
  if (!email || !password || email.length > 320 || password.length > 1024) {
    return { error: "invalidCredentials", values };
  }

  const supabase = await createServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error || !data.session || !data.user) {
    if (error?.status === 429) return { error: "tooMany", values };
    await logEmailLogin(email, false);
    return { error: "invalidCredentials", values };
  }
  if (isStaffAccount(data.user)) {
    await endSession(supabase, "global", data.user.id);
    return { error: "invalidCredentials", values };
  }

  await logEmailLogin(email, true);
  const { data: orgs } = await supabase.from("orgs").select("id").limit(1);
  redirect(orgs && orgs.length > 0 ? "/dashboard" : "/register");
}

/** Cierra la sesión de este navegador. En una computadora de caja vuelve a la pantalla de PIN. */
export async function logoutAction(): Promise<void> {
  const supabase = await createServerClient();
  const { data } = await supabase.auth.getUser();
  if (data.user) {
    const staff = isStaffAccount(data.user);
    await endSession(supabase, staff ? "global" : "local", staff ? data.user.id : undefined);
  }
  redirect((await readDevice()) ? "/caja/unlock" : "/login");
}
