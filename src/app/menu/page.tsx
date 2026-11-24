import { getTranslations } from "next-intl/server";
import Link from "next/link";
import CajaMenu from "@/components/shell/CajaMenu";
import { btn, errorText } from "@/components/ui/classes";
import { loadActiveShell } from "@/lib/nav/load-shell";
import { getMenu } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import MenuBrowser from "./_components/MenuBrowser";

/**
 * Menú: la carta de solo lectura (categorías, productos con foto y precio, y sus opciones) para
 * consultarla sin abrir mesa ni cuenta. No escribe nada. Exige sesión con negocio vinculado y que
 * el menú de su puesto incluya esta pantalla; el catálogo se lee con la sesión de quien mira
 * (el RLS deja leerlo a los miembros del negocio), sin la llave de servicio. No necesita caja
 * vinculada: la carta es del negocio, no de una sucursal.
 */
export default async function MenuPage() {
  const t = await getTranslations("menuView");
  const tCaja = await getTranslations("caja");
  const shell = await loadActiveShell(); // sin sesión redirige a /login; negocio por omisión
  const admin = shell.role === "owner" || shell.role === "manager";
  const allowed = shell.nav.some((g) => g.items.some((i) => i.id === "menu"));

  let body: React.ReactNode;
  if (shell.orgId === null) {
    body = (
      <p role="alert" className={errorText}>
        {t("noBusiness")}
      </p>
    );
  } else if (!allowed) {
    body = (
      <p role="alert" className={errorText}>
        {tCaja("errors.forbidden")}
      </p>
    );
  } else {
    const db = await createServerClient();
    // `getMenu` solo usa `db` y `orgId`: la carta no depende de la sucursal.
    const menu = await getMenu({ db, orgId: shell.orgId, branchId: "" });
    body = menu.ok ? (
      <MenuBrowser menu={menu.data} />
    ) : (
      <p role="alert" className={errorText}>
        {menu.error === "forbidden" ? tCaja("errors.forbidden") : t("failed")}
      </p>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-3xl font-semibold">{t("title")}</h1>
          <p className="text-sm text-ink-2">{t("intro")}</p>
        </div>
        {!admin && <CajaMenu />}
      </div>
      {body}
      {!admin && (
        <Link href="/caja" className={`${btn} self-start`}>
          {tCaja("account.back")}
        </Link>
      )}
    </main>
  );
}
