import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { createServerClient } from "@/lib/supabase/server";
import { activeShell, type ActiveShell, type ShellData } from "@/lib/nav/shell";
import { readShellData } from "@/lib/nav/shell-data";

export type { ActiveShell, ShellData };

/**
 * Lo que necesita el marco de administración: un renglón por negocio de quien mira (menú ya
 * filtrado por SUS permisos en ese negocio, marca y usuario) y el negocio por omisión. Se lee UNA
 * vez por petición (`cache`) y es comodidad de la pantalla: las páginas y las acciones vuelven a
 * exigir sus permisos. Sin sesión manda a /login; cualquier otro fallo deja el menú mínimo
 * (Inicio y Cerrar sesión), nunca rompe la página.
 *
 * El negocio ACTIVO lo elige quien pinta: el marco en el cliente (`?org=` de la dirección, que
 * los layouts no ven porque no se vuelven a pintar al navegar) y las páginas con sus
 * `searchParams` (`loadActiveShell(org)`).
 */
export const loadShell = cache(async (): Promise<ShellData> => {
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const fallbackName = auth.user.email ?? "";
  try {
    const t = await getTranslations("common");
    return await readShellData(supabase, auth.user, await readDevice(), (role) => t(`roles.${role}`));
  } catch (e) {
    console.error("shell: no se pudo leer el menú", e instanceof Error ? e.message : "error");
    return {
      orgs: [],
      defaultOrgId: null,
      hasEmailSession: !isStaffAccount(auth.user),
      fallbackUser: { name: fallbackName, roleLabel: "" },
    };
  }
});

/**
 * El shell visto desde un negocio: el de `org` si es un UUID en el que quien mira opera; si no
 * (falta, inválido o ajeno), el negocio por omisión. Un `org` ajeno nunca da menú ni permisos.
 */
export async function loadActiveShell(org?: string | string[] | null): Promise<ActiveShell> {
  return activeShell(await loadShell(), typeof org === "string" ? org : null);
}
