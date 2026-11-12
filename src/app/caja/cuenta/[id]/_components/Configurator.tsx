"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useDialogFocus } from "@/components/useDialogFocus";
import { formatCents } from "@/lib/catalog/money";
import {
  blockedGroupIds,
  disabledOptionIds,
  fromPriceCents,
  groupSelectionHint,
  optionAriaLabel,
  presentSelection,
  previewPriceCents,
  toggleOption,
  validateSelection,
} from "@/lib/orders/configurator";
import type { MenuGroup, MenuModifier, MenuProduct } from "@/lib/orders/service";
import { btn, btnPrimary, field } from "../../../_components/ui";
import type { ActionKind, NewLine } from "./types";

const MAX_QTY = 99;
const MAX_NOTE = 200;

/**
 * Configurador de un producto con opciones: grupos (con sus secciones), cantidad y nota, con el
 * precio en vivo. El precio es solo una vista previa (`previewLine`); el navegador manda ids de
 * producto y de opciones, cantidad y nota, y la base calcula el importe con el catálogo vigente.
 */
export default function Configurator({
  product,
  busyKind,
  notice,
  onAdd,
  onClose,
}: {
  product: MenuProduct;
  /** Acción en curso (null si ninguna): mientras hay una, nada se puede tocar ni cerrar. */
  busyKind: ActionKind | null;
  /**
   * Aviso del último intento (cuenta cambiada, datos inválidos, sin turno…). Se pinta AQUÍ,
   * dentro del diálogo: la capa del configurador tapa el resto de la pantalla.
   */
  notice?: ReactNode;
  /** Devuelve true si se agregó (el configurador se cierra); si no, queda abierto para reintentar. */
  onAdd: (line: NewLine) => Promise<boolean>;
  onClose: () => void;
}) {
  const busy = busyKind !== null;
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const t = useTranslations("caja.account");
  const tc = useTranslations("caja.account.config");
  const locale = useLocale() === "en" ? "en" : "es";
  const [selected, setSelected] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Con una acción en curso no se cierra: el resultado (y su aviso) se vería sin contexto.
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const fromPrice = fromPriceCents(product);
  const disabled = useMemo(() => disabledOptionIds(product), [product]);
  const blocked = useMemo(() => blockedGroupIds(product), [product]);
  const validation = useMemo(
    () => validateSelection(product.groups, selected),
    [product.groups, selected],
  );

  // Precio en vivo; null si una opción elegida ya no tiene precio de sección (el menú cambió).
  const price = useMemo(() => previewPriceCents(product, selected, qty), [product, selected, qty]);
  const selectedDisabled = selected.some((id) => disabled.has(id));

  const missing = product.groups.filter((g) => validation.errors[g.id] === "min").map((g) => g.name);
  const tooMany = product.groups.filter((g) => validation.errors[g.id] === "max").map((g) => g.name);
  const canAdd =
    !busy && blocked.size === 0 && validation.ok && !selectedDisabled && price !== null;

  const optionPriceLabel = (m: MenuModifier): string | null => {
    const cents = m.section_id === null ? m.price_cents : product.section_prices[m.section_id];
    return cents !== undefined && cents > 0 ? `+${formatCents(cents, locale)}` : null;
  };

  const renderOption = (g: MenuGroup, m: MenuModifier) => {
    const isOn = selected.includes(m.id);
    const off = disabled.has(m.id);
    const count = g.modifiers.reduce((n, o) => (selected.includes(o.id) ? n + 1 : n), 0);
    const full = g.max_select > 1 && count >= g.max_select && !isOn;
    const priceText = optionPriceLabel(m);
    return (
      <li key={m.id} className="min-w-0">
        <button
          type="button"
          aria-pressed={isOn}
          aria-label={optionAriaLabel(m.name, priceText, off ? tc("unavailableOption") : null)}
          disabled={off || full || busy}
          onClick={() => setSelected((cur) => toggleOption(g, cur, m.id))}
          className={`flex min-h-11 w-full min-w-0 flex-col items-start justify-center rounded-md border-2 px-3 py-2 text-left disabled:opacity-50 ${
            isOn
              ? "border-foreground bg-foreground text-background"
              : "border-foreground/40"
          }`}
        >
          <span className="break-words font-medium">{m.name}</span>
          {off ? (
            <span className="text-xs">{tc("unavailableOption")}</span>
          ) : (
            priceText && <span className="text-sm">{priceText}</span>
          )}
        </button>
      </li>
    );
  };

  const renderOptions = (g: MenuGroup) => {
    const known = new Set(g.sections.map((s) => s.id));
    const loose = g.modifiers.filter((m) => m.section_id === null || !known.has(m.section_id));
    const blocks: { key: string; title: string | null; mods: MenuModifier[] }[] = [];
    if (loose.length > 0) {
      blocks.push({ key: "loose", title: g.sections.length > 0 ? tc("otherOptions") : null, mods: loose });
    }
    for (const s of g.sections) {
      const mods = g.modifiers.filter((m) => m.section_id === s.id);
      if (mods.length > 0) blocks.push({ key: s.id, title: s.name, mods });
    }
    return blocks.map((b) => (
      <div key={b.key} className="flex flex-col gap-2">
        {b.title && <p className="text-sm font-semibold opacity-80">{b.title}</p>}
        <ul className="grid grid-cols-2 gap-2">{b.mods.map((m) => renderOption(g, m))}</ul>
      </div>
    ));
  };

  const submit = async () => {
    if (!canAdd) return;
    await onAdd({ productId: product.id, qty, note, modifierIds: presentSelection(product, selected) });
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-2 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="config-title"
        className="flex max-h-[95dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-lg bg-background p-4 text-foreground shadow-lg outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="config-title" className="min-w-0 break-words text-xl font-semibold">
            {product.name}
          </h2>
          <span className="shrink-0 text-lg font-semibold">
            {fromPrice !== null
              ? t("menu.from", { amount: formatCents(fromPrice, locale) })
              : formatCents(product.base_price_cents, locale)}
          </span>
        </div>

        {product.groups.map((g) => {
          const hint = groupSelectionHint(g);
          const state = validation.errors[g.id];
          return (
            <fieldset key={g.id} className="flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="mb-1 flex flex-wrap items-baseline gap-x-2 font-semibold">
                <span className="break-words">{g.name}</span>
                {g.min_select >= 1 && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs ${
                      state ? "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" : "bg-foreground/10"
                    }`}
                  >
                    {tc("required")}
                  </span>
                )}
                <span className="text-sm font-normal opacity-80">{t(`hint.${hint.key}`, hint.values)}</span>
              </legend>
              {blocked.has(g.id) ? (
                <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
                  {tc("groupBlocked")}
                </p>
              ) : (
                renderOptions(g)
              )}
            </fieldset>
          );
        })}

        <label className="flex flex-col gap-1 text-sm">
          {tc("note")}
          <input
            className={field}
            value={note}
            maxLength={MAX_NOTE}
            autoComplete="off"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>

        <div className="flex items-center justify-between gap-3">
          <span id="config-qty" className="text-sm font-medium">
            {tc("qty")}
          </span>
          <div role="group" aria-labelledby="config-qty" className="flex items-center gap-2">
            <button
              type="button"
              className={`${btn} w-11 px-0`}
              aria-label={tc("decrease")}
              disabled={qty <= 1}
              onClick={() => setQty((q) => Math.max(1, q - 1))}
            >
              −
            </button>
            <output aria-live="polite" className="min-w-8 text-center text-lg font-semibold">
              {qty}
            </output>
            <button
              type="button"
              className={`${btn} w-11 px-0`}
              aria-label={tc("increase")}
              disabled={qty >= MAX_QTY}
              onClick={() => setQty((q) => Math.min(MAX_QTY, q + 1))}
            >
              +
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          {missing.length > 0 && (
            <p role="status" className="text-sm opacity-80">
              {tc("missing", { groups: missing.join(", ") })}
            </p>
          )}
          {tooMany.length > 0 && (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
              {tc("tooMany", { groups: tooMany.join(", ") })}
            </p>
          )}
          {price === null && (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
              {tc("priceUnavailable")}
            </p>
          )}
          <p className="text-xl font-semibold">
            {tc("total", { amount: price === null ? "—" : formatCents(price, locale) })}
          </p>
        </div>

        {notice}

        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={!canAdd} onClick={submit} className={`${btnPrimary} flex-1`}>
            {busyKind === "add" ? tc("adding") : tc("add")}
          </button>
          <button type="button" disabled={busy} onClick={onClose} className={btn}>
            {tc("cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
