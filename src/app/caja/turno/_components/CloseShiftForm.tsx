"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatCents } from "@/lib/catalog/money";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import type { ClockedMembers, OpenOrderRow, ShiftClosed, ShiftSummary } from "@/lib/orders/service";
import {
  MAX_TIP_PRESENT,
  METHOD_ORDER,
  absentNames,
  buildCloseInput,
  countedAmounts,
  defaultPresent,
  differences,
  makeLatestGuard,
  presentGroups,
  previewTipShares,
  proposePresent,
  reconcileTipContext,
  togglePresent,
  validPresentIds,
  type CountedText,
} from "@/lib/orders/shift-view";
import type { TipConfig, TipMember } from "@/lib/orders/tips";
import { closeShiftAction, listOpenOrdersAction } from "../../orders-actions";
import { getShiftSummaryAction, getTipContextAction } from "../../checkout-actions";
import { btn, btnPrimary, errorText, field, card, moneyText } from "../../_components/ui";
import { DifferenceText } from "./ShiftSummaryView";

type Locale = "es" | "en";
type Confirm = { summary: ShiftSummary };
/** Aviso propio del corte: el personal o las propinas cambiaron, o no se pudieron leer. */
type Notice = "changed" | "invalid" | "readFailed";

/**
 * Corte de caja: lo contado en efectivo, terminal y transferencia, quién estuvo presente (solo
 * en modo `staff`) y una confirmación con la diferencia de cada forma de pago calculada con una
 * lectura fresca. El corte no se envía con importes inválidos; la base decide todo lo demás.
 */
