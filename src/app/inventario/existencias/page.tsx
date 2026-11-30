import { errorText } from "@/components/ui/classes";
import { getTranslations } from "next-intl/server";
import type { SearchParams } from "@/lib/inventory/access-state";
import { loadStock } from "@/lib/inventory/service";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess } from "../_lib/access";
import StockManager from "./_components/StockManager";
import { loadConsumeEnabled } from "./_lib/consume";

/**
 * "Existencias": lo que hay por insumo en la sucursal elegida, su valor, mínimos y pares, el
 * interruptor de descuento por venta y la lista de compras sugerida. Sin `inventory.manage` es de
 * solo lectura.
 */
export default async function ExistenciasPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.errors");
  const [stock, consume] = await Promise.all([loadStock(access.ctx), loadConsumeEnabled(access.ctx)]);
  if (!stock.ok || !consume.ok) {
    const error = !stock.ok ? stock.error : !consume.ok ? consume.error : "failed";
    return (
      <p role="alert" className={errorText}>
        {t(error)}
      </p>
    );
  }
  return (
    <StockManager
      orgId={access.ctx.orgId}
      branchId={access.branchId}
      rows={stock.data}
      consumeEnabled={consume.data}
      canManage={access.canManage}
    />
  );
}
