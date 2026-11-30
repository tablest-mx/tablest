import { getTranslations } from "next-intl/server";
import { errorText } from "@/components/ui/classes";
import type { SearchParams } from "@/lib/inventory/access-state";
import { listItems, listPurchases, loadSettings } from "@/lib/inventory/service";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess } from "../_lib/access";
import PurchaseForm from "./_components/PurchaseForm";
import PurchaseHistory from "./_components/PurchaseHistory";

/**
 * "Compras": entrada de mercancía en una sola pantalla (varios renglones, proveedor y referencia
 * opcionales) y las compras recientes de la sucursal. Sin `inventory.manage` es de solo lectura:
 * solo el historial.
 */
export default async function ComprasPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.purchases");
  const tErr = await getTranslations("inventario.errors");
  const [items, settings, purchases] = await Promise.all([
    listItems(access.ctx),
    loadSettings(access.ctx),
    listPurchases(access.ctx),
  ]);
  if (!items.ok || !settings.ok || !purchases.ok) {
    const error = !items.ok ? items.error : !settings.ok ? settings.error : !purchases.ok ? purchases.error : "failed";
    return (
      <p role="alert" className={errorText}>
        {tErr(error)}
      </p>
    );
  }
  const active = items.data.filter((i) => i.active);
  return (
    <section aria-labelledby="compras-title" className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 id="compras-title" className="text-xl font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-ink-2">{t("hint")}</p>
      </div>
      {!access.canManage ? (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("readOnly")}
        </p>
      ) : active.length === 0 ? (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("noItems")}
        </p>
      ) : (
        <PurchaseForm orgId={access.ctx.orgId} branchId={access.branchId} items={active} riseAlertBps={settings.data.riseAlertBps} />
      )}
      <PurchaseHistory purchases={purchases.data} />
    </section>
  );
}
