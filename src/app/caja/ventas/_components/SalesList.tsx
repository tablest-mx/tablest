"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import { formatWhen } from "@/lib/orders/format-when";
import { parseFolio } from "@/lib/orders/sale-view";
import type { SaleRow } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { findSaleByFolioAction, listShiftSalesAction } from "../../checkout-actions";
import { btn, btnPrimary, card, errorText, field, moneyText } from "../../_components/ui";

const POLL_MS = 10000;

/**
 * Lista de ventas del turno abierto (por folio) y búsqueda por folio. Los datos iniciales llegan
 * del servidor; el sondeo los mantiene al día. Cada renglón lleva al recibo. La hora se formatea
 * en el navegador, nunca en el servidor.
 */
export default function SalesList({ shiftId, initialSales }: { shiftId: string | null; initialSales: SaleRow[] }) {
  const t = useTranslations("caja.sales");
  const te = useTranslations("caja.sale.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const [sales, setSales] = useState(initialSales);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [folioText, setFolioText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchingRef = useRef(false);
  const [found, setFound] = useState<{ folio: number; row: SaleRow | null } | null>(null);
  const [searchError, setSearchError] = useState<OrderErrorKey | null>(null);

  usePolling(async () => {
    if (shiftId === null) return;
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    const r = await listShiftSalesAction(shiftId);
    if (!r.ok) {
      setRefreshFailed(true);
      throw new Error("refresh");
    }
    setRefreshFailed(false);
    setSales(r.data);
  }, POLL_MS);

  const search = async () => {
    // Doble toque: el segundo llega antes de que React pinte el botón desactivado.
    if (searchingRef.current) return;
    const folio = parseFolio(folioText);
    setSearchError(null);
    if (folio === null) {
      setInvalid(true);
      setFound(null);
      return;
    }
    setInvalid(false);
    searchingRef.current = true;
    setSearching(true);
    try {
      const r = await findSaleByFolioAction(folio);
      if (r.ok) setFound({ folio, row: r.data });
      else {
        setFound(null);
        setSearchError(boardErrorKey(r.error));
      }
    } catch {
      setFound(null);
      setSearchError("failed");
    } finally {
      searchingRef.current = false;
      setSearching(false);
    }
  };

  const money = (cents: number) => formatCents(cents, locale);
  const tCaja = useTranslations("caja");
  const tTable = useTranslations("caja.sale");

  const renderRow = (s: SaleRow) => {
    const place =
      s.kind === "takeout" || s.table_name === null
        ? takeoutLabel(s, tCaja("takeoutWord"))
        : s.table_name || tTable("tableFallback");
    return (
      <li key={s.id}>
        <Link href={`/caja/venta/${encodeURIComponent(s.id)}`} className="flex min-h-11 w-full flex-col gap-1 rounded-md border border-line px-4 py-3 text-left text-base">
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-lg font-semibold">{t("rowFolio", { folio: s.folio })}</span>
            <span className={`${moneyText} shrink-0 text-lg font-semibold`}>{money(s.total_cents)}</span>
          </span>
          <span className="break-words text-sm">{place}</span>
          <span className="flex flex-wrap justify-between gap-x-3 text-sm opacity-80">
            <span className="min-h-5">{mounted ? formatWhen(s.closed_at, locale) : ""}</span>
            {s.tip_cents > 0 && <span className={moneyText}>{t("rowTip", { amount: money(s.tip_cents) })}</span>}
          </span>
          {s.refunded_cents > 0 && (
            <span className={`${moneyText} text-sm font-medium`}>{t("rowRefunded", { amount: money(s.refunded_cents) })}</span>
          )}
        </Link>
      </li>
    );
  };

  return (
    <div className="flex w-full flex-col gap-4">
      {refreshFailed && (
        <p role="status" className="text-sm opacity-80">
          {t("refreshFailed")}
        </p>
      )}

      <section aria-label={t("searchTitle")} className={`${card} flex flex-col gap-3`}>
        <h2 className="text-lg font-semibold">{t("searchTitle")}</h2>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            {t("searchLabel")}
            <input
              className={field}
              value={folioText}
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              aria-invalid={invalid}
              onChange={(e) => {
                setFolioText(e.target.value);
                setInvalid(false);
              }}
            />
          </label>
          <button type="submit" className={`${btnPrimary} self-start`} disabled={searching}>
            {searching ? t("searching") : t("search")}
          </button>
        </form>
        {invalid && (
          <p role="alert" className={errorText}>
            {t("invalidFolio")}
          </p>
        )}
        {searchError && (
          <p role="alert" className={errorText}>
            {te(searchError)}
          </p>
        )}
        {found && (
          <div role="group" className="flex flex-col gap-2" aria-label={t("resultTitle")}>
            {found.row ? (
              <ul className="flex flex-col gap-2">{renderRow(found.row)}</ul>
            ) : (
              <p role="status">{t("notFound", { folio: found.folio })}</p>
            )}
            <button type="button" className={`${btn} self-start`} onClick={() => setFound(null)}>
              {t("clear")}
            </button>
          </div>
        )}
      </section>

      {shiftId === null ? (
        <p role="status">{t("noShift")}</p>
      ) : sales.length === 0 ? (
        <p role="status">{t("empty")}</p>
      ) : (
        <ul aria-label={t("listLabel")} className="flex flex-col gap-2">
          {sales.map(renderRow)}
        </ul>
      )}
    </div>
  );
}
