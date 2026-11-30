import { getTranslations } from "next-intl/server";
import { Suspense, type ReactNode } from "react";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import AdminFrame from "@/components/shell/AdminFrame";
import { errorText } from "@/components/ui/classes";
import { inventoryTabs } from "@/lib/inventory/tabs";
import InventarioNav from "./_components/InventarioNav";
import { loadInventoryLayoutState } from "./_lib/access";

/**
 * Marco de /inventario: exige sesión (el shell manda a /login) y pinta las pestañas si algún negocio
 * de la persona le da acceso. El layout no ve `?org=`, así que cada página resuelve su negocio y su
 * sucursal con `loadInventoryAccess`, y cada acción y la base vuelven a exigir el permiso.
 */
export default async function InventarioLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations("inventario");
  const { canView, canManage } = await loadInventoryLayoutState();
  return (
    <AdminFrame>
      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
        <DeviceIdleLock />
        <h1 className="text-3xl font-semibold">{t("title")}</h1>
        {!canView ? (
          <p role="alert" className={errorText}>
            {t("noAccess")}
          </p>
        ) : (
          <>
            <Suspense fallback={null}>
              <InventarioNav items={inventoryTabs(canManage)} />
            </Suspense>
            {!canManage && <p className="text-sm text-ink-2">{t("readOnly")}</p>}
            {children}
          </>
        )}
      </main>
    </AdminFrame>
  );
}
