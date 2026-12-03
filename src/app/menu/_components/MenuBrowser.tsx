"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { ProductTile } from "@/components/ui/ProductTile";
import { btn, btnOn, btnPrimary } from "@/components/ui/classes";
import { useDialogFocus } from "@/components/useDialogFocus";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { formatCents } from "@/lib/catalog/money";
import { fromPriceCents, groupSelectionHint } from "@/lib/orders/configurator";
import { menuSections, optionPriceCents } from "@/lib/orders/menu-view";
import type { Menu, MenuGroup, MenuModifier, MenuProduct } from "@/lib/orders/service";

/**
 * Carta de solo lectura: categorías como chips, productos con foto y precio ("desde" si el precio
 * depende de una opción) y, al tocar uno, un panel con sus opciones. No hay botón de agregar ni
 * ninguna escritura: es solo para consultar.
 */
export default function MenuBrowser({ menu }: { menu: Menu }) {
  const t = useTranslations("menuView");
  const locale = useLocale() === "en" ? "en" : "es";
  const sections = useMemo(() => menuSections(menu), [menu]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [open, setOpen] = useState<MenuProduct | null>(null);
  const current = sections.find((s) => s.category.id === chosen) ?? sections[0] ?? null;

  if (sections.length === 0) {
    return (
      <p role="status" className="rounded-xl bg-surface-2 p-4 text-sm text-ink-2">
        {t("empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t("categories")} className="flex flex-wrap gap-2">
        {sections.map((s) => (
          <button
            key={s.category.id}
            type="button"
            aria-pressed={s.category.id === current?.category.id}
            onClick={() => setChosen(s.category.id)}
            className={`${s.category.id === current?.category.id ? btnOn : btn} max-w-full break-words`}
          >
            {s.category.name}
          </button>
        ))}
      </div>
      <p className="text-sm text-ink-3">{t("tapHint")}</p>

      {current && current.products.length > 0 ? (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-4">
          {current.products.map((p) => {
            const from = fromPriceCents(p);
            return (
              <li key={p.id} className="min-w-0">
                <ProductTile
                  name={p.name}
                  price={from !== null ? t("from", { amount: formatCents(from, locale) }) : formatCents(p.base_price_cents, locale)}
                  photoUrl={catalogImageUrl(p.image_path)}
                  photoAlt={t("photoAlt", { name: p.name })}
                  onClick={() => setOpen(p)}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-ink-2">{t("emptyCategory")}</p>
      )}

      {open && <ProductDetail product={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Detalle de un producto: foto, precio y opciones por grupo (todo de lectura). */
function ProductDetail({ product, onClose }: { product: MenuProduct; onClose: () => void }) {
  const t = useTranslations("menuView");
  const tHint = useTranslations("caja.account.hint");
  const locale = useLocale() === "en" ? "en" : "es";
  const dialogRef = useDialogFocus<HTMLDivElement>();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const from = fromPriceCents(product);
  const photo = catalogImageUrl(product.image_path);

  const optionRow = (m: MenuModifier) => {
    const cents = optionPriceCents(product, m);
    return (
      <li key={m.id} className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2">
        <span className="min-w-0 break-words font-medium">{m.name}</span>
        {cents === null ? (
          <span className="shrink-0 text-xs text-ink-3">{t("unavailableOption")}</span>
        ) : cents > 0 ? (
          <span className="tnum shrink-0 text-sm text-ink-2">+{formatCents(cents, locale)}</span>
        ) : null}
      </li>
    );
  };

  const renderOptions = (g: MenuGroup) => {
    const known = new Set(g.sections.map((s) => s.id));
    const loose = g.modifiers.filter((m) => m.section_id === null || !known.has(m.section_id));
    const blocks: { key: string; title: string | null; mods: MenuModifier[] }[] = [];
    if (loose.length > 0) blocks.push({ key: "loose", title: g.sections.length > 0 ? t("otherOptions") : null, mods: loose });
    for (const s of g.sections) {
      const mods = g.modifiers.filter((m) => m.section_id === s.id);
      if (mods.length > 0) blocks.push({ key: s.id, title: s.name, mods });
    }
    return blocks.map((b) => (
      <div key={b.key} className="flex flex-col gap-2">
        {b.title && <p className="text-sm font-semibold text-ink-2">{b.title}</p>}
        <ul className="flex flex-col gap-2">{b.mods.map(optionRow)}</ul>
      </div>
    ));
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-2 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="menu-detail-title"
        className="flex max-h-[95dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-xl bg-surface p-4 text-ink outline-none"
      >
        {photo && (
          <span className="grid aspect-[4/3] w-full shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- URL pública del almacenamiento */}
            <img src={photo} alt={t("photoAlt", { name: product.name })} className="h-full w-full object-cover" />
          </span>
        )}
        <div className="flex items-start justify-between gap-3">
          <h2 id="menu-detail-title" className="min-w-0 break-words text-xl font-semibold">
            {product.name}
          </h2>
          <span className="tnum shrink-0 text-lg font-semibold">
            {from !== null ? t("from", { amount: formatCents(from, locale) }) : formatCents(product.base_price_cents, locale)}
          </span>
        </div>
        <p className="text-xs font-medium text-ink-3">{t("readOnly")}</p>

        {product.groups.length === 0 ? (
          <p className="text-sm text-ink-2">{t("noOptions")}</p>
        ) : (
          product.groups.map((g) => {
            const hint = groupSelectionHint(g);
            return (
              <section key={g.id} className="flex min-w-0 flex-col gap-2" aria-label={g.name}>
                <h3 className="flex flex-wrap items-baseline gap-x-2 font-semibold">
                  <span className="break-words">{g.name}</span>
                  {g.min_select >= 1 && <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-xs">{t("required")}</span>}
                  <span className="text-sm font-normal text-ink-2">{tHint(hint.key, hint.values)}</span>
                </h3>
                {renderOptions(g)}
              </section>
            );
          })
        )}

        <button type="button" onClick={onClose} className={`${btnPrimary} self-end`}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}
