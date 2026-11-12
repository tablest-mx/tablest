"use client";

import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { blockedGroupIds, fromPriceCents } from "@/lib/orders/configurator";
import type { Menu, MenuProduct } from "@/lib/orders/service";
import { btn } from "../../../_components/ui";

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
    return <p className="rounded-lg border border-foreground/30 p-4 text-sm">{t("empty")}</p>;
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
            className={`${btn} max-w-full break-words ${
              c.id === current?.id ? "bg-foreground text-background" : ""
            }`}
          >
            {c.name}
          </button>
        ))}
      </div>

      {products.length === 0 ? (
        <p className="text-sm opacity-80">{t("emptyCategory")}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {products.map((p) => {
            const blocked = blockedGroupIds(p).size > 0;
            const from = fromPriceCents(p);
            const url = catalogImageUrl(p.image_path);
            return (
              <li key={p.id} className="min-w-0">
                <button
                  type="button"
                  disabled={blocked}
                  aria-disabled={busy || undefined}
                  onClick={() => onPick(p)}
                  className="flex min-h-11 w-full min-w-0 flex-col overflow-hidden rounded-lg border-2 border-foreground/40 text-left disabled:opacity-50 aria-disabled:opacity-50"
                >
                  {url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={url}
                      alt={t("photoAlt", { name: p.name })}
                      loading="lazy"
                      className="h-24 w-full object-cover"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex h-24 w-full items-center justify-center bg-foreground/10 text-3xl font-semibold"
                    >
                      {p.name.trim().charAt(0).toUpperCase()}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col gap-1 p-2">
                    <span className="break-words font-semibold">{p.name}</span>
                    <span className="text-sm">
                      {from !== null
                        ? t("from", { amount: formatCents(from, locale) })
                        : formatCents(p.base_price_cents, locale)}
                    </span>
                    {blocked && (
                      <span className="text-xs font-medium text-red-700 dark:text-red-400">
                        {t("unavailable")} · {t("unavailableHint")}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
