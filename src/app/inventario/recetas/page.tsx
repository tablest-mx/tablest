import { getTranslations } from "next-intl/server";
import { errorText } from "@/components/ui/classes";
import { buildGaps, groupRoles, hasPortionFactor } from "@/lib/inventory/recipe-view";
import { loadCostingData } from "@/lib/inventory/service";
import type { ConsumptionRow } from "@/lib/inventory/types";
import AccessNotice from "../_components/AccessNotice";
import { loadInventoryAccess } from "../_lib/access";
import OptionConsumption from "./_components/OptionConsumption";
import ProductRecipe from "./_components/ProductRecipe";
import RecipeGaps from "./_components/RecipeGaps";

const summary = "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 font-medium";

/**
 * Recetas: huecos, receta por producto (insumos base, mesa/llevar, porción por grupo, reemplazos) y
 * consumo por opción (guisados, extras, complementos). Sin `inventory.manage` todo es solo lectura.
 */
export default async function RecetasPage({ searchParams }: PageProps<"/inventario/recetas">) {
  const access = await loadInventoryAccess(await searchParams);
  if (access.state !== "ok") return <AccessNotice state={access} />;
  const t = await getTranslations("inventario.recipes");
  const res = await loadCostingData(access.ctx);
  if (!res.ok) {
    return (
      <p role="alert" className={errorText}>
        {t("loadFailed")}
      </p>
    );
  }
  const data = res.data;
  const orgId = access.ctx.orgId;
  const branchId = access.branchId;
  const canManage = access.canManage;

  const items = data.items
    .map((i) => ({ id: i.id, name: i.name, baseUnit: i.baseUnit, active: i.active }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const roles = groupRoles(data);
  const gaps = buildGaps(data);

  const activeGroups = new Map(data.groups.filter((g) => g.active).map((g) => [g.id, g]));
  const products = data.products.filter((p) => p.active);
  const activeProducts = new Set(products.map((p) => p.id));
  const usedGroups = new Set(data.productGroups.filter((l) => activeProducts.has(l.productId)).map((l) => l.groupId));
  const options = data.modifiers.filter((m) => m.active && activeGroups.has(m.groupId) && usedGroups.has(m.groupId));

  const consumptionBy = new Map<string, ConsumptionRow[]>();
  for (const c of data.recipes.consumption) consumptionBy.set(c.modifierId, [...(consumptionBy.get(c.modifierId) ?? []), c]);
  const consumptionOf = Object.fromEntries(consumptionBy);

  const guisados = options.filter((o) => roles.get(o.groupId) === "guisado").map((o) => ({ id: o.id, name: o.name }));
  const guisadoConsumption = Object.fromEntries(guisados.map((g) => [g.id, consumptionOf[g.id] ?? []]));
  const groupsOrdered = [...activeGroups.values()]
    .filter((g) => usedGroups.has(g.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-ink-2">{t("intro")}</p>
      {items.length === 0 && (
        <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
          {t("noItems")}
        </p>
      )}
      <RecipeGaps gaps={gaps} />

      <section aria-labelledby="recipes-products" className="flex flex-col gap-3">
        <h3 id="recipes-products" className="text-lg font-semibold">
          {t("productsTitle")}
        </h3>
        {products.length === 0 && <p className="text-sm text-ink-2">{t("noProducts")}</p>}
        {products.map((p) => {
          const links = data.productGroups.filter((l) => l.productId === p.id).sort((a, b) => a.sortOrder - b.sortOrder);
          const linked = links.map((l) => activeGroups.get(l.groupId)).filter((g) => g !== undefined);
          const portionGroups = linked
            .map((g) => ({ id: g.id, name: g.name, role: roles.get(g.id) ?? ("complemento" as const) }))
            .filter((g) => hasPortionFactor(g.role));
          const linkedIds = new Set(linked.map((g) => g.id));
          const overrideChoices = data.modifiers
            .filter((m) => m.active && linkedIds.has(m.groupId))
            .map((m) => ({ id: m.id, name: m.name }));
          const lines = data.recipes.lines.filter((l) => l.productId === p.id);
          return (
            <details key={p.id} className="rounded-xl border border-line">
              <summary className={summary}>
                <span className="min-w-0 flex-1 break-words">{p.name}</span>
                {lines.length === 0 && <span className="rounded-full border border-warn-ink px-2 py-0.5 text-xs">{t("gaps.title")}</span>}
              </summary>
              <div className="border-t border-line p-3">
                <ProductRecipe
                  orgId={orgId}
                  branchId={branchId}
                  productId={p.id}
                  items={items}
                  lines={lines}
                  portions={data.recipes.portions.filter((x) => x.productId === p.id)}
                  portionGroups={portionGroups}
                  overrides={data.recipes.overrides.filter((o) => o.productId === p.id)}
                  overrideChoices={overrideChoices}
                  optionConsumption={Object.fromEntries(overrideChoices.map((c) => [c.id, consumptionOf[c.id] ?? []]))}
                  canManage={canManage}
                />
              </div>
            </details>
          );
        })}
      </section>

      <section aria-labelledby="recipes-options" className="flex flex-col gap-3">
        <h3 id="recipes-options" className="text-lg font-semibold">
          {t("optionsTitle")}
        </h3>
        <p className="text-sm text-ink-2">{t("optionsHint")}</p>
        {options.length === 0 && <p className="text-sm text-ink-2">{t("noOptions")}</p>}
        {groupsOrdered.map((g) => {
          const role = roles.get(g.id) ?? "complemento";
          const mine = options.filter((o) => o.groupId === g.id).sort((a, b) => a.sortOrder - b.sortOrder);
          if (mine.length === 0) return null;
          return (
            <div key={g.id} className="flex flex-col gap-2">
              <h4 className="font-medium">
                {g.name} <span className="text-sm font-normal text-ink-3">({t(`roles.${role}`)})</span>
              </h4>
              {mine.map((o) => {
                const saved = consumptionBy.get(o.id) ?? [];
                return (
                  <details key={o.id} className="rounded-xl border border-line">
                    <summary className={summary}>
                      <span className="min-w-0 flex-1 break-words">{o.name}</span>
                      {saved.length === 0 && <span className="rounded-full border border-warn-ink px-2 py-0.5 text-xs">{t("gaps.title")}</span>}
                    </summary>
                    <div className="border-t border-line p-3">
                      <OptionConsumption
                        orgId={orgId}
                        branchId={branchId}
                        modifierId={o.id}
                        items={items}
                        saved={saved}
                        canManage={canManage}
                        copySources={role === "extra" ? guisados : []}
                        sourceConsumption={role === "extra" ? guisadoConsumption : {}}
                      />
                    </div>
                  </details>
                );
              })}
            </div>
          );
        })}
      </section>
    </div>
  );
}
