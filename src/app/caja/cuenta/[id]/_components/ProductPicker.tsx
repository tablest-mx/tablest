"use client";

import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { blockedGroupIds, fromPriceCents } from "@/lib/orders/configurator";
import type { Menu, MenuProduct } from "@/lib/orders/service";
import { ProductTile } from "@/components/ui/ProductTile";
import { btn, btnOn } from "../../../_components/ui";

/**
 * Categorías y productos activos. Tocar un producto sin opciones lo agrega de una vez; con
 * opciones abre el configurador. Un producto cuyo grupo obligatorio no se puede cumplir
 * (sin opciones activas o sin precio de sección) se muestra sin poder tocarse.
 */
export default function ProductPicker({
  menu,
  busy,
  onPick,
}: {
  menu: Menu;
  /**
   * Hay una acción en curso. El producto se ve atenuado pero sigue enfocable (`aria-disabled`, no
   * `disabled`): así el foco puede volver a él al cerrar el configurador, y un toque en este
   * lapso no se pierde en silencio (la pantalla avisa que hay otra acción en curso).
   */
  busy: boolean;
  onPick: (product: MenuProduct) => void;
}) {
  const t = useTranslations("caja.account.menu");
  const locale = useLocale() === "en" ? "en" : "es";
  const [chosen, setChosen] = useState<string | null>(null);

  const byCategory = useMemo(() => {
    const map = new Map<string, MenuProduct[]>();
    for (const p of menu.products) {
      const list = map.get(p.category_id) ?? [];
      list.push(p);
      map.set(p.category_id, list);
    }
    return map;
  }, [menu.products]);
  // Solo categorías con productos; la elegida se conserva entre recargas del menú mientras exista.
  const categories = menu.categories.filter((c) => (byCategory.get(c.id)?.length ?? 0) > 0);
  const current = categories.find((c) => c.id === chosen) ?? categories[0] ?? null;
  const products = current ? (byCategory.get(current.id) ?? []) : [];

  if (categories.length === 0) {
    return <p className="rounded-lg border border-line p-4 text-sm">{t("empty")}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t("categories")} className="flex flex-wrap gap-2">
        {categories.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={c.id === current?.id}
            onClick={() => setChosen(c.id)}
            className={`${c.id === current?.id ? btnOn : btn} max-w-full break-words`}
          >
            {c.name}
          </button>
        ))}
      </div>

      {products.length === 0 ? (
        <p className="text-sm text-ink-2">{t("emptyCategory")}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {products.map((p) => {
            const blocked = blockedGroupIds(p).size > 0;
            const from = fromPriceCents(p);
            const url = catalogImageUrl(p.image_path);
            return (
              <li key={p.id} className="min-w-0">
                <ProductTile
                  name={p.name}
                  price={from !== null ? t("from", { amount: formatCents(from, locale) }) : formatCents(p.base_price_cents, locale)}
                  photoUrl={url}
                  photoAlt={t("photoAlt", { name: p.name })}
                  disabled={blocked}
                  busy={busy}
                  notice={blocked ? `${t("unavailable")} · ${t("unavailableHint")}` : undefined}
                  onClick={() => onPick(p)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
