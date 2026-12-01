"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ManagerAuthDialog from "@/components/ManagerAuthDialog";
import { formatCents } from "@/lib/catalog/money";
import {
  authChangedSince,
  authGone,
  authGoneSubject,
  authSnapshot,
  createBusyGuard,
  discountScope,
  lineScope,
  orderScope,
  outcomeOf,
  payState,
  pickOrder,
  planAuthorized,
  planReceiptUse,
  promotionScope,
  rewardNotice,
  rewardScope,
  sentLines,
  settleReceipt,
  thrownResult,
  type AuthIntent,
  type AuthSnapshot,
  type Receipt,
} from "@/lib/orders/account-state";
import type { CustomerResult } from "@/lib/customers/errors";
import { createRedeemRequests, redeemOptionFor, settlesRedeemRequest } from "@/lib/customers/redeem-view";
import { modifierGroupNames, orderTotals, sortLineModifiers } from "@/lib/orders/configurator";
import { bpsToPercent } from "@/lib/orders/tips";
import { boardErrorKey, type OrderErrorKey, type OrderResult } from "@/lib/orders/errors";
import type { Menu, MenuProduct, OrderDetail, OrderLine } from "@/lib/orders/service";
import { takeoutLabel } from "@/lib/orders/tables-view";
import { usePolling } from "@/lib/orders/use-polling";
import type { AccountKitchen } from "@/lib/kitchen/integration";
import type { OrderLoyaltyState, RedeemOption } from "@/lib/customers/types";
import { newRequestId } from "@/lib/orders/payments";
import { orderPrintStatusAction, reprintRoundAction, retryJobAction } from "@/app/estacion/actions";
import { cuentaUrl } from "@/lib/print/frame";
import { createReprintRequests } from "@/lib/print/reprint-request";
import { visiblePrintStatus } from "@/lib/print/round-status";
import type { RoundPrintStatus } from "@/lib/print/stations-service";
import {
  applyDiscountAction,
  removeDiscountAction,
  removePromotionAction,
  setOrderCustomerAction,
} from "../../../checkout-actions";
import {
  adjustStampsAction,
  linkCustomerAction,
  lookupCustomerAction,
  orderLoyaltyAction,
  redeemRewardAction,
  registerCustomerAction,
  removeRewardAction,
} from "../../../customer-actions";
import { getAccountKitchenAction } from "../../../kitchen-actions";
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
import { btn, btnLg, btnOn, btnPrimaryLg, card, errorText, moneyText } from "../../../_components/ui";
import { usePrint } from "../../../../imprimir/_components/usePrint";
import AdjustmentsPanel from "./AdjustmentsPanel";
import CancelOrderPanel from "./CancelOrderPanel";
import Configurator from "./Configurator";
import CustomerField from "./CustomerField";
import CustomerPanel from "./CustomerPanel";
import DiscountDialog from "./DiscountDialog";
import NoticeView from "./NoticeView";
import OrderLines from "./OrderLines";
import ProductPicker from "./ProductPicker";
import type { ActionKind, NewLine, Notice } from "./types";

const POLL_MS = 5000;
// El menú cambia poco: se vuelve a pedir una de cada MENU_EVERY corridas del sondeo.
const MENU_EVERY = 6;

/**
 * Pantalla de una cuenta: productos, configurador, líneas y acciones. El estado arranca de lo
 * que el servidor leyó al renderizar y lo mantiene el sondeo (más una recarga inmediata tras
 * cada acción). Las acciones de la cuenta NO revalidan la página (ver `orders-actions.ts`): si
 * el servidor volviera a renderizarla y una lectura fallara, esta pantalla se sustituiría por un
 * error y se perderían avisos, comprobante, configurador y diálogos. El navegador manda solo
 * ids, cantidad y nota: los importes los calcula la base y los totales que se ven son los suyos.
 *
 * Autorización de gerente: el comprobante queda atado a lo que el gerente VIO (versión de la
 * cuenta, sujeto, motivo y contenido; ver `account-state.ts`). Si algo cambia, se descarta y se
 * vuelve a pedir autorización mostrando lo que hay ahora.
 */
