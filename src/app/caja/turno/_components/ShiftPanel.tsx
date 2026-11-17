"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { formatCents, parsePesosToCents } from "@/lib/catalog/money";
import { boardErrorKey } from "@/lib/orders/errors";
import type { ClockedMembers, OpenShift, ShiftClosed, ShiftSummary } from "@/lib/orders/service";
import type { TipConfig, TipMember } from "@/lib/orders/tips";
import { formatWhen } from "@/lib/orders/format-when";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { makeLatestGuard } from "@/lib/orders/shift-view";
import {
  addCashMovementAction,
  getOpenShiftAction,
  listOpenOrdersAction,
} from "../../orders-actions";
import { getShiftSummaryAction } from "../../checkout-actions";
import OpenShiftForm from "../../_components/OpenShiftForm";
import { btn, card, errorText, field, moneyText } from "../../_components/ui";
import CloseShiftForm from "./CloseShiftForm";
import { ShiftClosedView, ShiftSummaryView } from "./ShiftSummaryView";

export type ShiftPanelData = { shift: OpenShift | null; openOrders: number };

const POLL_MS = 5000;

const PLACEHOLDER = "…";

/**
 * Fecha y hora en la zona de quien mira. El servidor puede estar en otra zona (UTC), así que
 * nunca se formatea en el servidor: hasta montar se pinta un marcador estable y ya en el
 * navegador, la hora local de la caja.
 */
function useWhenText(): (iso: string, locale: "es" | "en") => string {
  const mounted = useMounted();
  return (iso, locale) => (mounted ? formatWhen(iso, locale) : PLACEHOLDER);
}

// Antes de montar el texto es solo un marcador: se oculta (conserva el espacio) para que no
// parpadee un "…" visible antes de la hora local.
const HIDDEN_UNTIL_MOUNTED = "invisible";

function When({ iso, locale }: { iso: string; locale: "es" | "en" }) {
  const mounted = useMounted();
  const text = useWhenText();
  return (
    <time dateTime={iso} className={mounted ? undefined : HIDDEN_UNTIL_MOUNTED}>
      {text(iso, locale)}
    </time>
  );
}

/**
 * Turno abierto: datos, movimientos de entrada/salida con motivo, pre-corte por forma de pago y
 * corte con lo contado de cada una. Sondea para ver los movimientos de otros dispositivos; el
 * pre-corte se lee al entrar y con su botón (sin sondeo propio).
 */
