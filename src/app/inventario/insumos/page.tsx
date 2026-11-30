import { errorText } from "@/components/ui/classes";
import { getTranslations } from "next-intl/server";
import { listItems, loadSettings } from "@/lib/inventory/service";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess } from "../_lib/access";
import ItemsManager from "./_components/ItemsManager";

/**
 * "Insumos y precios": costo de hoy por presentación de compra en la sucursal elegida, variación
 * contra la cotización anterior, cotización rápida (sin compra) e historial. Sin `inventory.manage`
 * es de solo lectura.
 */
export default async function InsumosPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.errors");
  const [items, settings] = await Promise.all([listItems(access.ctx), loadSettings(access.ctx)]);
  if (!items.ok || !settings.ok) {
    const error = !items.ok ? items.error : !settings.ok ? settings.error : "failed";
    return (
      <p role="alert" className={errorText}>
        {t(error)}
      </p>
    );
  }
  return (
    <ItemsManager
      orgId={access.ctx.orgId}
      branchId={access.branchId}
      items={items.data}
      riseAlertBps={settings.data.riseAlertBps}
      canManage={access.canManage}
    />
  );
}
