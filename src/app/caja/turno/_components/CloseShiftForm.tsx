"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatCents } from "@/lib/catalog/money";
import { boardErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import type { OpenOrderRow, ShiftClosed, ShiftSummary } from "@/lib/orders/service";
import {
  METHOD_ORDER,
  countedAmounts,
  defaultPresent,
  differences,
  presentGroups,
  togglePresent,
  type CountedText,
} from "@/lib/orders/shift-view";
import type { TipConfig, TipMember } from "@/lib/orders/tips";
import { closeShiftAction, listOpenOrdersAction } from "../../orders-actions";
import { getShiftSummaryAction } from "../../checkout-actions";
import { btn, btnPrimary, errorText, field, card } from "../../_components/ui";
import { DifferenceText } from "./ShiftSummaryView";

type Locale = "es" | "en";
type Confirm = { summary: ShiftSummary };

/**
 * Corte de caja: lo contado en efectivo, terminal y transferencia, quién estuvo presente (solo
 * en modo `staff`) y una confirmación con la diferencia de cada forma de pago calculada con una
 * lectura fresca. El corte no se envía con importes inválidos; la base decide todo lo demás.
 */
export default function CloseShiftForm({
  shiftId,
  tipConfig,
  members,
  locale,
  onSummary,
  onClosed,
  onConflict,
  onChanged,
}: {
  shiftId: string;
  tipConfig: TipConfig | null;
  members: TipMember[];
  locale: Locale;
  onSummary: (s: ShiftSummary) => void;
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
  const [present, setPresent] = useState<string[]>(() =>
    tipConfig ? defaultPresent(tipConfig, members) : [],
  );
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [errorKey, setErrorKey] = useState<OrderErrorKey | null>(null);
  const [openOrders, setOpenOrders] = useState<OpenOrderRow[]>([]);
  const money = (c: number) => formatCents(c, locale);

  const staff = tipConfig?.mode === "staff";
  const groups = tipConfig ? presentGroups(tipConfig, members) : [];
  const parsed = countedAmounts(text);
  // Solo cuentan los marcados que siguen en un área activa.
  const validPresent = staff
    ? present.filter((id) => groups.some((g) => g.members.some((m) => m.membership_id === id)))
    : [];

  const edited = () => {
    setConfirm(null);
    setErrorKey(null);
  };

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorKey(null);
    if (!parsed.ok) {
      setInvalid(parsed.invalid);
      setConfirm(null);
      return;
    }
    setInvalid([]);
    startTransition(async () => {
      const res = await getShiftSummaryAction(shiftId);
      if (!res.ok) {
        setErrorKey(boardErrorKey(res.error));
        setConfirm(null);
        return;
      }
      onSummary(res.data);
      setConfirm({ summary: res.data });
    });
  };

  const doClose = () => {
    const amounts = countedAmounts(text);
    if (!amounts.ok) {
      setInvalid(amounts.invalid);
      setConfirm(null);
      return;
    }
    const tipMembers = validPresent;
    setErrorKey(null);
    startTransition(async () => {
      const res = await closeShiftAction({ shiftId, counted: amounts.counted, note, tipMembers });
      if (res.ok) {
        onClosed(res.data);
        return;
      }
      const key = boardErrorKey(res.error);
      setConfirm(null);
      setErrorKey(key);
      if (key === "open_orders") {
        const list = await listOpenOrdersAction();
        setOpenOrders(list.ok ? list.data : []);
      }
      if (key === "conflict") onConflict();
      onChanged();
    });
  };

  const diff = confirm && parsed.ok ? differences(confirm.summary, parsed.counted) : null;
  const diffKeyed = { cash: diff?.cashCents, card: diff?.cardCents, transfer: diff?.transferCents };

  return (
    <section aria-labelledby="shift-close" className={`${card} flex flex-col gap-3`}>
      <h2 id="shift-close" className="text-xl font-semibold">
        {t("closeTitle")}
      </h2>
      <p className="text-sm opacity-80">{t("closeHint")}</p>
      {tipConfig === null && (
        <p role="alert" className={errorText}>
          {t("tipsUnavailable")}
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
            onChange={(e) => {
              setNote(e.target.value);
              edited();
            }}
          />
        </label>

        {tipConfig && !staff && <p className="text-sm opacity-80">{t("tipsBusiness")}</p>}
        {staff && (
          <fieldset className="flex flex-col gap-2">
            <legend className="font-semibold">{t("presentTitle")}</legend>
            <p className="text-sm opacity-80">{t("presentHint")}</p>
            {groups.map((g) => (
              <div key={g.areaId} className="flex flex-col gap-1 rounded-md border border-foreground/30 p-3">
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
                      <span className="min-w-0 break-words">{m.name}</span>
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
                          className={`${btn} w-full justify-between gap-3 text-foreground`}
                        >
                          <span className="min-w-0 break-words">
                            {o.table_name ?? t("takeoutNumber", { number: o.takeout_number ?? 0 })}
                            {o.customer_name ? ` · ${o.customer_name}` : ""}
                          </span>
                          <span className="shrink-0">{money(o.total_cents)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/caja" className={`${btn} self-start text-foreground`}>
                  {t("seeOrders")}
                </Link>
              </>
            )}
          </div>
        )}
        {!confirm && (
          <button type="submit" disabled={pending || tipConfig === null} className={btnPrimary}>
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
