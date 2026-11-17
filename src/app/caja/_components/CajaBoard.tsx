"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { formatCents } from "@/lib/catalog/money";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import type { DiningTable, OpenOrderRow, OpenShift } from "@/lib/orders/service";
import { boardTables, takeoutLabel } from "@/lib/orders/tables-view";
import { usePolling } from "@/lib/orders/use-polling";
import {
  getOpenShiftAction,
  listOpenOrdersAction,
  listTablesAction,
  openOrderAction,
} from "../orders-actions";
import OpenShiftForm from "./OpenShiftForm";
import { btn, btnPrimary, card, errorText, field, moneyText } from "./ui";

export type BoardData = {
  tables: DiningTable[];
  orders: OpenOrderRow[];
  shift: OpenShift | null;
};

const POLL_MS = 5000;

/**
 * Cuadrícula de mesas y cuentas para llevar de /caja. Los datos iniciales llegan renderizados
 * desde el servidor; el sondeo los mantiene al día (y tras cada acción se recarga). Las listas
 * usan llaves estables: `revalidatePath` no debe remontar formularios ni perder avisos.
 */
export default function CajaBoard({
  initial,
  canManageShift,
  canSeeSales,
  canLink,
}: {
  initial: BoardData;
  canManageShift: boolean;
  /** Tiene `payment.take`: ve las ventas del turno y sus recibos. */
  canSeeSales: boolean;
  /** Dueño o gerente con correo: puede vincular esta computadora. */
  canLink: boolean;
}) {
  const t = useTranslations("caja");
  const tBoard = useTranslations("caja.board");
  const tErr = useTranslations("caja.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const router = useRouter();
  const [data, setData] = useState<BoardData>(initial);
  const [errorKey, setErrorKey] = useState<OrderErrorKey | null>(null);
  const [refreshError, setRefreshError] = useState(false);
  const [takeoutOpen, setTakeoutOpen] = useState(false);
  const [takeoutName, setTakeoutName] = useState("");
  const [busyTable, setBusyTable] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Guarda síncrona contra el doble envío: `disabled={pending}` solo surte efecto tras el
  // siguiente render, y dos toques seguidos abrirían dos cuentas para llevar.
  const opening = useRef(false);

  const { refreshNow } = usePolling(async () => {
    const [tables, orders, shift] = await Promise.all([
      listTablesAction(),
      listOpenOrdersAction(),
      getOpenShiftAction(),
    ]);
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    if (!tables.ok || !orders.ok || !shift.ok) {
      setRefreshError(true);
      const bad = !tables.ok ? tables : !orders.ok ? orders : shift;
      if (!bad.ok && boardErrorKey(bad.error) === "no_device") setErrorKey("no_device");
      throw new Error("refresh");
    }
    setRefreshError(false);
    setErrorKey((k) => (k === "no_device" ? null : k));
    setData({ tables: tables.data, orders: orders.data, shift: shift.data });
  }, POLL_MS);

  const board = useMemo(() => boardTables(data.tables, data.orders), [data.tables, data.orders]);

  const open = (input: { kind: "dine_in"; tableId: string } | { kind: "takeout"; customerName: string }) => {
    if (opening.current) return;
    opening.current = true;
    setErrorKey(null);
    startTransition(async () => {
      try {
        const res = await openOrderAction(input);
        if (res.ok) {
          router.push(`/caja/cuenta/${res.data.order_id}`);
          // Sigue bloqueado mientras se navega; si la pantalla se conservara al volver, se libera sola.
          setTimeout(() => {
            opening.current = false;
          }, 3000);
          return;
        }
        opening.current = false;
        setBusyTable(null);
        setErrorKey(boardErrorKey(res.error));
        refreshNow();
      } catch {
        opening.current = false;
        setBusyTable(null);
        setErrorKey("failed");
      }
    });
  };

  const noShift = data.shift === null;

  return (
    <div className="flex w-full flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        {canManageShift && (
          <Link href="/caja/turno" className={btn}>
            {tBoard("shiftLink")}
          </Link>
        )}
        {canSeeSales && (
          <Link href="/caja/ventas" className={btn}>
            {tBoard("salesLink")}
          </Link>
        )}
        {canLink && errorKey === "no_device" && (
          <Link href="/caja/link" className={`${btn} underline`}>
            {tBoard("linkComputer")}
          </Link>
        )}
      </div>

      {errorKey && (
        <p role="alert" className={errorText}>
          {tErr(errorKey)}
        </p>
      )}
      {refreshError && !errorKey && (
        <p role="status" className="text-sm opacity-80">
          {tBoard("refreshFailed")}
        </p>
      )}

      {noShift ? (
        canManageShift ? (
          <OpenShiftForm onDone={refreshNow} />
        ) : (
          <section className={card}>
            <h2 className="text-lg font-semibold">{t("shift.openTitle")}</h2>
            <p className="mt-2">{tBoard("noShiftWaiter")}</p>
          </section>
        )
      ) : (
        <>
          <section aria-labelledby="board-tables" className="flex flex-col gap-3">
            <h2 id="board-tables" className="text-lg font-semibold">
              {tBoard("tables")}
            </h2>
            {board.tables.length === 0 ? (
              <p className="text-sm opacity-80">{tBoard("noTables")}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {board.tables.map(({ table, status, order }) => {
                  const label = tBoard("tableLabel", {
                    name: table.name,
                    status: tBoard(status),
                  });
                  const tile =
                    "flex min-h-24 w-full min-w-0 flex-col items-start justify-between gap-1 rounded-xl border p-3 text-left break-words";
                  const tone =
                    status === "busy"
                      ? "border-line bg-occupied-bg text-ink"
                      : "border-line bg-surface-2 text-ink";
                  return (
                    <li key={table.id} className="min-w-0">
                      {order ? (
                        <Link
                          href={`/caja/cuenta/${order.id}`}
                          aria-label={label}
                          className={`${tile} ${tone}`}
                        >
                          <span className="text-base font-semibold leading-tight">{table.name}</span>
                          <span className={`${moneyText} text-sm`}>
                            {tBoard("busy")} · {formatCents(order.total_cents, locale)}
                          </span>
                        </Link>
                      ) : (
                        <button
                          type="button"
                          aria-label={label}
                          disabled={pending}
                          aria-busy={busyTable === table.id}
                          className={`${tile} ${tone} disabled:opacity-60`}
                          onClick={() => {
                            setBusyTable(table.id);
                            open({ kind: "dine_in", tableId: table.id });
                          }}
                        >
                          <span className="text-base font-semibold leading-tight">{table.name}</span>
                          <span className="text-sm">{tBoard("free")}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section aria-labelledby="board-takeouts" className="flex flex-col gap-3">
            <h2 id="board-takeouts" className="text-lg font-semibold">
              {tBoard("takeouts")}
            </h2>
            {board.takeouts.length === 0 ? (
              <p className="text-sm opacity-80">{tBoard("noTakeouts")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {board.takeouts.map((o) => (
                  <li key={o.id}>
                    <Link
                      href={`/caja/cuenta/${o.id}`}
                      className={`${btn} w-full justify-between gap-3 text-left break-words`}
                    >
                      <span className="min-w-0">{takeoutLabel(o, t("takeoutWord"))}</span>
                      <span className={`${moneyText} shrink-0 text-sm`}>{formatCents(o.total_cents, locale)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {takeoutOpen ? (
              <form
                className={`${card} flex flex-col gap-3`}
                onSubmit={(e) => {
                  e.preventDefault();
                  open({ kind: "takeout", customerName: takeoutName });
                }}
              >
                <label className="flex flex-col gap-1 text-sm">
                  {tBoard("takeoutName")}
                  <input
                    className={field}
                    value={takeoutName}
                    maxLength={120}
                    autoComplete="off"
                    autoFocus
                    onChange={(e) => setTakeoutName(e.target.value)}
                  />
                </label>
                <div className="flex flex-wrap gap-3">
                  <button type="submit" disabled={pending} className={btnPrimary}>
                    {pending ? tBoard("opening") : tBoard("openTakeout")}
                  </button>
                  <button type="button" className={btn} onClick={() => setTakeoutOpen(false)}>
                    {tBoard("cancel")}
                  </button>
                </div>
              </form>
            ) : (
              <button type="button" className={btnPrimary} onClick={() => setTakeoutOpen(true)}>
                {tBoard("newTakeout")}
              </button>
            )}
          </section>

          {board.orphans.length > 0 && (
            <section aria-labelledby="board-orphans" className="flex flex-col gap-3">
              <h2 id="board-orphans" className="text-lg font-semibold">
                {tBoard("orphans")}
              </h2>
              <ul className="flex flex-col gap-2">
                {board.orphans.map((o) => (
                  <li key={o.id}>
                    <Link href={`/caja/cuenta/${o.id}`} className={`${btn} w-full justify-between gap-3 text-left`}>
                      <span className="min-w-0 break-words">
                        {tBoard("account", { label: o.table_name ?? tBoard("hiddenTable") })}
                      </span>
                      <span className={`${moneyText} shrink-0 text-sm`}>{formatCents(o.total_cents, locale)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