export default function AccountScreen({
  initialOrder,
  initialMenu,
  initialKitchen,
  tableName,
  canVoid,
  permissions,
  canLink,
  shiftOpen,
  initialLoyalty,
}: {
  initialOrder: OrderDetail;
  /** Programa de sellos y cliente ligado al cargar (null si no se pudo leer: sin panel hasta releerlo). */
  initialLoyalty: OrderLoyaltyState | null;
  initialMenu: Menu;
  /** Modalidad de cocina y estado de las rondas al cargar (null si no se pudo leer: sin estados). */
  initialKitchen: AccountKitchen | null;
  /** Nombre de la mesa (incluso si ya está oculta); null si es para llevar. */
  tableName: string | null;
  /** Quien opera tiene `sale.cancel`: anula sin pedir a un gerente. */
  canVoid: boolean;
  /** Permisos de quien opera que cambian lo que se ofrece (la base los exige de nuevo). */
  permissions: string[];
  /** Dueño o gerente con correo: puede vincular esta computadora. */
  canLink: boolean;
  /** El turno de la cuenta está abierto (leído al cargar; la base lo vuelve a exigir al cobrar). */
  shiftOpen: boolean;
}) {
  const t = useTranslations("caja.account");
  const tCaja = useTranslations("caja");
  const tl = useTranslations("caja.account.lines");
  const ta = useTranslations("caja.account.actions");
  const tauth = useTranslations("caja.account.auth");
  const tErr = useTranslations("caja.errors");
  const tPrint = useTranslations("print");
  const locale = useLocale() === "en" ? "en" : "es";

  const [order, setOrder] = useState<OrderDetail>(initialOrder);
  const [menu, setMenu] = useState<Menu>(initialMenu);
  const [kitchen, setKitchen] = useState<AccountKitchen | null>(initialKitchen);
  const [loyalty, setLoyalty] = useState<OrderLoyaltyState | null>(initialLoyalty);
  // Estado de la comanda por ronda en la cola de estaciones (se consulta cada 5 s).
  const [printStatus, setPrintStatus] = useState<RoundPrintStatus[]>([]);
  const [printBusy, setPrintBusy] = useState(false);
  const [printError, setPrintError] = useState<"retryError" | "reprintError" | null>(null);
  const [reprintRequests] = useState(() => createReprintRequests(newRequestId));
  // Un requestId por intento de canje (por línea): el mismo al reintentar tras una falla de red.
  const [redeemRequests] = useState(() => createRedeemRequests(newRequestId));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pollError, setPollError] = useState<OrderErrorKey | null>(null);
  const [menuError, setMenuError] = useState(false);
  const [panel, setPanel] = useState<"menu" | "order">("menu");
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [auth, setAuthState] = useState<AuthIntent | null>(null);
  // Copia síncrona de `auth` para decidir al aplicar una cuenta nueva (ver `applyOrder`).
  const authRef = useRef<AuthIntent | null>(null);
  const setAuth = useCallback((next: AuthIntent | null) => {
    authRef.current = next;
    setAuthState(next);
  }, []);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [busyKind, setBusyKind] = useState<ActionKind | null>(null);
  const [guard] = useState(createBusyGuard);
  // Imprimir solo lee: se dispara DESPUÉS de que la acción terminó y sin esperarlo.
  const { print } = usePrint();

  const busy = busyKind !== null;
  const canTakePayment = permissions.includes("payment.take");
  const canDiscount =permissions.includes("discount.apply");
  const canRemovePromotion = permissions.includes("promotion.remove");
  const canAdjustStamps = permissions.includes("loyalty.adjust");
  const canRedeemReward = permissions.includes("reward.redeem");
  const groupOf = useMemo(() => modifierGroupNames(menu.products), [menu.products]);
  const productOf = useMemo(() => {
    const byId = new Map(menu.products.map((p) => [p.id, p]));
    return (id: string) => byId.get(id);
  }, [menu.products]);

  const orderRef = useRef(order);
  const configuringRef = useRef<string | null>(null);
  const pollCount = useRef(0);
  // Comprobante de gerente obtenido para UNA cosa concreta (sujeto, versión, motivo y contenido
  // que el gerente vio). Solo se reutiliza si todo sigue idéntico; ver `planReceiptUse`.
  const receiptRef = useRef<Receipt | null>(null);

  const orderId = initialOrder.id;

  const applyOrder = useCallback((next: OrderDetail) => {
    const winner = pickOrder(orderRef.current, next);
    if (winner === orderRef.current) return;
    orderRef.current = winner;
    setOrder(winner);
    // Lo que se estaba autorizando dejó de existir (p. ej. el recálculo quitó la promoción): el
    // diálogo del gerente se cierra con aviso y la intención se limpia (no reaparece sola).
    if (authGone(authRef.current, winner)) {
      const subject = authGoneSubject(authRef.current);
      authRef.current = null;
      setAuthState(null);
      receiptRef.current = null;
      setNotice(subject ? { kind: "authGone", subject } : { kind: "stale" });
    }
  }, []);

  const openConfigurator = useCallback((id: string) => {
    configuringRef.current = id;
    setConfiguringId(id);
  }, []);
  const closeConfigurator = useCallback(() => {
    configuringRef.current = null;
    setConfiguringId(null);
  }, []);

  /** Relee la cuenta sin lanzar: si falla avisa (sin tocar el resultado de la acción) y sigue. */
  const reloadOrder = useCallback(async (): Promise<boolean> => {
    try {
      const r = await getOrderAction(orderId);
      if (r.ok) {
        applyOrder(r.data);
        setPollError(null);
      } else {
        setPollError(boardErrorKey(r.error));
      }
      return r.ok;
    } catch {
      setPollError("failed");
      return false;
    }
  }, [applyOrder, orderId]);

  /** Relee el menú sin lanzar. Si el producto que se configuraba ya no está, cierra con aviso. */
  const reloadMenu = useCallback(async (): Promise<boolean> => {
    try {
      const m = await getMenuAction();
      if (m.ok) {
        setMenu(m.data);
        setMenuError(false);
        const id = configuringRef.current;
        if (id && !m.data.products.some((p) => p.id === id)) {
          closeConfigurator();
          setNotice({ kind: "gone" });
        }
        return true;
      }
    } catch {
      // cae al aviso de abajo
    }
    setMenuError(true);
    return false;
  }, [closeConfigurator]);

  // Estado de impresión de las comandas: secundario (si falla se conserva lo último, sin retroceso).
  const refreshPrintStatus = useCallback(async () => {
    try {
      const r = await orderPrintStatusAction(orderId);
      if (r.ok) setPrintStatus(r.data);
    } catch {
      // se conserva el último estado
    }
  }, [orderId]);
  const { refreshNow: refreshPrintNow } = usePolling(refreshPrintStatus, POLL_MS);
  useEffect(() => {
    refreshPrintNow();
  }, [refreshPrintNow]);

  usePolling(async () => {
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso. La lectura de
    // cocina (estado por ronda) es secundaria: si falla se conserva lo último y no cuenta como fallo.
    const [r, k] = await Promise.all([getOrderAction(orderId), getAccountKitchenAction(orderId).catch(() => null)]);
    if (k?.ok) setKitchen(k.data);
    if (!r.ok) {
      setPollError(boardErrorKey(r.error));
      throw new Error("refresh");
    }
    setPollError(null);
    applyOrder(r.data);
    pollCount.current += 1;
    if (pollCount.current % MENU_EVERY === 0 && !(await reloadMenu())) throw new Error("menu");
  }, POLL_MS);

  /**
   * Ejecuta una acción de escritura: una a la vez. Devuelve null si la guardia `busy` la
   * descartó (se avisa; no se hizo nada). Si la acción terminó, la cuenta se relee SIEMPRE
   * (también tras `stale`) y un fallo de esa lectura no cambia el veredicto de la acción.
   */
  const run = async <T,>(
    kind: ActionKind,
    call: () => Promise<OrderResult<T>>,
    onOk?: (data: T) => void,
  ): Promise<OrderResult<T> | null> => {
    if (!guard.tryAcquire()) {
      setNotice({ kind: "busy" });
      return null;
    }
    setBusyKind(kind);
    setNotice(null);
    try {
      let res: OrderResult<T>;
      try {
        res = await call();
      } catch {
        res = thrownResult();
      }
      const plan = outcomeOf(res);
      if (res.ok) {
        // Un aviso "hay otra acción en curso" de un toque descartado ya no aplica.
        setNotice((n) => (n?.kind === "busy" ? null : n));
        onOk?.(res.data);
      } else {
        setNotice(plan.notice);
      }
      // El catálogo pudo cambiar bajo el configurador: se vuelve a pedir el menú.
      if (plan.reloadMenu) void reloadMenu();
      await reloadOrder();
      return res;
    } finally {
      guard.release();
      setBusyKind(null);
    }
  };

  const version = () => orderRef.current.version;

  const addLine = async (line: NewLine): Promise<boolean> => {
    const res = await run(
      "add",
      () =>
        addItemAction({
          orderId,
          expectedVersion: version(),
          productId: line.productId,
          qty: line.qty,
          note: line.note,
          modifierIds: line.modifierIds,
        }),
      closeConfigurator,
    );
    return res?.ok === true;
  };

  const pickProduct = (product: MenuProduct) => {
    if (guard.busy) {
      setNotice({ kind: "busy" });
      return;
    }
    if (product.groups.length > 0) {
      setNotice(null);
      openConfigurator(product.id);
      return;
    }
    void addLine({ productId: product.id, qty: 1, note: "", modifierIds: [] });
  };

  const updateLine = async (line: OrderLine, qty: number, note: string): Promise<boolean> =>
    (
      await run("update", () =>
        updateItemAction({
          orderId,
          itemId: line.id,
          expectedVersion: version(),
          qty,
          note,
          // Solo cantidad y nota: se mandan las mismas opciones. La base (0020, `update_item`)
          // conserva nombre, sección y precio guardados de las opciones que la línea ya tenía y
          // solo cotiza con el catálogo vigente las que se agreguen; si el conjunto de opciones
          // no cambia, tampoco vuelve a validar el producto ni los mínimos y máximos.
          modifierIds: line.modifiers.map((m) => m.modifier_id),
        }),
      )
    )?.ok === true;

  const removeLine = async (line: OrderLine): Promise<boolean> =>
    (await run("remove", () => removeItemAction({ orderId, itemId: line.id, expectedVersion: version() })))?.ok ===
    true;

  /**
   * La comanda ya no se imprime en este aparato: la base crea el trabajo al enviar y la estación de
   * la cocina lo imprime. Aquí solo se refresca el estado de las rondas (si la ronda fue a la
   * pantalla de cocina no hay trabajo y no se muestra estado de impresión).
   */
  const send = async (): Promise<boolean> =>
    (
      await run(
        "send",
        () => sendToKitchenAction(orderId, version()),
        (d) => {
          setNotice({ kind: "sent", round: d.round });
          void refreshPrintStatus();
          void getAccountKitchenAction(orderId).then((k) => k.ok && setKitchen(k.data), () => {});
        },
      )
    )?.ok === true;

  /** Reimprime la comanda de una ronda en la estación; el mismo requestId se reutiliza al reintentar. */
  const reprintRound = async (round: number) => {
    if (printBusy) return;
    setPrintBusy(true);
    setPrintError(null);
    try {
      const res = await reprintRoundAction(orderId, round, reprintRequests.take(round));
      if (res.ok) {
        reprintRequests.settle(round);
        await refreshPrintStatus();
      } else {
        setPrintError("reprintError");
      }
    } catch {
      setPrintError("reprintError");
    } finally {
      setPrintBusy(false);
    }
  };

  const retryPrint = async (jobId: string) => {
    if (printBusy) return;
    setPrintBusy(true);
    setPrintError(null);
    try {
      const res = await retryJobAction(jobId);
      if (res.ok) await refreshPrintStatus();
      else setPrintError("retryError");
    } catch {
      setPrintError("retryError");
    } finally {
      setPrintBusy(false);
    }
  };

  // Con comprobante, la versión que se manda es la que el gerente vio: si la cuenta cambió, la
  // base responde `stale` y el comprobante no sirve (ver `settleReceipt`). Además el comprobante
  // lleva esa versión guardada en la base, que la compara al canjearlo (migración 0022). Con
  // comprobante, el motivo que se manda es también el del comprobante: el que el gerente leyó y
  // el que la base guardó (migración 0024); con otro, la base responde `forbidden`.
  const doVoid = async (lineId: string, reason: string, receipt: Receipt | null): Promise<boolean> => {
    const res = await run("void", () =>
      voidItemAction({
        orderId,
        itemId: lineId,
        expectedVersion: receipt ? receipt.version : version(),
        reason: receipt ? receipt.reason : reason,
        authorizationId: receipt ? receipt.id : null,
      }),
    );
    if (receipt) receiptRef.current = settleReceipt(receipt, res);
    return res?.ok === true;
  };

  const voidLine = async (line: OrderLine, reason: string): Promise<boolean> => {
    if (canVoid) return doVoid(line.id, reason, null);
    const live = orderRef.current;
    // Un comprobante que ya no corresponde (otra versión, otro motivo, otra línea) se descarta.
    const plan = planReceiptUse(receiptRef.current, lineScope(live, line.id, reason));
    receiptRef.current = plan.retained;
    if (plan.action === "unavailable") return false;
    if (plan.action === "ask") {
      // Sin `sale.cancel`: un gerente debe autorizar esta línea (el diálogo le muestra cuál es).
      setAuth({ kind: "item", lineId: line.id, reason, openedVersion: live.version });
      return false;
    }
    return doVoid(line.id, reason, plan.retained);
  };

  const doCancel = async (reason: string, receipt: Receipt | null): Promise<boolean> => {
    const res = await run("cancel", () =>
      cancelOrderAction({
        orderId,
        expectedVersion: receipt ? receipt.version : version(),
        reason: receipt ? receipt.reason : reason,
        authorizationId: receipt ? receipt.id : null,
      }),
    );
    if (receipt) receiptRef.current = settleReceipt(receipt, res);
    return res?.ok === true;
  };

  const cancelOrder = async (reason: string): Promise<boolean> => {
    const live = orderRef.current;
    // Con líneas enviadas hace falta un gerente (si quien opera no tiene `sale.cancel`).
    if (canVoid || sentLines(live).length === 0) return doCancel(reason, null);
    const plan = planReceiptUse(receiptRef.current, orderScope(live, reason));
    receiptRef.current = plan.retained;
    if (plan.action === "unavailable") return false;
    if (plan.action === "ask") {
      setAuth({ kind: "order", reason, openedVersion: live.version });
      return false;
    }
    return doCancel(reason, plan.retained);
  };

  // Descuento y promoción quitada: con comprobante, la versión y el motivo que se mandan son los del
  // comprobante (lo que el gerente vio); la base además compara el importe efectivo. Sin permiso
  // ni comprobante se pide a un gerente, viendo el importe calculado con la cuenta vigente.
  const doApplyDiscount = async (
    kind: "percent" | "amount",
    value: number,
    reason: string,
    receipt: Receipt | null,
  ): Promise<boolean> => {
    const res = await run(
      "discount",
      () =>
        applyDiscountAction({
          orderId,
          expectedVersion: receipt ? receipt.version : version(),
          kind,
          value,
          reason: receipt ? receipt.reason : reason,
          authorizationId: receipt ? receipt.id : null,
        }),
      () => setDiscountOpen(false),
    );
    if (receipt) receiptRef.current = settleReceipt(receipt, res);
    return res?.ok === true;
  };

  const applyDiscount = async (kind: "percent" | "amount", value: number, reason: string): Promise<boolean> => {
    if (canDiscount) return doApplyDiscount(kind, value, reason, null);
    const live = orderRef.current;
    const scope = discountScope(live, kind, value, reason);
    const plan = planReceiptUse(receiptRef.current, scope);
    receiptRef.current = plan.retained;
    if (plan.action === "unavailable" || !scope) {
      setNotice({ kind: "error", key: "invalid" });
      return false;
    }
    if (plan.action === "ask") {
      setAuth({ kind: "discount", discountKind: kind, value, reason: scope.reason, openedVersion: live.version });
      return false;
    }
    return doApplyDiscount(kind, value, scope.reason, plan.retained);
  };

  const removeDiscount = async (): Promise<boolean> =>
    (await run("undiscount", () => removeDiscountAction({ orderId, expectedVersion: version() })))?.ok === true;

  const doRemovePromotion = async (promotionId: string, reason: string, receipt: Receipt | null): Promise<boolean> => {
    const res = await run("unpromo", () =>
      removePromotionAction({
        orderId,
        expectedVersion: receipt ? receipt.version : version(),
        promotionId,
        reason: receipt ? receipt.reason : reason,
        authorizationId: receipt ? receipt.id : null,
      }),
    );
    if (receipt) receiptRef.current = settleReceipt(receipt, res);
    return res?.ok === true;
  };

  const removePromotion = async (promotionId: string, reason: string): Promise<boolean> => {
    if (canRemovePromotion) return doRemovePromotion(promotionId, reason, null);
    const live = orderRef.current;
    const scope = promotionScope(live, promotionId, reason);
    const plan = planReceiptUse(receiptRef.current, scope);
    receiptRef.current = plan.retained;
    if (plan.action === "unavailable" || !scope) {
      setNotice({ kind: "authGone", subject: "promotion" });
      return false;
    }
    if (plan.action === "ask") {
      setAuth({ kind: "promotion", promotionId, reason: scope.reason, openedVersion: live.version });
      return false;
    }
    return doRemovePromotion(promotionId, scope.reason, plan.retained);
  };

  const saveCustomer = async (name: string | null): Promise<boolean> =>
    (
      await run("customer", () =>
        setOrderCustomerAction({ orderId, expectedVersion: version(), customerName: name }),
      )
    )?.ok === true;

  // Cliente frecuente: estado del programa y del cliente ligado. Secundario: si una lectura falla
  // se conserva lo último (la base vuelve a decidir en cada acción).
  // Solo se aplica la respuesta de la lectura más reciente (una vieja no pisa a una nueva).
  const loyaltySeq = useRef(0);
  const refreshLoyalty = useCallback(async () => {
    const seq = ++loyaltySeq.current;
    try {
      const r = await orderLoyaltyAction(orderId);
      if (r.ok && seq === loyaltySeq.current) setLoyalty(r.data);
    } catch {
      // se conserva el último estado
    }
  }, [orderId]);
  // El cliente ligado cambió (aquí o en otro dispositivo, visto por el sondeo), o la cuenta cambió
  // con cliente ligado (líneas nuevas o cambiadas, canjes): se relee su resumen y lo que se puede canjear.
  const loyaltyFor = useRef({ customer: initialOrder.customer_id, version: initialOrder.version });
  useEffect(() => {
    const prev = loyaltyFor.current;
    loyaltyFor.current = { customer: order.customer_id, version: order.version };
    const customerChanged = order.customer_id !== prev.customer;
    const versionChanged = order.version !== prev.version;
    if (customerChanged || (order.customer_id !== null && versionChanged)) void refreshLoyalty();
  }, [order.customer_id, order.version, refreshLoyalty]);

  /** Resultado del cliente frecuente como el de la cuenta (`rate_limited` no aplica aquí: `failed`). */
  const asOrderResult = <T,>(r: CustomerResult<T>): OrderResult<T> =>
    r.ok ? r : { ok: false, error: r.error === "rate_limited" ? "failed" : r.error };

  /**
   * Canjea una pieza gratis de la línea. Con comprobante, la versión y el motivo que se mandan son
   * los que vio el gerente (la base compara además el importe). El requestId es el del intento: el
   * mismo si se reintenta tras una falla sin respuesta, uno nuevo tras un resultado definitivo.
   * Después se releen la cuenta (lo hace `run`) y el estado de canje.
   */
  const doRedeem = async (itemId: string, reason: string, receipt: Receipt | null): Promise<boolean> => {
    const requestId = redeemRequests.take(itemId);
    const plain = reason.trim();
    const res = await run("reward", async () =>
      asOrderResult(
        await redeemRewardAction({
          orderId,
          version: receipt ? receipt.version : version(),
          itemId,
          reason: receipt ? receipt.reason : plain === "" ? null : plain,
          authorizationId: receipt ? receipt.id : null,
          requestId,
        }),
      ),
    );
    if (settlesRedeemRequest(res)) redeemRequests.settle(itemId);
    if (receipt) receiptRef.current = settleReceipt(receipt, res);
    if (res && !res.ok) setNotice(rewardNotice("redeem", res.error));
    if (res) await refreshLoyalty();
    return res?.ok === true;
  };

  /** Con `reward.redeem` canjea (ya confirmado en la línea); sin él, un gerente autoriza con su PIN. */
  const redeemLine = async (line: OrderLine, option: RedeemOption, reason: string): Promise<boolean> => {
    if (canRedeemReward) return doRedeem(line.id, "", null);
    const live = orderRef.current;
    const scope = rewardScope(live, line.id, reason, option.amountCents);
    const plan = planReceiptUse(receiptRef.current, scope);
    receiptRef.current = plan.retained;
    if (plan.action === "unavailable" || !scope) {
      setNotice({ kind: "authGone", subject: "reward" });
      return false;
    }
    if (plan.action === "ask") {
      setAuth({
        kind: "reward",
        itemId: line.id,
        amountCents: option.amountCents,
        reason: scope.reason,
        openedVersion: live.version,
      });
      return false;
    }
    return doRedeem(line.id, scope.reason, plan.retained);
  };

  /** Quita un canje de la cuenta (basta `order.manage`); luego se releen la cuenta y el estado de canje. */
  const removeReward = async (rewardId: string): Promise<boolean> => {
    const res = await run("unreward", async () =>
      asOrderResult(await removeRewardAction({ orderId, version: version(), rewardId })),
    );
    if (res && !res.ok) setNotice(rewardNotice("remove", res.error));
    if (res) await refreshLoyalty();
    return res?.ok === true;
  };

  /** Liga o quita el cliente por el mismo camino que el nombre: una acción a la vez y la cuenta se relee. */
  const linkCustomer = async (customerId: string | null): Promise<boolean> =>
    (
      await run("customerLink", async () => {
        const r = await linkCustomerAction({ orderId, version: version(), customerId });
        return r.ok ? r : { ok: false as const, error: r.error === "rate_limited" ? "failed" : r.error };
      })
    )?.ok === true;

  /**
   * El gerente tecleó su PIN viendo `shown`. Solo se ejecuta si eso sigue siendo exactamente lo
   * vigente; si la cuenta cambió mientras tanto, no se hace nada: el diálogo (que se rehace con
   * la cuenta vigente) vuelve a mostrar lo que se anula y el gerente debe autorizar de nuevo.
   */
  const onAuthorized = (shown: AuthSnapshot, authorizationId: string) => {
    // La petición ya se canceló o se descartó (Escape, cuenta que cambió…): un comprobante que
    // llegue tarde no ejecuta nada.
    if (authRef.current === null) return;
    const plan = planAuthorized(shown, authorizationId, orderRef.current);
    if (plan.action !== "run") {
      receiptRef.current = null;
      if (plan.action === "gone") {
        setAuth(null);
        setNotice({ kind: "authGone", subject: shown.kind });
      }
      return;
    }
    const receipt = plan.receipt;
    setAuth(null);
    receiptRef.current = receipt;
    switch (shown.kind) {
      case "item":
        void doVoid(shown.line.id, shown.scope.reason, receipt);
        break;
      case "order":
        void doCancel(shown.scope.reason, receipt);
        break;
      case "discount":
        void doApplyDiscount(shown.discountKind, shown.value, shown.scope.reason, receipt);
        break;
      case "promotion":
        void doRemovePromotion(shown.promotion.promotion_id ?? "", shown.scope.reason, receipt);
        break;
      case "reward":
        void doRedeem(shown.line.id, shown.scope.reason, receipt);
        break;
    }
  };

  const isOpen = order.status === "open";
  const label =
    order.kind === "takeout" || order.table_id === null
      ? takeoutLabel(order, tCaja("takeoutWord"))
      : (tableName ?? t("tableFallback"));
  const statusText =
    order.status === "open"
      ? t("statusOpen")
      : order.status === "cancelled"
        ? t("statusCancelled")
        : t("statusClosed");

  const pending = order.lines.filter((l) => l.status === "active" && l.sent_at === null);
  const hasSent = sentLines(order).length > 0;
  const activeTotals = orderTotals(order.lines);
  const configuring = configuringId ? (menu.products.find((p) => p.id === configuringId) ?? null) : null;

  const snapshot = authSnapshot(auth, order);
  const authPermission =
    snapshot?.kind === "discount"
      ? "discount.apply"
      : snapshot?.kind === "promotion"
        ? "promotion.remove"
        : snapshot?.kind === "reward"
          ? "reward.redeem"
          : "sale.cancel";

  const authDetails = (shown: AuthSnapshot, intent: AuthIntent) => {
    const changed = authChangedSince(intent, shown) ? (
      <p role="alert" className={`${errorText} text-left`}>
        {t("authChanged")}
      </p>
    ) : null;
    if (shown.kind === "item") {
      const l = shown.line;
      return (
        <div className="flex flex-col gap-1 text-left">
          {changed}
          <p className="font-semibold">{tauth("voidTitle")}</p>
          <p className="break-words font-medium">{tl("qtyName", { qty: l.qty, name: l.name_snapshot })}</p>
          {l.modifiers.length > 0 && (
            <ul className="text-ink-2">
              {sortLineModifiers(l.modifiers, productOf(l.product_id)).map((m) => (
                <li key={m.id} className="break-words">
                  {m.section_name_snapshot ? `${m.section_name_snapshot}: ${m.name_snapshot}` : m.name_snapshot}
                </li>
              ))}
            </ul>
          )}
          <p className={moneyText}>{tauth("amount", { amount: formatCents(l.line_total_cents, locale) })}</p>
          <p className="break-words">{tauth("where", { label })}</p>
        </div>
      );
    }
    if (shown.kind === "discount") {
      return (
        <div className="flex flex-col gap-1 text-left">
          {changed}
          <p className="font-semibold">{tauth("discountTitle")}</p>
          <p className="break-words font-medium">
            {shown.discountKind === "percent"
              ? tauth("discountKindPercent", { percent: bpsToPercent(shown.value) })
              : tauth("discountKindAmount")}
          </p>
          <p className={moneyText}>{tauth("discountBase", { amount: formatCents(shown.baseCents, locale) })}</p>
          <p className="break-words">{tauth("where", { label })}</p>
        </div>
      );
    }
    if (shown.kind === "reward") {
      return (
        <div className="flex flex-col gap-1 text-left">
          {changed}
          <p className="font-semibold">{tauth("rewardTitle")}</p>
          <p className="break-words font-medium">{tl("qtyName", { qty: 1, name: shown.line.name_snapshot })}</p>
          <p className={moneyText}>{tauth("amount", { amount: formatCents(shown.amountCents, locale) })}</p>
          {loyalty && <p>{tauth("rewardStamps", { stamps: loyalty.stampsRequired })}</p>}
          <p className="break-words">{tauth("where", { label })}</p>
        </div>
      );
    }
    if (shown.kind === "promotion") {
      return (
        <div className="flex flex-col gap-1 text-left">
          {changed}
          <p className="font-semibold">{tauth("promotionTitle")}</p>
          <p className="break-words font-medium">{shown.promotion.name ?? ""}</p>
          <p className={moneyText}>{tauth("amount", { amount: formatCents(shown.promotion.amount_cents, locale) })}</p>
          <p className="break-words">{tauth("where", { label })}</p>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-1 text-left">
        {changed}
        <p className="font-semibold">{tauth("cancelTitle")}</p>
        <p className="break-words font-medium">{label}</p>
        <p>{tauth("sentLines", { count: shown.lines.length })}</p>
        <ul className="flex flex-col gap-1">
          {shown.lines.map((l) => (
            <li key={l.id} className="break-words">
              <span className="font-medium">{tl("qtyName", { qty: l.qty, name: l.name_snapshot })}</span>
              {l.modifiers.length > 0 && (
                <span className="text-ink-2">
                  {" "}
                  ({sortLineModifiers(l.modifiers, productOf(l.product_id)).map((m) => m.name_snapshot).join(", ")})
                </span>
              )}{" "}
              · {formatCents(l.line_total_cents, locale)}
            </li>
          ))}
        </ul>
        <p className={moneyText}>{tauth("total", { amount: formatCents(shown.totalCents, locale) })}</p>
      </div>
    );
  };

  const showMenuPanel = panel === "menu";
  const hasActiveLines = order.lines.some((l) => l.status === "active");
  const noticeView = <NoticeView notice={notice} canLink={canLink} onDismiss={() => setNotice(null)} />;
  const configuringNow = isOpen ? configuring : null;
  const discountNow = isOpen && discountOpen;
  const pay = payState(order, permissions, shiftOpen);

  return (
    // `data-sticky-bars`: globals.css reserva en el desplazamiento de la página lo que tapan las
    // barras pegadas (pestañas arriba en teléfono, Guardar/Cobrar abajo) al enfocar con Tab.
    <div data-sticky-bars="" className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/caja" className={btn}>
          {t("back")}
        </Link>
        <p className="rounded-full border border-line px-3 py-1 text-sm font-medium">{statusText}</p>
      </div>

      <div className="min-w-0">
        <p className="text-sm text-ink-2">{t("title")}</p>
        <h1 className="break-words text-3xl font-semibold">{label}</h1>
      </div>

      {/* Con el configurador abierto el aviso se pinta dentro de él (su capa tapa la página). */}
      {!configuringNow && !discountNow && noticeView}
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
          <p role="status" className="text-sm text-ink-2">
            {t("refreshFailed")}
          </p>
        ))}
      {menuError && (
        <p role="status" className="text-sm text-ink-2">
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
        <div role="group" aria-label={t("title")} className="sticky top-0 z-20 -mx-1 grid grid-cols-2 gap-2 bg-surface px-1 py-2 md:hidden">
          <button
            type="button"
            aria-pressed={showMenuPanel}
            className={showMenuPanel ? btnOn : btn}
            onClick={() => setPanel("menu")}
          >
            {t("tabMenu")}
          </button>
          <button
            type="button"
            aria-pressed={!showMenuPanel}
            className={`${!showMenuPanel ? btnOn : btn} ${moneyText} min-w-0 break-words`}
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
            <h2 id="account-menu" className="text-lg font-semibold">
              {t("menu.title")}
            </h2>
            <ProductPicker menu={menu} busy={busy} onPick={pickProduct} />
          </section>
        )}

        <section
          aria-labelledby="account-lines"
          className={`${!isOpen || !showMenuPanel ? "flex" : "hidden md:flex"} min-w-0 flex-col gap-4`}
        >
          <h2 id="account-lines" className="text-lg font-semibold">
            {tl("title")}
          </h2>
          <OrderLines
            order={order}
            groupOf={groupOf}
            productOf={productOf}
            kitchen={kitchen}
            busyKind={busyKind}
            onUpdate={updateLine}
            onRemove={removeLine}
            onVoid={voidLine}
            onReprint={(round) => void reprintRound(round)}
            printStatusOf={(round) => visiblePrintStatus(printStatus, kitchen, round)}
            onRetryPrint={(jobId) => void retryPrint(jobId)}
            printBusy={printBusy}
            redeemOptionOf={(lineId) => redeemOptionFor(loyalty, lineId)}
            redeemStamps={loyalty?.stampsRequired ?? 0}
            needsManagerToRedeem={!canRedeemReward}
            onRedeem={redeemLine}
          />
          {printError && (
            <p role="alert" className={errorText}>
              {tPrint(`status.${printError}`)}
            </p>
          )}
          {canTakePayment && isOpen && hasActiveLines && (
            <button type="button" className={btn} onClick={() => print(cuentaUrl(orderId))}>
              {tPrint("printAccount")}
            </button>
          )}
          <AdjustmentsPanel
            order={order}
            busyKind={busyKind}
            canRemovePromotion={canRemovePromotion}
            onRemovePromotion={removePromotion}
            onOpenDiscount={() => {
              setNotice(null);
              setDiscountOpen(true);
            }}
            onRemoveDiscount={removeDiscount}
            onRemoveReward={removeReward}
          />
          {isOpen && <CustomerField saved={order.customer_name} busyKind={busyKind} onSave={saveCustomer} />}
          {isOpen && loyalty && (
            <CustomerPanel
              state={loyalty}
              busy={busy}
              canAdjust={canAdjustStamps}
              onLookup={lookupCustomerAction}
              onRegister={registerCustomerAction}
              onLink={linkCustomer}
              onAdjust={adjustStampsAction}
              onChanged={() => void refreshLoyalty()}
            />
          )}
          {/* Pie del ticket: Guardar y Cobrar siempre a la vista (se pegan al borde inferior al desplazar). */}
          {(isOpen || pay !== null) && (
            <div className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-line bg-surface px-1 pb-2 pt-3">
              {pay === "no_shift" && (
                <div role="status" className="flex flex-col items-start gap-2">
                  <p className="text-sm">{ta("payNoShift")}</p>
                  <Link href="/caja/turno" className={btn}>
                    {ta("goShift")}
                  </Link>
                </div>
              )}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr]">
                {isOpen && (
                  <button
                    type="button"
                    className={`${btnLg} min-w-0 break-words`}
                    disabled={busy || pending.length === 0}
                    onClick={() => void send()}
                  >
                    {busyKind === "send"
                      ? ta("sending")
                      : pending.length > 0
                        ? ta("sendCount", { count: orderTotals(pending).itemCount })
                        : ta("send")}
                  </button>
                )}
                {pay === "no_shift" && (
                  <button
                    type="button"
                    className={`${btnPrimaryLg} ${moneyText} min-w-0 break-words ${isOpen ? "" : "sm:col-span-2"}`}
                    disabled
                  >
                    {ta("payAmount", { amount: formatCents(order.total_cents, locale) })}
                  </button>
                )}
                {pay === "pay" && (
                  <Link
                    href={`/caja/cuenta/${orderId}/cobrar`}
                    aria-disabled={busy}
                    className={`${btnPrimaryLg} ${moneyText} min-w-0 break-words ${isOpen ? "" : "sm:col-span-2"} ${busy ? "pointer-events-none opacity-50" : ""}`}
                    onClick={(e) => {
                      if (busy) e.preventDefault();
                    }}
                  >
                    {ta("payAmount", { amount: formatCents(order.total_cents, locale) })}
                  </Link>
                )}
              </div>
              {pay === "pay" && <p className="text-sm text-ink-2">{ta("payHint")}</p>}
              {isOpen && pending.length === 0 && order.lines.length > 0 && (
                <p className="text-sm text-ink-2">{ta("nothingToSend")}</p>
              )}
            </div>
          )}
          {isOpen && <CancelOrderPanel hasSent={hasSent} busyKind={busyKind} onCancel={cancelOrder} />}
        </section>
      </div>

      {configuringNow && (
        <Configurator
          key={configuringNow.id}
          product={configuringNow}
          busyKind={busyKind}
          notice={noticeView}
          onAdd={addLine}
          onClose={closeConfigurator}
        />
      )}

      {discountNow && (
        <DiscountDialog
          order={order}
          busyKind={busyKind}
          needsManager={!canDiscount}
          // Escape con el diálogo del gerente encima solo cancela al gerente (revisión T10 M2).
          authPending={auth !== null}
          notice={noticeView}
          onApply={applyDiscount}
          onClose={() => setDiscountOpen(false)}
        />
      )}

      {auth && snapshot && (
        <ManagerAuthDialog
          // La llave incluye la versión y el motivo: si la cuenta (o lo pedido) cambia, el diálogo
          // se rehace con lo vigente y el gerente vuelve a ver (y a autorizar) lo que se anula ahora.
          key={`${snapshot.scope.subject}:${snapshot.scope.version}:${snapshot.scope.reason}:${snapshot.scope.amountCents ?? ""}`}
          permissionKey={authPermission}
          subjectId={snapshot.scope.subject}
          // La base ata el comprobante a esta versión (la que el gerente está viendo).
          subjectVersion={snapshot.scope.version}
          // Y al motivo que el cajero escribió y el gerente está leyendo en `details`: es el
          // mismo texto que después se manda a la operación (`receipt.reason`).
          subjectReason={snapshot.scope.reason}
          // El importe que el gerente ve (descuento, promoción quitada); la base lo compara.
          subjectAmountCents={snapshot.scope.amountCents}
          details={authDetails(snapshot, auth)}
          onAuthorized={(a) => onAuthorized(snapshot, a.authorizationId)}
          onCancel={() => setAuth(null)}
        />
      )}
    </div>
  );
}
