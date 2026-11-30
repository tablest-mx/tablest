import { getTranslations } from "next-intl/server";
import { buildCostRows, rowsUsingItem, worstAndWeighted } from "@/lib/inventory/costing-view";
import { loadCostingData } from "@/lib/inventory/service";
import type { SearchParams } from "@/lib/inventory/access-state";
import { loadInventoryAccess } from "../_lib/access";
import AccessNotice from "../_components/AccessNotice";
import AffectedByRise, { type AffectedRow } from "../_components/AffectedByRise";
import CostTable from "../_components/CostTable";
import SuggestedPrices from "../_components/SuggestedPrices";
import TargetsForm from "../_components/TargetsForm";

/**
 * Costos y márgenes: costo de hoy (último costo de cada insumo) por platillo y combinación, con
 * margen sobre el precio sin IVA y semáforo contra la meta. Solo lectura de precios: no cambia
 * ninguno. Las metas se editan solo con `inventory.manage`. No incluye promociones (3x2…).
 */
export default async function CostosPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.costs");
  const tErr = await getTranslations("inventario.errors");

  const loaded = await loadCostingData(access.ctx);
  if (!loaded.ok) {
    return (
      <p role="alert" className="text-sm font-medium text-danger">
        {tErr(loaded.error)}
      </p>
    );
  }
  const data = loaded.data;
  const rows = buildCostRows(data);
  // CostingData no trae ventas de 30 días (Etapa 2): el promedio es simple y la pantalla lo anota.
  const suggestions = worstAndWeighted(rows, new Map());

  const targetProducts = data.products
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, name: p.name, targetBps: data.productTargets.find((x) => x.productId === p.id)?.targetCostBps ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const activeItems = data.items.filter((i) => i.active);
  const affected: Record<string, AffectedRow[]> = {};
  for (const item of activeItems) {
    affected[item.id] = rowsUsingItem(rows, item.id).map((r) => ({
      label: [r.productName, r.guisadoName, r.sectionName].filter(Boolean).join(" · "),
      kind: r.kind,
      light: r.light,
    }));
  }
  const incompleteCount = rows.filter((r) => r.incomplete).length;

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="costs-title" className="flex flex-col gap-2">
        <h2 id="costs-title" className="text-xl font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-ink-2">{t("intro")}</p>
        <p className="text-sm text-ink-2">{t("noPromotions")}</p>
        {incompleteCount > 0 && (
          <p role="status" className="text-sm font-medium text-warn-ink">
            {t("incompleteNote", { count: incompleteCount })}
          </p>
        )}
      </section>

      <section aria-labelledby="costs-targets" className="flex flex-col gap-3">
        <h3 id="costs-targets" className="text-lg font-semibold">
          {t("targets.title")}
        </h3>
        <TargetsForm
          orgId={access.ctx.orgId}
          branchId={access.branchId}
          canManage={access.canManage}
          generalBps={data.settings.targetCostBps}
          riseAlertBps={data.settings.riseAlertBps}
          products={targetProducts}
        />
      </section>

      <section aria-labelledby="costs-dishes" className="flex flex-col gap-3">
        <h3 id="costs-dishes" className="text-lg font-semibold">
          {t("table.dishes")}
        </h3>
        <CostTable rows={rows} kind="dish" />
      </section>

      <section aria-labelledby="costs-extras" className="flex flex-col gap-3">
        <h3 id="costs-extras" className="text-lg font-semibold">
          {t("table.extras")}
        </h3>
        <p className="text-sm text-ink-2">{t("table.extrasHint")}</p>
        <CostTable rows={rows} kind="extra" />
      </section>

      <section aria-labelledby="costs-complements" className="flex flex-col gap-3">
        <h3 id="costs-complements" className="text-lg font-semibold">
          {t("table.complements")}
        </h3>
        <CostTable rows={rows} kind="complement" />
      </section>

      <section aria-labelledby="costs-affected" className="flex flex-col gap-3">
        <h3 id="costs-affected" className="text-lg font-semibold">
          {t("affected.title")}
        </h3>
        <AffectedByRise items={activeItems.map((i) => ({ id: i.id, name: i.name, changedBps: i.changedBps }))} affected={affected} />
      </section>

      <section aria-labelledby="costs-suggest" className="flex flex-col gap-3">
        <h3 id="costs-suggest" className="text-lg font-semibold">
          {t("suggest.title")}
        </h3>
        <p className="text-sm text-ink-2">{t("suggest.hint")}</p>
        <SuggestedPrices suggestions={suggestions} />
        <p className="text-xs text-ink-2">{t("suggest.readOnly")}</p>
      </section>
    </div>
  );
}
