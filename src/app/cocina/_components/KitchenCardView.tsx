"use client";

import { useLocale, useTranslations } from "next-intl";
import { elapsedMinutes, nextAction, undoAction, urgency, type KitchenCard } from "@/lib/kitchen/board";
import { elapsedParts, urgencyStyle } from "@/lib/kitchen/view";

// Botones de cocina: más grandes que los de la caja (64 y 48 px) para tocarlos con las manos ocupadas.
const bigBtn =
  "inline-flex min-h-16 w-full items-center justify-center rounded-xl bg-accent px-4 py-3 text-xl font-semibold text-on-accent disabled:opacity-50";
const undoBtn =
  "inline-flex min-h-12 w-full items-center justify-center rounded-lg border border-line bg-surface px-4 py-2 text-base font-semibold text-ink disabled:opacity-50";

const clock = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/**
 * Tarjeta de una ronda enviada a cocina. `now` (hora del servidor, ms) es `null` antes de montar:
 * el tiempo transcurrido depende del reloj y no se pinta en el servidor. El estado y la urgencia
 * siempre llevan texto, no solo color. Sin precios.
 */
export default function KitchenCardView({
  card,
  now,
  busy,
  onChange,
}: {
  card: KitchenCard;
  now: number | null;
  busy: boolean;
  onChange: (card: KitchenCard, to: "new" | "preparing" | "ready") => void;
}) {
  const t = useTranslations("cocina");
  const locale = useLocale() === "en" ? "en" : "es";
  const action = nextAction(card.status);
  const undo = undoAction(card.status);
  const minutes = now === null ? null : elapsedMinutes(card.sentAt, now);
  const level = minutes === null ? "normal" : urgency(minutes);
  const style = urgencyStyle(level);
  const parts = elapsedParts(minutes ?? 0);

  if (card.status === "ready") {
    // Franja de entregadas: compacta, solo con Deshacer.
    return (
      <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface-2 p-4">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="min-w-0 break-words text-xl font-semibold">{card.label}</h3>
          <p className="tnum text-base text-ink-2">
            {t("card.status.ready")}
            {now !== null && card.readyAt ? ` · ${clock(card.readyAt, locale)}` : ""}
          </p>
        </div>
        {undo && (
          <button
            type="button"
            className={undoBtn}
            disabled={busy}
            aria-label={t("actions.undoLabel", { label: card.label })}
            onClick={() => onChange(card, undo.to)}
          >
            {t(`actions.${undo.labelKey}`)}
          </button>
        )}
      </li>
    );
  }

  return (
    <li className={`flex min-w-0 flex-col gap-3 rounded-xl bg-surface-2 p-4 ${style.card}`}>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="min-w-0 break-words text-2xl font-semibold">{card.label}</h3>
          <p className="text-base font-semibold text-ink">
            {card.status === "preparing" ? t("card.status.preparing") : t("card.status.new")}
            {card.round > 1 ? ` · ${t("card.round", { round: card.round })}` : ""}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className={`tnum rounded-full px-3 py-1 text-base font-semibold ${style.pill}`}>
            {minutes === null
              ? "—"
              : parts.hours > 0
                ? t("card.elapsedHours", { hours: parts.hours, minutes: parts.minutes })
                : t("card.elapsed", { minutes: parts.minutes })}
            {minutes !== null && ` · ${t(`card.urgency.${style.labelKey}`)}`}
          </p>
          {now !== null && (
            <p className="tnum text-sm text-ink-2">{t("card.sentAt", { time: clock(card.sentAt, locale) })}</p>
          )}
        </div>
      </div>

      <ul className="flex min-w-0 flex-col gap-2">
        {card.lines.map((line, i) => (
          <li key={i} className="min-w-0 border-t border-line pt-2 first:border-t-0 first:pt-0">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <p className={`min-w-0 break-words text-xl font-semibold ${line.voided ? "line-through" : ""}`}>
                {t("card.qtyName", { qty: line.qty, name: line.name })}
              </p>
              {/* El tachado no basta: la palabra "Anulada" va aparte (sin tachar). */}
              {line.voided && <span className="text-sm font-semibold text-danger">{t("card.voided")}</span>}
            </div>
            {line.options.length > 0 && (
              <ul className={`text-base text-ink-2 ${line.voided ? "line-through" : ""}`}>
                {line.options.map((o, j) => (
                  <li key={j} className="break-words">
                    {o}
                  </li>
                ))}
              </ul>
            )}
            {line.note && (
              <p className={`break-words text-base font-medium italic ${line.voided ? "line-through" : ""}`}>
                {t("card.note", { note: line.note })}
              </p>
            )}
          </li>
        ))}
      </ul>

      <div className="mt-auto flex min-w-0 flex-col gap-2">
        {action && (
          <button
            type="button"
            className={bigBtn}
            disabled={busy}
            aria-label={t(`actions.${action.labelKey}Label`, { label: card.label })}
            onClick={() => onChange(card, action.to)}
          >
            {t(`actions.${action.labelKey}`)}
          </button>
        )}
        {undo && (
          <button
            type="button"
            className={undoBtn}
            disabled={busy}
            aria-label={t("actions.undoLabel", { label: card.label })}
            onClick={() => onChange(card, undo.to)}
          >
            {t(`actions.${undo.labelKey}`)}
          </button>
        )}
      </div>
    </li>
  );
}