export default function ShiftPanel({
  initial,
  initialSummary,
  tipConfig,
  members: initialMembers,
  clocked,
  canManage,
}: {
  initial: ShiftPanelData;
  initialSummary: ShiftSummary | null;
  tipConfig: TipConfig | null;
  members: TipMember[];
  /** Quién checó en el turno al cargar; null si no se pudo leer. */
  clocked: ClockedMembers | null;
  canManage: boolean;
}) {
  const t = useTranslations("caja.shift");
  const tErr = useTranslations("caja.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const whenText = useWhenText();
  const [data, setData] = useState<ShiftPanelData>(initial);
  const [refreshError, setRefreshError] = useState(false);
  const [closed, setClosed] = useState<ShiftClosed | null>(null);
  // El turno se cerró por otro lado (o ya estaba cerrado) mientras se cerraba aquí.
  const [closedElsewhere, setClosedElsewhere] = useState(false);

  const [summary, setSummary] = useState<ShiftSummary | null>(initialSummary);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryFailed, setSummaryFailed] = useState(false);
  // Empleados activos más recientes (el corte los relee): sus nombres salen en el reparto.
  const [members, setMembers] = useState<TipMember[]>(initialMembers);
  // Solo la última lectura del pre-corte aplica su respuesta (las viejas se ignoran).
  const [summaryGuard] = useState(makeLatestGuard);

  const [kind, setKind] = useState<"in" | "out">("in");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);

  const [pending, startTransition] = useTransition();

  const { refreshNow } = usePolling(async () => {
    const [shift, orders] = await Promise.all([getOpenShiftAction(), listOpenOrdersAction()]);
    // Lanza ante un `!ok` para que el sondeo cuente el fallo y aplique el retroceso.
    if (!shift.ok || !orders.ok) {
      setRefreshError(true);
      throw new Error("refresh");
    }
    setRefreshError(false);
    setData({ shift: shift.data, openOrders: orders.data.length });
    if (shift.data) setClosedElsewhere(false);
  }, POLL_MS);

  const shift = data.shift;
  const shiftId = shift?.id ?? null;
  const money = (cents: number) => formatCents(cents, locale);

  const loadSummary = async (id: string) => {
    const turn = summaryGuard.next();
    setSummaryLoading(true);
    const res = await getShiftSummaryAction(id);
    if (!summaryGuard.isLatest(turn)) return;
    setSummaryLoading(false);
    if (res.ok) {
      setSummary(res.data);
      setSummaryFailed(false);
    } else {
      setSummaryFailed(true);
    }
  };

  // Un turno nuevo (o uno que aún no se ha leído) trae su pre-corte al aparecer.
  const loadedFor = useRef<string | null>(initialSummary?.shift_id ?? null);
  useEffect(() => {
    if (!canManage || !shiftId || loadedFor.current === shiftId) return;
    loadedFor.current = shiftId;
    void loadSummary(shiftId);
    // loadSummary solo usa setters y la guarda de orden, estables entre renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, shiftId]);

  const summaryForShift = summary && summary.shift_id === shiftId ? summary : null;

  const addMovement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!shift) return;
    const cents = parsePesosToCents(amount);
    if (cents === null || cents <= 0) {
      setMoveError(t("invalidAmount"));
      return;
    }
    if (reason.trim() === "") {
      setMoveError(t("invalidReason"));
      return;
    }
    setMoveError(null);
    startTransition(async () => {
      const res = await addCashMovementAction(shift.id, kind, cents, reason);
      if (res.ok) {
        setAmount("");
        setReason("");
        void loadSummary(shift.id);
      } else {
        setMoveError(tErr(boardErrorKey(res.error)));
      }
      refreshNow();
    });
  };

  if (closed) {
    return <ShiftClosedView closed={closed} members={members} locale={locale} />;
  }

  if (!shift) {
    return (
      <div className="flex flex-col gap-4">
        {closedElsewhere && (
          <p role="alert" className={errorText}>
            {t("closeConflict")}
          </p>
        )}
        <p>{t("noShift")}</p>
        {canManage ? <OpenShiftForm onDone={refreshNow} /> : <p className="text-sm">{t("readOnly")}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {refreshError && (
        <p role="status" className="text-sm text-ink-2">
          {t("refreshFailed")}
        </p>
      )}

      <section className={`${card} flex flex-col gap-1`} aria-label={t("title")}>
        <p className={mounted ? undefined : HIDDEN_UNTIL_MOUNTED}>
          {t("openedAt", { when: whenText(shift.opened_at, locale) })}
        </p>
        <p className={moneyText}>{t("openingAmount", { amount: money(shift.opening_cash_cents) })}</p>
        <p>{t("openOrdersCount", { count: data.openOrders })}</p>
      </section>

      {canManage && (
        <ShiftSummaryView
          summary={summaryForShift}
          locale={locale}
          loading={summaryLoading}
          failed={summaryFailed}
          onReload={() => void loadSummary(shift.id)}
        />
      )}

      <section aria-labelledby="shift-movements" className="flex flex-col gap-3">
        <h2 id="shift-movements" className="text-xl font-semibold">
          {t("movements")}
        </h2>
        {shift.movements.length === 0 ? (
          <p className="text-sm text-ink-2">{t("noMovements")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {shift.movements.map((m) => (
              <li
                key={m.id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-line p-3"
              >
                <span className="min-w-0 break-words">
                  <span className="font-semibold">{t(m.kind)}</span> · {m.reason}
                </span>
                <span className={`${moneyText} shrink-0`}>
                  {m.kind === "out" ? "−" : "+"}
                  {money(m.amount_cents)}
                </span>
                <span className="basis-full text-xs text-ink-3">
                  <When iso={m.created_at} locale={locale} />
                </span>
              </li>
            ))}
          </ul>
        )}

        {canManage && (
          <form onSubmit={addMovement} className={`${card} flex flex-col gap-3`}>
            <div className="flex flex-wrap gap-3">
              <label className="flex min-w-32 flex-1 flex-col gap-1 text-sm">
                {t("kind")}
                <select
                  className={field}
                  value={kind}
                  onChange={(e) => setKind(e.target.value === "out" ? "out" : "in")}
                >
                  <option value="in">{t("in")}</option>
                  <option value="out">{t("out")}</option>
                </select>
              </label>
              <label className="flex min-w-32 flex-1 flex-col gap-1 text-sm">
                {t("amount")}
                <input
                  className={field}
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  required
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              {t("reason")}
              <input
                className={field}
                value={reason}
                maxLength={200}
                required
                autoComplete="off"
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {moveError && (
              <p role="alert" className={errorText}>
                {moveError}
              </p>
            )}
            <button type="submit" disabled={pending} className={btn}>
              {pending ? t("adding") : t("addMovement")}
            </button>
          </form>
        )}
      </section>

      {canManage ? (
        <CloseShiftForm
          key={shift.id}
          shiftId={shift.id}
          tipConfig={tipConfig}
          members={members}
          clocked={clocked}
          locale={locale}
          onSummary={(s) => {
            // Una lectura del corte reemplaza a cualquier recarga anterior aún en vuelo.
            summaryGuard.next();
            setSummaryLoading(false);
            setSummary(s);
          }}
          onMembers={setMembers}
          onClosed={(c) => setClosed(c)}
          onConflict={() => setClosedElsewhere(true)}
          onChanged={refreshNow}
        />
      ) : (
        <p className="text-sm">{t("readOnly")}</p>
      )}
    </div>
  );
}
