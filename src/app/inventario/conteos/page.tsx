import { getTranslations } from "next-intl/server";
import { errorText } from "@/components/ui/classes";
import { loadStock } from "@/lib/inventory/service";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess, type SearchParams } from "../_lib/access";
import CountsManager from "./_components/CountsManager";
import { loadCountsContext } from "./_lib/counts-data";

/**
 * "Conteos y mermas": conteo semanal y completo (con diferencias contra lo calculado), conteo
 * inicial guiado, merma con motivos de cocina y reverso manual de una línea anulada. Sin
 * `inventory.manage` es de solo lectura.
 */
export default async function ConteosPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.errors");
  const [stock, extra] = await Promise.all([loadStock(access.ctx), loadCountsContext(access.ctx)]);
  if (!stock.ok) {
    return (
      <p role="alert" className={errorText}>
        {t(stock.error)}
      </p>
    );
  }
  return (
    <CountsManager
      orgId={access.ctx.orgId}
      branchId={access.branchId}
      rows={stock.data}
      hasCount={extra.hasCount}
      voided={extra.voided}
      canManage={access.canManage}
    />
  );
}