export default function CloseShiftForm({
  shiftId,
  tipConfig,
  members,
  clocked,
  locale,
  onSummary,
  onMembers,
  onClosed,
  onConflict,
  onChanged,
}: {
  shiftId: string;
  tipConfig: TipConfig | null;
  members: TipMember[];
  /** Quién checó en el turno al cargar; null si no se pudo leer (se propone a todos). */
  clocked: ClockedMembers | null;
  locale: Locale;
  onSummary: (s: ShiftSummary) => void;
  onMembers: (m: TipMember[]) => void;
  onClosed: (c: ShiftClosed) => void;
  onConflict: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations("caja.shift");
  const tErr = useTranslations("caja.errors");
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState<CountedText>({ cash: "", card: "", transfer: "" });
  const [invalid, setInvalid] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [noteBad, setNoteBad] = useState(false);
  // Lo cargado de propinas y empleados: se relee al revisar el corte y al fallar el cierre.
  const [tip, setTip] = useState({ config: tipConfig, members, clocked });
  const [present, setPresent] = useState<string[]>(() =>
    tipConfig ? defaultPresent(tipConfig, members, clocked) : [],
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  // Solo la última revisión iniciada puede aplicar su respuesta.
  const [guard] = useState(makeLatestGuard);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [errorKey, setErrorKey] = useState<OrderErrorKey | null>(null);
  const [openOrders, setOpenOrders] = useState<OpenOrderRow[]>([]);
  const money = (c: number) => formatCents(c, locale);

  const staff = tip.config?.mode === "staff";
  const groups = tip.config ? presentGroups(tip.config, tip.members) : [];
  const parsed = countedAmounts(text);
  // Solo cuentan los marcados que siguen en un área activa.
  const validPresent = validPresentIds(present, tip.config, tip.members);
  const overLimit = validPresent.length > MAX_TIP_PRESENT;
  // De dónde sale la propuesta de presentes (reloj checador o todos marcados) y quién no checó.
  const proposal = tip.config ? proposePresent(tip.config, tip.members, tip.clocked) : null;
  const unclocked = new Set(proposal?.source === "clock" ? proposal.unclocked : []);
  const absent = absentNames(tip.config, tip.members, validPresent);

  const edited = () => {
    guard.next();
    setConfirm(null);
    setErrorKey(null);
    setNotice(null);
  };

  /** Aplica una lectura fresca de propinas y empleados; dice si cambió lo cargado. */
  const applyTipContext = (fresh: {
    config: TipConfig;
    members: TipMember[];
    clocked: ClockedMembers | null;
  }): boolean => {
    const r = reconcileTipContext({ config: tip.config, members: tip.members, present, clocked: tip.clocked }, fresh);
    setTip({ config: fresh.config, members: fresh.members, clocked: fresh.clocked });
    onMembers(fresh.members);
    if (r.changed) setPresent(r.present);
    return r.changed;
  };

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorKey(null);
    setNotice(null);
    const built = buildCloseInput(shiftId, text, note, present, tip.config, tip.members);
    if (!built.ok) {
      if (built.reason === "counted") setInvalid(built.invalid);
      setNoteBad(built.reason === "note");
      setConfirm(null);
      return;
    }
    setInvalid([]);
    setNoteBad(false);
    const turn = guard.next();
    startTransition(async () => {
      const [res, fresh] = await Promise.all([getShiftSummaryAction(shiftId), getTipContextAction(shiftId)]);
      if (!guard.isLatest(turn)) return;
      if (!res.ok) {
        setErrorKey(boardErrorKey(res.error));
        setConfirm(null);
        return;
      }
      onSummary(res.data);
      if (!fresh.ok) {
        // Sin saber quién está presente no se confirma: el cierre congelaría el reparto.
        setNotice("readFailed");
        setConfirm(null);
        return;
      }
      if (applyTipContext(fresh.data)) {
        setNotice("changed");
        setConfirm(null);
        return;
      }
      setConfirm({ summary: res.data });
    });
  };

  const doClose = () => {
    const built = buildCloseInput(shiftId, text, note, present, tip.config, tip.members);
    if (!built.ok) {
      if (built.reason === "counted") setInvalid(built.invalid);
      setNoteBad(built.reason === "note");
      setConfirm(null);
      return;
    }
    setErrorKey(null);
    startTransition(async () => {
      const res = await closeShiftAction(built.input);
      if (res.ok) {
        onClosed(res.data);
        return;
      }
      const key = boardErrorKey(res.error);
      setConfirm(null);
      if (key === "invalid" && staff) {
        // Una membresía pudo desactivarse: se relee la lista y se pide revisar de nuevo.
        const fresh = await getTipContextAction(shiftId);
        if (fresh.ok) {
          applyTipContext(fresh.data);
          setNotice("invalid");
        } else {
          setNotice("readFailed");
        }
        onChanged();
        return;
      }
      setErrorKey(key);
      if (key === "open_orders") {
        const list = await listOpenOrdersAction();
        setOpenOrders(list.ok ? list.data : []);
      }
      if (key === "conflict") onConflict();
      onChanged();
    });
  };

  const preview = confirm ? previewTipShares(confirm.summary.tips_cents, tip.config, tip.members, present) : [];
  const diff = confirm && parsed.ok ? differences(confirm.summary, parsed.counted) : null;
  const diffKeyed = { cash: diff?.cashCents, card: diff?.cardCents, transfer: diff?.transferCents };

  return (
    <section aria-labelledby="shift-close" className={`${card} flex flex-col gap-3`}>
      <h2 id="shift-close" className="text-xl font-semibold">
        {t("closeTitle")}
      </h2>
      <p className="text-sm opacity-80">{t("closeHint")}</p>
      {(tip.config === null || notice === "readFailed") && (
        <p role="alert" className={errorText}>
          {t("tipsUnavailable")}
        </p>
      )}
      {notice === "changed" && (
        <p role="alert" className={errorText}>
          {t("tipsChanged")}
        </p>
      )}
      {notice === "invalid" && (
        <p role="alert" className={errorText}>
          {t("tipsInvalid")}
        </p>
      )}
      {overLimit && (
        <p role="alert" className={errorText}>
          {t("presentTooMany", { max: MAX_TIP_PRESENT })}
        </p>
      )}
      <form onSubmit={review} className="flex flex-col gap-3" noValidate>
        {METHOD_ORDER.map((m) => {
          const bad = invalid.includes(m);
          return (
            <label key={m} className="flex flex-col gap-1 text-sm">
              {t("countedMethod", { method: t(`methods.${m}`) })}
              <input
                className={field}
                inputMode="decimal"
                autoComplete="off"
                value={text[m]}
                required
                aria-invalid={bad}
                onChange={(e) => {
                  setText({ ...text, [m]: e.target.value });
                  setInvalid(invalid.filter((x) => x !== m));
                  edited();
                }}
              />
              {bad && (
                <span role="alert" className={errorText}>
                  {t("countedInvalid", { method: t(`methods.${m}`) })}
                </span>
              )}
            </label>
          );
        })}
        <label className="flex flex-col gap-1 text-sm">
          {t("note")}
          <input
            className={field}
            value={note}
            maxLength={500}
            autoComplete="off"
            aria-invalid={noteBad}
            onChange={(e) => {
              setNote(e.target.value);
              setNoteBad(false);
              edited();
            }}
          />
          {noteBad && (
            <span role="alert" className={errorText}>
              {t("noteInvalid")}
            </span>
          )}
        </label>

        {tip.config && !staff && <p className="text-sm opacity-80">{t("tipsBusiness")}</p>}
        {staff && (
          <fieldset className="flex flex-col gap-2">
            <legend className="font-semibold">{t("presentTitle")}</legend>
            <p className="text-sm opacity-80">{t("presentHint")}</p>
            {proposal?.source === "clock" && <p className="text-sm">{t("clockedHint")}</p>}
            {proposal?.source === "nobody" && (
              <p role="status" className="text-sm font-medium">
                {t("clockedNobody")}
              </p>
            )}
            {proposal?.source === "unread" && (
              <p role="alert" className={errorText}>
                {t("clockedUnavailable")}
              </p>
            )}
            {groups.map((g) => (
              <div key={g.areaId} className="flex flex-col gap-1 rounded-md border border-line p-3">
                <p className="font-medium">{t("tipShareArea", { area: g.areaName, percent: g.shareBps / 100 })}</p>
                {g.members.length === 0 ? (
                  <p className="text-sm opacity-80">{t("presentNone")}</p>
                ) : (
                  g.members.map((m) => (
                    <label key={m.membership_id} className="flex min-h-11 items-center gap-3">
                      <input
                        type="checkbox"
                        className="size-6 shrink-0"
                        checked={present.includes(m.membership_id)}
                        onChange={(e) => {
                          setPresent(togglePresent(present, m.membership_id, e.target.checked));
                          edited();
                        }}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="break-words">{m.name}</span>
                        {unclocked.has(m.membership_id) && (
                          <span className="text-sm opacity-80">{t("clockedMissing")}</span>
                        )}
                      </span>
                    </label>
                  ))
                )}
              </div>
            ))}
          </fieldset>
        )}

        {errorKey && (
          <div role="alert" className={`${errorText} flex flex-col gap-2`}>
            <p>{errorKey === "conflict" ? t("closeConflict") : tErr(errorKey)}</p>
            {errorKey === "open_orders" && (
              <>
                {openOrders.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {openOrders.map((o) => (
                      <li key={o.id}>
                        <Link
                          href={`/caja/cuenta/${encodeURIComponent(o.id)}`}
                          className={`${btn} w-full justify-between gap-3 text-ink`}
                        >
                          <span className="min-w-0 break-words">
                            {o.table_name ?? t("takeoutNumber", { number: o.takeout_number ?? 0 })}
                            {o.customer_name ? ` · ${o.customer_name}` : ""}
                          </span>
                          <span className={`${moneyText} shrink-0`}>{money(o.total_cents)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/caja" className={`${btn} self-start text-ink`}>
                  {t("seeOrders")}
                </Link>
              </>
            )}
          </div>
        )}
        {!confirm && (
          <button type="submit" disabled={pending || tip.config === null} className={btnPrimary}>
            {pending ? t("reloading") : t("review")}
          </button>
        )}
      </form>

      {confirm && parsed.ok && (
        <div className="flex flex-col gap-3" role="group" aria-label={t("confirmTitle")}>
          <h3 className="font-semibold">{t("confirmTitle")}</h3>
          <p className="text-sm">{t("confirmWith")}</p>
          {METHOD_ORDER.map((m) => (
            <div key={m} className="flex flex-col gap-0.5">
              <p className="text-sm opacity-80">
                {t("expectedCounted", {
                  method: t(`methods.${m}`),
                  expected: money(confirm.summary.methods[m].expected_cents),
                  counted: money(
                    m === "cash" ? parsed.counted.cashCents : m === "card" ? parsed.counted.cardCents : parsed.counted.transferCents,
                  ),
                })}
              </p>
              <DifferenceText method={m} cents={diffKeyed[m] ?? 0} locale={locale} />
            </div>
          ))}
          {staff && <p className="text-sm">{t("confirmPresent", { count: validPresent.length })}</p>}
          {staff && preview.length > 0 && (
            <div className="flex flex-col gap-0.5">
              <p className={`${moneyText} text-sm font-medium`}>{t("confirmSplit", { amount: money(confirm.summary.tips_cents) })}</p>
              {preview.map((r) => (
                <p key={r.areaId} className="text-sm break-words">
                  {r.presentCount > 0
                    ? t("confirmSplitArea", {
                        area: r.areaName,
                        percent: r.shareBps / 100,
                        amount: money(r.amountCents),
                        count: r.presentCount,
                      })
                    : t("confirmSplitUnassigned", {
                        area: r.areaName,
                        percent: r.shareBps / 100,
                        amount: money(r.amountCents),
                      })}
                </p>
              ))}
            </div>
          )}
          {staff && absent.length > 0 && (
            <p className="text-sm break-words">{t("confirmAbsent", { names: absent.join(", ") })}</p>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={pending} className={btnPrimary} onClick={doClose}>
              {pending ? t("closing") : t("confirm")}
            </button>
            <button type="button" disabled={pending} className={btn} onClick={() => setConfirm(null)}>
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
