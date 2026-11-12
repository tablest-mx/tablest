"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import ManagerAuthDialog from "@/components/ManagerAuthDialog";
import { formatCents } from "@/lib/catalog/money";
import { modifierGroupNames, orderTotals } from "@/lib/orders/configurator";
import { boardErrorKey, fail, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import type { Menu, MenuProduct, OrderDetail, OrderLine } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { usePolling } from "@/lib/orders/use-polling";
import {
  addItemAction,
  cancelOrderAction,
  getMenuAction,
  getOrderAction,
  removeItemAction,
  sendToKitchenAction,
  updateItemAction,
  voidItemAction,
} from "../../../orders-actions";
import { btn, btnPrimary, card, errorText } from "../../../_components/ui";
import CancelOrderPanel from "./CancelOrderPanel";
import Configurator from "./Configurator";
import OrderLines from "./OrderLines";
import ProductPicker from "./ProductPicker";
import type { NewLine, Notice } from "./types";

const POLL_MS = 5000;
// El menú cambia poco: se vuelve a pedir una de cada MENU_EVERY corridas del sondeo.
const MENU_EVERY = 6;
const PERMISSION = "sale.cancel";

type AuthTarget =
  | { kind: "item"; line: OrderLine; reason: string }
  | { kind: "order"; reason: string };

/**
 * Pantalla de una cuenta: productos, configurador, líneas y acciones. El estado arranca de lo
 * que el servidor leyó al renderizar y lo mantiene el sondeo (más una recarga inmediata tras
 * cada acción); no se re-sincroniza con las props tras `revalidatePath`, a propósito, para no
 * perder formularios ni avisos. El navegador manda solo ids, cantidad y nota: los importes los
 * calcula la base y los totales que se ven son los suyos.
 */
export default function AccountScreen({
  initialOrder,
  initialMenu,
  tableName,
  canVoid,
  canLink,
}: {
  initialOrder: OrderDetail;
  initialMenu: Menu;
  /** Nombre de la mesa (incluso si ya está oculta); null si es para llevar. */
  tableName: string | null;
  /** Quien opera tiene `sale.cancel`: anula sin pedir a un gerente. */
  canVoid: boolean;
  /** Dueño o gerente con correo: puede vincular esta computadora. */
  canLink: boolean;
}) {
  const t = useTranslations("caja.account");
  const tl = useTranslations("caja.account.lines");
  const ta = useTranslations("caja.account.actions");
  const tauth = useTranslations("caja.account.auth");
  const tErr = useTranslations("caja.errors");
  const locale = useLocale() === "en" ? "en" : "es";

  const [order, setOrder] = useState<OrderDetail>(initialOrder);
  const [menu, setMenu] = useState<Menu>(initialMenu);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pollError, setPollError] = useState<OrderErrorKey | null>(null);
  const [menuError, setMenuError] = useState(false);
  const [panel, setPanel] = useState<"menu" | "order">("menu");
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [auth, setAuth] = useState<AuthTarget | null>(null);
  const [busy, setBusy] = useState(false);

  const groupOf = useMemo(() => modifierGroupNames(menu.products), [menu.products]);

  const orderRef = useRef(order);
  const busyRef = useRef(false);
  const pollCount = useRef(0);
  // Comprobante de gerente ya obtenido para un sujeto (línea o cuenta). Se conserva si la acción
  // falla por `stale` (la base no lo consumió) para no pedirle al gerente que vuelva a teclear.
  const receiptRef = useRef<{ subject: string; id: string } | null>(null);

  const orderId = initialOrder.id;

  const applyOrder = useCallback((next: OrderDetail) => {
    // Nunca retrocede: una lectura que salió antes de una acción no pisa la versión nueva.
    if (next.version < orderRef.current.version) return;
    orderRef.current = next;
    setOrder(next);
  }, []);

  const reloadOrder = useCallback(async (): Promise<OrderResult<OrderDetail>> => {
    const r = await getOrderAction(orderId);
    if (r.ok) {
      applyOrder(r.data);
      setPollError(null);
    }
    return r;
  }, [applyOrder, orderId]);

  const reloadMenu = useCallback(async (): Promise<boolean> => {
    const m = await getMenuAction();
    if (m.ok) {
      setMenu(m.data);
      setMenuError(false);
    } else {
      setMenuError(true);
    }
    return m.ok;
  }, []);

  usePolling(async () => {
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    const r = await getOrderAction(orderId);
    if (!r.ok) {
      setPollError(boardErrorKey(r.error));
      throw new Error("refresh");
    }
    setPollError(null);
    applyOrder(r.data);
    pollCount.current += 1;
    if (pollCount.current % MENU_EVERY === 0 && !(await reloadMenu())) throw new Error("menu");
  }, POLL_MS);

  /** Ejecuta una acción de escritura: una a la vez, aviso según el resultado y recarga inmediata. */
  const run = async <T,>(
    call: () => Promise<OrderResult<T>>,
    onOk?: (data: T) => void,
  ): Promise<OrderResult<T>> => {
    if (busyRef.current) return fail("conflict");
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const res = await call();
      if (res.ok) {
        onOk?.(res.data);
      } else {
        setNotice(res.error === "stale" ? { kind: "stale" } : { kind: "error", key: boardErrorKey(res.error) });
        // El catálogo pudo cambiar bajo el configurador: se vuelve a pedir el menú.
        if (res.error === "invalid") void reloadMenu();
      }
      await reloadOrder();
      return res;
    } catch {
      setNotice({ kind: "error", key: "failed" });
      return fail("failed");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const version = () => orderRef.current.version;

  const addLine = async (line: NewLine): Promise<boolean> => {
    const res = await run(
      () =>
        addItemAction({
          orderId,
          expectedVersion: version(),
          productId: line.productId,
          qty: line.qty,
          note: line.note,
          modifierIds: line.modifierIds,
        }),
      () => setConfiguringId(null),
    );
    return res.ok;
  };

  const pickProduct = (product: MenuProduct) => {
    if (product.groups.length > 0) {
      setConfiguringId(product.id);
      return;
    }
    void addLine({ productId: product.id, qty: 1, note: "", modifierIds: [] });
  };

  const updateLine = async (line: OrderLine, qty: number, note: string): Promise<boolean> =>
    (
      await run(() =>
        updateItemAction({
          orderId,
          itemId: line.id,
          expectedVersion: version(),
          qty,
          note,
          // Solo cantidad y nota: las opciones se quedan como están (la base conserva sus precios).
          modifierIds: line.modifiers.map((m) => m.modifier_id),
        }),
      )
    ).ok;

  const removeLine = async (line: OrderLine): Promise<boolean> =>
    (await run(() => removeItemAction({ orderId, itemId: line.id, expectedVersion: version() }))).ok;

  const send = async (): Promise<boolean> =>
    (
      await run(
        () => sendToKitchenAction(orderId, version()),
        (d) => setNotice({ kind: "sent", round: d.round }),
      )
    ).ok;

  const takeReceipt = (subject: string): string | null =>
    receiptRef.current?.subject === subject ? receiptRef.current.id : null;

  /** Tras la acción: el comprobante se gastó o murió, salvo que haya sido `stale` (no se consumió). */
  const settleReceipt = (res: OrderResult<unknown>) => {
    if (res.ok || res.error !== "stale") receiptRef.current = null;
  };

  const doVoid = async (line: OrderLine, reason: string, authorizationId: string | null) => {
    const res = await run(() =>
      voidItemAction({
        orderId,
        itemId: line.id,
        expectedVersion: version(),
        reason,
        authorizationId,
      }),
    );
    settleReceipt(res);
    return res.ok;
  };

  const voidLine = async (line: OrderLine, reason: string): Promise<boolean> => {
    const receipt = takeReceipt(line.id);
    if (!canVoid && !receipt) {
      // Sin `sale.cancel`: un gerente debe autorizar esta línea (el diálogo le muestra cuál es).
      setAuth({ kind: "item", line, reason });
      return false;
    }
    return doVoid(line, reason, canVoid ? null : receipt);
  };

  const doCancel = async (reason: string, authorizationId: string | null) => {
    const res = await run(() =>
      cancelOrderAction({ orderId, expectedVersion: version(), reason, authorizationId }),
    );
    settleReceipt(res);
    return res.ok;
  };

  const cancelOrder = async (reason: string): Promise<boolean> => {
    const hasSent = orderRef.current.lines.some((l) => l.status === "active" && l.sent_at !== null);
    const receipt = takeReceipt(orderId);
    if (hasSent && !canVoid && !receipt) {
      setAuth({ kind: "order", reason });
      return false;
    }
    return doCancel(reason, hasSent && !canVoid ? receipt : null);
  };

  const onAuthorized = (authorizationId: string) => {
    const target = auth;
    setAuth(null);
    if (!target) return;
    if (target.kind === "item") {
      receiptRef.current = { subject: target.line.id, id: authorizationId };
      void doVoid(target.line, target.reason, authorizationId);
    } else {
      receiptRef.current = { subject: orderId, id: authorizationId };
      void doCancel(target.reason, authorizationId);
    }
  };

  const isOpen = order.status === "open";
  const label =
    order.kind === "takeout" || order.table_id === null
      ? takeoutLabel(order, locale)
      : (tableName ?? t("tableFallback"));
  const statusText =
    order.status === "open"
      ? t("statusOpen")
      : order.status === "cancelled"
        ? t("statusCancelled")
        : t("statusClosed");

  const pending = order.lines.filter((l) => l.status === "active" && l.sent_at === null);
  const hasSent = order.lines.some((l) => l.status === "active" && l.sent_at !== null);
  const activeTotals = orderTotals(order.lines);
  const configuring = configuringId ? (menu.products.find((p) => p.id === configuringId) ?? null) : null;

  const authDetails = (() => {
    if (!auth) return null;
    if (auth.kind === "item") {
      const l = auth.line;
      return (
        <div className="flex flex-col gap-1 text-left">
          <p className="font-semibold">{tauth("voidTitle")}</p>
          <p className="break-words font-medium">{tl("qtyName", { qty: l.qty, name: l.name_snapshot })}</p>
          {l.modifiers.length > 0 && (
            <ul className="opacity-80">
              {l.modifiers.map((m) => (
                <li key={m.id} className="break-words">
                  {m.section_name_snapshot ? `${m.section_name_snapshot}: ${m.name_snapshot}` : m.name_snapshot}
                </li>
              ))}
            </ul>
          )}
          <p>{tauth("amount", { amount: formatCents(l.line_total_cents, locale) })}</p>
          <p className="break-words">{tauth("where", { label })}</p>
          <p className="break-words">{tauth("reason", { reason: auth.reason })}</p>
        </div>
      );
    }
    const sentCount = order.lines.filter((l) => l.status === "active" && l.sent_at !== null).length;
    return (
      <div className="flex flex-col gap-1 text-left">
        <p className="font-semibold">{tauth("cancelTitle")}</p>
        <p className="break-words font-medium">{label}</p>
        <p>{tauth("sentLines", { count: sentCount })}</p>
        <p>{tauth("total", { amount: formatCents(order.total_cents, locale) })}</p>
        <p className="break-words">{tauth("reason", { reason: auth.reason })}</p>
      </div>
    );
  })();

  const showMenuPanel = panel === "menu";

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/caja" className={btn}>
          {t("back")}
        </Link>
        <p className="rounded-full border border-foreground/40 px-3 py-1 text-sm font-medium">{statusText}</p>
      </div>

      <div className="min-w-0">
        <p className="text-sm opacity-80">{t("title")}</p>
        <h1 className="break-words text-3xl font-semibold">{label}</h1>
      </div>

      {notice?.kind === "stale" && (
        <div role="alert" className={`${card} flex flex-wrap items-center justify-between gap-3 border-amber-700 dark:border-amber-400`}>
          <p className="min-w-0 flex-1 font-medium">{t("staleNotice")}</p>
          <button type="button" className={btn} onClick={() => setNotice(null)}>
            {t("dismiss")}
          </button>
        </div>
      )}
      {notice?.kind === "error" && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className={errorText}>{tErr(notice.key)}</p>
          {notice.key === "no_device" && canLink && (
            <Link href="/caja/link" className={`${btn} underline`}>
              {t("linkComputer")}
            </Link>
          )}
        </div>
      )}
      {notice?.kind === "sent" && (
        <p role="status" className="rounded-md border border-foreground/40 p-3 font-medium">
          {t("sentOk", { round: notice.round })}
        </p>
      )}
      {pollError &&
        (pollError === "no_device" || pollError === "forbidden" || pollError === "not_found" ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className={errorText}>{tErr(pollError)}</p>
            {pollError === "no_device" && canLink && (
              <Link href="/caja/link" className={`${btn} underline`}>
                {t("linkComputer")}
              </Link>
            )}
          </div>
        ) : (
          <p role="status" className="text-sm opacity-80">
            {t("refreshFailed")}
          </p>
        ))}
      {menuError && (
        <p role="status" className="text-sm opacity-80">
          {t("menuFailed")}
        </p>
      )}

      {!isOpen && (
        <div role="status" className={card}>
          <p className="font-medium">
            {order.status === "cancelled" ? t("readOnlyCancelled") : t("readOnlyClosed")}
          </p>
          {order.status === "cancelled" && order.cancel_reason && (
            <p className="mt-1 break-words text-sm">{t("cancelledReason", { reason: order.cancel_reason })}</p>
          )}
        </div>
      )}

      {isOpen && (
        <div role="group" aria-label={t("title")} className="grid grid-cols-2 gap-2 md:hidden">
          <button
            type="button"
            aria-pressed={showMenuPanel}
            className={`${btn} ${showMenuPanel ? "bg-foreground text-background" : ""}`}
            onClick={() => setPanel("menu")}
          >
            {t("tabMenu")}
          </button>
          <button
            type="button"
            aria-pressed={!showMenuPanel}
            className={`${btn} min-w-0 break-words ${!showMenuPanel ? "bg-foreground text-background" : ""}`}
            onClick={() => setPanel("order")}
          >
            {t("tabOrder", {
              count: activeTotals.itemCount,
              amount: formatCents(order.total_cents, locale),
            })}
          </button>
        </div>
      )}

      <div
        className={
          isOpen
            ? "flex flex-col gap-4 md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] md:items-start lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
            : "flex flex-col gap-4"
        }
      >
        {isOpen && (
          <section
            aria-labelledby="account-menu"
            className={`${showMenuPanel ? "flex" : "hidden md:flex"} min-w-0 flex-col gap-3`}
          >
            <h2 id="account-menu" className="text-xl font-semibold">
              {t("menu.title")}
            </h2>
            <ProductPicker menu={menu} disabled={busy} onPick={pickProduct} />
          </section>
        )}

        <section
          aria-labelledby="account-lines"
          className={`${!isOpen || !showMenuPanel ? "flex" : "hidden md:flex"} min-w-0 flex-col gap-4`}
        >
          <h2 id="account-lines" className="text-xl font-semibold">
            {tl("title")}
          </h2>
          <OrderLines order={order} groupOf={groupOf} busy={busy} onUpdate={updateLine} onRemove={removeLine} onVoid={voidLine} />
          {isOpen && (
            <div className="flex flex-col gap-3">
              <button
                type="button"
                className={btnPrimary}
                disabled={busy || pending.length === 0}
                onClick={() => void send()}
              >
                {busy
                  ? ta("sending")
                  : pending.length > 0
                    ? ta("sendCount", { count: orderTotals(pending).itemCount })
                    : ta("send")}
              </button>
              {pending.length === 0 && order.lines.length > 0 && (
                <p className="text-sm opacity-80">{ta("nothingToSend")}</p>
              )}
              <CancelOrderPanel hasSent={hasSent} busy={busy} onCancel={cancelOrder} />
            </div>
          )}
        </section>
      </div>

      {configuring && isOpen && (
        <Configurator
          key={configuring.id}
          product={configuring}
          busy={busy}
          onAdd={addLine}
          onClose={() => setConfiguringId(null)}
        />
      )}

      {auth && (
        <ManagerAuthDialog
          permissionKey={PERMISSION}
          subjectId={auth.kind === "item" ? auth.line.id : orderId}
          details={authDetails}
          onAuthorized={(a) => onAuthorized(a.authorizationId)}
          onCancel={() => setAuth(null)}
        />
      )}
    </div>
  );
}
