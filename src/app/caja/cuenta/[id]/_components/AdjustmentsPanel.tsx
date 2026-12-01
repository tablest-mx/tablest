"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import {
  discountBase,
  manualDiscount,
  reasonError,
  visiblePromotions,
  visibleRewards,
} from "@/lib/orders/account-state";
import type { OrderAdjustment, OrderDetail } from "@/lib/orders/service";
import { bpsToPercent } from "@/lib/orders/tips";
import { btn, btnPrimary, card, errorText, field } from "../../../_components/ui";
import type { ActionHandler, ActionKind } from "./types";

const MAX_REASON = 200;

/**
 * Promociones aplicadas (un renglón cada una, también las que quedaron en $0.00) y descuento
 * manual de la cuenta. Las promociones se identifican por `promotion_id`: los `id` de las filas
 * cambian en cada recálculo, así que la clave de cada renglón (y el estado de su formulario) no
 * se pierde cuando la cuenta se vuelve a leer. El importe que se ve es el de la base.
 */
export default function AdjustmentsPanel({
  order,
  busyKind,
  canRemovePromotion,
  onRemovePromotion,
  onOpenDiscount,
  onRemoveDiscount,
  onRemoveReward,
}: {
  order: OrderDetail;
  busyKind: ActionKind | null;
  /** Quien opera tiene `promotion.remove`; si no, un gerente autoriza con su PIN. */
  canRemovePromotion: boolean;
  onRemovePromotion: ActionHandler<[promotionId: string, reason: string]>;
  onOpenDiscount: () => void;
  onRemoveDiscount: ActionHandler<[]>;
  /** Quitar un canje de recompensa; sin esta prop no se ofrece el botón. */
  onRemoveReward?: ActionHandler<[rewardId: string]>;
}) {
  const t = useTranslations("caja.account.adjustments");
  const locale = useLocale() === "en" ? "en" : "es";
  const open = order.status === "open";
  const busy = busyKind !== null;
  const promotions = visiblePromotions(order);
  const rewards = visibleRewards(order);
  const manual = manualDiscount(order);

  if (!open && promotions.length === 0 && rewards.length === 0 && !manual) return null;

  return (
    <section aria-labelledby="account-adjustments" className={`${card} flex flex-col gap-3`}>
      <h3 id="account-adjustments" className="font-semibold">
        {t("title")}
      </h3>

      {promotions.length === 0 && rewards.length === 0 && !manual && (
        <p className="text-sm text-ink-2">{t("none")}</p>
      )}

      {promotions.length > 0 && (
        <ul className="flex flex-col gap-2">
          {promotions.map((p) => (
            <PromotionRow
              key={p.promotion_id}
              promotion={p}
              editable={open}
              busyKind={busyKind}
              canRemove={canRemovePromotion}
              onRemove={onRemovePromotion}
            />
          ))}
        </ul>
      )}

      {rewards.length > 0 && (
        <ul className="flex flex-col gap-2">
          {rewards.map((r) => (
            <li key={r.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 break-words font-medium">{t("reward", { name: r.name ?? "" })}</p>
                {r.amount_cents > 0 && (
                  <p className="font-medium">{t("rewardAmount", { amount: formatCents(r.amount_cents, locale) })}</p>
                )}
                {open && onRemoveReward && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void onRemoveReward(r.id)}
                  >
                    {busyKind === "unreward" ? t("removingReward") : t("removeReward")}
                  </button>
                )}
              </div>
              {r.amount_cents === 0 && <p className="text-sm text-ink-2">{t("rewardNoEffect")}</p>}
            </li>
          ))}
        </ul>
      )}

      {manual && (
        <div className="flex flex-col gap-1 border-t border-line pt-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="min-w-0 break-words font-medium">
              {manual.percent_bps !== null
                ? t("manualPercent", { percent: bpsToPercent(manual.percent_bps) })
                : t("manualAmount")}
            </p>
            <p className="font-medium">−{formatCents(manual.amount_cents, locale)}</p>
          </div>
          {manual.reason && (
            <p className="break-words text-sm text-ink-2">{t("manualReason", { reason: manual.reason })}</p>
          )}
        </div>
      )}

      {open && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={btn}
            disabled={busy || discountBase(order) < 1}
            onClick={onOpenDiscount}
          >
            {manual ? t("changeDiscount") : t("addDiscount")}
          </button>
          {manual && (
            <button type="button" className={btn} disabled={busy} onClick={() => void onRemoveDiscount()}>
              {busyKind === "undiscount" ? t("removingDiscount") : t("removeDiscount")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function PromotionRow({
  promotion,
  editable,
  busyKind,
  canRemove,
  onRemove,
}: {
  promotion: OrderAdjustment;
  editable: boolean;
  busyKind: ActionKind | null;
  canRemove: boolean;
  onRemove: ActionHandler<[promotionId: string, reason: string]>;
}) {
  const t = useTranslations("caja.account.adjustments");
  const tl = useTranslations("caja.account.lines");
  const locale = useLocale() === "en" ? "en" : "es";
  const reasonId = useId();
  const busy = busyKind !== null;
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonIssue, setReasonIssue] = useState<"empty" | "control" | null>(null);
  const name = promotion.name ?? t("promotion");

  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 break-words font-medium">{name}</p>
        <p className="font-medium">{t("promotionAmount", { amount: formatCents(promotion.amount_cents, locale) })}</p>
        {editable && !removing && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            aria-label={t("removePromotionLabel", { name })}
            onClick={() => setRemoving(true)}
          >
            {t("removePromotion")}
          </button>
        )}
      </div>
      {editable && removing && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = reason.trim();
            const issue = reasonError(r);
            if (issue) {
              setReasonIssue(issue);
              return;
            }
            setReasonIssue(null);
            if (await onRemove(promotion.promotion_id ?? "", r)) {
              setRemoving(false);
              setReason("");
            }
          }}
        >
          <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
            {t("removeReason")}
            <input
              id={reasonId}
              className={field}
              value={reason}
              maxLength={MAX_REASON}
              autoComplete="off"
              autoFocus
              aria-invalid={reasonIssue !== null}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonIssue(null);
              }}
            />
          </label>
          {!canRemove && <p className="text-sm text-ink-2">{t("needsManagerPromotion")}</p>}
          {reasonIssue && (
            <p role="alert" className={errorText}>
              {reasonIssue === "control" ? tl("reasonControl") : tl("needsReason")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busyKind === "unpromo" ? t("removing") : t("removeConfirm")}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => setRemoving(false)}>
              {t("cancel")}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
