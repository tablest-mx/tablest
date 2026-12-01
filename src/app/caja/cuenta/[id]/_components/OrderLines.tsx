"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { reasonError } from "@/lib/orders/account-state";
import { orderTotals, sortLineModifiers } from "@/lib/orders/configurator";
import type { RedeemOption } from "@/lib/customers/types";
import type { MenuProduct, OrderDetail, OrderLine } from "@/lib/orders/service";
import { roundBadge, type AccountKitchen } from "@/lib/kitchen/integration";
import { reprintRounds } from "@/lib/print/frame";
import { btn, btnPrimary, btnSquare, card, errorText, field, moneyText } from "../../../_components/ui";
import RoundPrintStatus from "./RoundPrintStatus";
import type { RoundPrintStatus as PrintEntry } from "@/lib/print/stations-service";
import type { ActionHandler, ActionKind } from "./types";

const MAX_QTY = 99;
const MAX_NOTE = 200;
const MAX_REASON = 200;

type Mode = "pending" | "sent" | "void";

/**
 * Líneas de la cuenta: por enviar (se editan y se quitan), enviadas por ronda (se anulan con
 * motivo) y anuladas (tachadas, con su motivo). Los totales que se muestran son los de la base.
 * El estado de cada formulario vive en su fila y se conserva entre recargas (llaves estables).
 */
export default function OrderLines({
  order,
  groupOf,
  productOf,
  kitchen,
  busyKind,
  onUpdate,
  onRemove,
  onVoid,
  onReprint,
  printStatusOf,
  onRetryPrint,
  printBusy,
  redeemOptionOf,
  redeemStamps = 0,
  needsManagerToRedeem = false,
  onRedeem,
}: {
  order: OrderDetail;
  /** Producto del menú vigente por id (para ordenar las opciones de cada línea). */
  productOf: (productId: string) => MenuProduct | undefined;
  /** Nombre del grupo de cada opción (id de la opción -> grupo), del menú vigente. */
  groupOf: ReadonlyMap<string, string>;
  /** Modalidad y estado por ronda de cocina (null si no se pudo leer): solo en modalidad tablet se muestra el estado. */
  kitchen: AccountKitchen | null;
  /** Acción en curso (null si ninguna): cada botón solo muestra su "…ando" si es la suya. */
  busyKind: ActionKind | null;
  onUpdate: ActionHandler<[line: OrderLine, qty: number, note: string]>;
  onRemove: ActionHandler<[line: OrderLine]>;
  onVoid: ActionHandler<[line: OrderLine, reason: string]>;
  /** Pide a la estación que vuelva a imprimir la comanda de una ronda (no cambia la cuenta). */
  onReprint: (round: number) => void;
  /** Estado de impresión de la ronda (null si no hay trabajo o fue a la pantalla de cocina). */
  printStatusOf: (round: number) => PrintEntry | null;
  onRetryPrint: (jobId: string) => void;
  printBusy: boolean;
  /** Opción de canje de cada línea (de `loyalty_order_state`); null o sin la prop: no se ofrece. */
  redeemOptionOf?: (lineId: string) => RedeemOption | null;
  /** Sellos que cuesta un premio (se muestran al confirmar). */
  redeemStamps?: number;
  /** Quien opera no tiene `reward.redeem`: se pide motivo y un gerente autoriza con su PIN. */
  needsManagerToRedeem?: boolean;
  /** Canjea una pieza gratis de la línea (motivo vacío si no se pidió); true si se hizo o se pidió al gerente. */
  onRedeem?: ActionHandler<[line: OrderLine, option: RedeemOption, reason: string]>;
}) {
  const t = useTranslations("caja.account.lines");
  const tPrint = useTranslations("print");
  const locale = useLocale() === "en" ? "en" : "es";
  const open = order.status === "open";

  const pending = order.lines.filter((l) => l.status === "active" && l.sent_at === null);
  const sent = order.lines.filter((l) => l.status === "active" && l.sent_at !== null);
  const voided = order.lines.filter((l) => l.status === "void");
  const rounds = [...new Set(sent.map((l) => l.round ?? 0))].sort((a, b) => a - b);
  const pendingTotal = orderTotals(pending).totalCents;
  // Solo rondas con líneas activas tienen comanda que reimprimir.
  const reprintable = reprintRounds(order.lines);

  const row = (line: OrderLine, mode: Mode) => (
    <LineRow
      key={line.id}
      line={line}
      groupOf={groupOf}
      productOf={productOf}
      mode={mode}
      editable={open}
      busyKind={busyKind}
      onUpdate={onUpdate}
      onRemove={onRemove}
      onVoid={onVoid}
      redeemOption={open && mode !== "void" && onRedeem ? (redeemOptionOf?.(line.id) ?? null) : null}
      redeemStamps={redeemStamps}
      needsManagerToRedeem={needsManagerToRedeem}
      onRedeem={onRedeem}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      {order.lines.length === 0 && <p className="text-sm text-ink-2">{t("empty")}</p>}

      {pending.length > 0 && (
        <section aria-labelledby="lines-pending" className="flex flex-col gap-2">
          <h3 id="lines-pending" className="flex flex-wrap items-baseline justify-between gap-2 font-semibold">
            <span>{t("pending")}</span>
            <span className={`${moneyText} text-sm font-normal`}>
              {t("pendingSubtotal", { amount: formatCents(pendingTotal, locale) })}
            </span>
          </h3>
          <ul className="flex flex-col gap-2">{pending.map((l) => row(l, "pending"))}</ul>
        </section>
      )}

      {rounds.map((round) => (
        <section key={`round-${round}`} aria-label={t("round", { round })} className="flex flex-col gap-2">
          <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold">
            <span>
              {t("sent")} · {t("round", { round })}
            </span>
            <RoundBadge status={roundBadge(kitchen, round)} />
            {(() => {
              const entry = printStatusOf(round);
              return entry ? <RoundPrintStatus entry={entry} onRetry={onRetryPrint} busy={printBusy} /> : null;
            })()}
          </h3>
          {reprintable.includes(round) && (
            <div>
              <button
                type="button"
                className={btn}
                aria-label={tPrint("reprintComandaLabel", { round })}
                onClick={() => onReprint(round)}
              >
                {tPrint("reprintComanda")}
              </button>
            </div>
          )}
          <ul className="flex flex-col gap-2">
            {sent.filter((l) => (l.round ?? 0) === round).map((l) => row(l, "sent"))}
          </ul>
        </section>
      ))}

      {voided.length > 0 && (
        <section aria-labelledby="lines-voided" className="flex flex-col gap-2">
          <h3 id="lines-voided" className="font-semibold">
            {t("voided")}
          </h3>
          <ul className="flex flex-col gap-2">{voided.map((l) => row(l, "void"))}</ul>
        </section>
      )}

      <dl className="flex flex-col gap-1 border-t border-line pt-3 text-sm">
        {order.discount_cents > 0 && (
          <>
            <div className="flex justify-between gap-3">
              <dt>{t("gross")}</dt>
              <dd className={moneyText}>{formatCents(order.gross_cents, locale)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t("discounts")}</dt>
              <dd className={moneyText} data-testid="order-discount">−{formatCents(order.discount_cents, locale)}</dd>
            </div>
          </>
        )}
        <div className="flex justify-between gap-3">
          <dt>{t("subtotal")}</dt>
          <dd className={moneyText}>{formatCents(order.subtotal_cents, locale)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt>{t("tax")}</dt>
          <dd className={moneyText}>{formatCents(order.tax_cents, locale)}</dd>
        </div>
        <div className="flex justify-between gap-3 text-2xl font-semibold">
          <dt>{t("total")}</dt>
          <dd className={moneyText} data-testid="order-total">{formatCents(order.total_cents, locale)}</dd>
        </div>
      </dl>
    </div>
  );
}

const BADGE_STYLE = {
  new: "border-line bg-surface text-ink",
  preparing: "border-warn bg-due-bg text-warn-ink",
  ready: "border-accent bg-success-bg text-accent",
} as const;

/**
 * Estado de cocina de una ronda: siempre con texto (no solo color) y con un prefijo para lectores
 * de pantalla ("Estado en cocina: Lista"). Sin estado (modalidad impresora), no pinta nada.
 */
function RoundBadge({ status }: { status: keyof typeof BADGE_STYLE | null }) {
  const t = useTranslations("caja.account.lines");
  if (!status) return null;
  return (
    <span className={`rounded-full border px-3 py-1 text-sm font-semibold ${BADGE_STYLE[status]}`} data-round-status={status}>
      <span className="sr-only">{t("roundStatusPrefix")} </span>
      {t(`roundStatus.${status}`)}
    </span>
  );
}

function LineRow({
  line,
  groupOf,
  productOf,
  mode,
  editable,
  busyKind,
  onUpdate,
  onRemove,
  onVoid,
  redeemOption,
  redeemStamps,
  needsManagerToRedeem,
  onRedeem,
}: {
  line: OrderLine;
  groupOf: ReadonlyMap<string, string>;
  productOf: (productId: string) => MenuProduct | undefined;
  mode: Mode;
  editable: boolean;
  busyKind: ActionKind | null;
  onUpdate: ActionHandler<[line: OrderLine, qty: number, note: string]>;
  onRemove: ActionHandler<[line: OrderLine]>;
  onVoid: ActionHandler<[line: OrderLine, reason: string]>;
  redeemOption: RedeemOption | null;
  redeemStamps: number;
  needsManagerToRedeem: boolean;
  onRedeem?: ActionHandler<[line: OrderLine, option: RedeemOption, reason: string]>;
}) {
  const t = useTranslations("caja.account.lines");
  const locale = useLocale() === "en" ? "en" : "es";
  const busy = busyKind !== null;
  const reasonId = useId();
  const [editing, setEditing] = useState(false);
  const [qty, setQty] = useState(line.qty);
  const [note, setNote] = useState(line.note ?? "");
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [needsReason, setNeedsReason] = useState(false);
  const redeemReasonId = useId();
  const [redeeming, setRedeeming] = useState(false);
  const [redeemReason, setRedeemReason] = useState("");
  const [redeemIssue, setRedeemIssue] = useState<"empty" | "control" | null>(null);

  // "Guisado · Verde: Quesillo": el grupo distingue dos opciones con el mismo nombre y sección.
  // La línea guarda solo la opción y su sección; el grupo sale del menú vigente (sin él, se omite).
  const optionText = (m: OrderLine["modifiers"][number]) => {
    const option = m.section_name_snapshot ? `${m.section_name_snapshot}: ${m.name_snapshot}` : m.name_snapshot;
    const group = groupOf.get(m.modifier_id);
    return group ? t("optionInGroup", { group, option }) : option;
  };

  const struck = mode === "void" ? "line-through opacity-70" : "";
  const name = line.name_snapshot;

  return (
    <li className={`${card} flex flex-col gap-2 ${mode === "pending" ? "border border-dashed border-ink-3" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`break-words font-medium ${struck}`}>
            {t("qtyName", { qty: line.qty, name })}
          </p>
          {line.modifiers.length > 0 && (
            <ul className={`text-sm text-ink-2 ${struck}`}>
              {sortLineModifiers(line.modifiers, productOf(line.product_id)).map((m) => (
                <li key={m.id} className="break-words">
                  {optionText(m)}
                </li>
              ))}
            </ul>
          )}
          {line.note && <p className={`break-words text-sm italic ${struck}`}>{t("note", { note: line.note })}</p>}
        </div>
        <p className={`${moneyText} shrink-0 font-semibold ${struck}`}>{formatCents(line.line_total_cents, locale)}</p>
      </div>

      {mode === "void" && (
        <p className="text-sm">
          <span className="font-semibold">{t("voidedLabel")}</span>
          {line.void_reason ? ` · ${t("voidReason", { reason: line.void_reason })}` : ""}
        </p>
      )}

      {mode === "pending" && editable && !editing && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={btn}
            disabled={busy}
            aria-label={t("editLabel", { name })}
            onClick={() => {
              setQty(line.qty);
              setNote(line.note ?? "");
              setEditing(true);
            }}
          >
            {t("edit")}
          </button>
          <button
            type="button"
            className={btn}
            disabled={busy}
            aria-label={t("removeLabel", { name })}
            onClick={() => void onRemove(line)}
          >
            {t("remove")}
          </button>
        </div>
      )}

      {mode === "pending" && editable && editing && (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await onUpdate(line, qty, note)) setEditing(false);
          }}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={btnSquare}
              disabled={qty <= 1}
              aria-label={t("decrease")}
              onClick={() => setQty((q) => Math.max(1, q - 1))}
            >
              −
            </button>
            <output aria-live="polite" className="min-w-8 text-center text-lg font-semibold">
              {qty}
            </output>
            <button
              type="button"
              className={btnSquare}
              disabled={qty >= MAX_QTY}
              aria-label={t("increase")}
              onClick={() => setQty((q) => Math.min(MAX_QTY, q + 1))}
            >
              +
            </button>
          </div>
          <input
            className={field}
            value={note}
            maxLength={MAX_NOTE}
            autoComplete="off"
            aria-label={t("noteLabel")}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busyKind === "update" ? t("saving") : t("save")}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => setEditing(false)}>
              {t("cancel")}
            </button>
          </div>
        </form>
      )}

      {mode === "sent" && editable && !voiding && (
        <div>
          <button
            type="button"
            className={btn}
            disabled={busy}
            aria-label={t("voidLabel", { name })}
            onClick={() => setVoiding(true)}
          >
            {t("void")}
          </button>
        </div>
      )}

      {mode === "sent" && editable && voiding && (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = reason.trim();
            if (!r) {
              setNeedsReason(true);
              return;
            }
            setNeedsReason(false);
            if (await onVoid(line, r)) {
              setVoiding(false);
              setReason("");
            }
          }}
        >
          <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
            {t("voidReasonLabel")}
            <input
              id={reasonId}
              className={field}
              value={reason}
              maxLength={MAX_REASON}
              autoComplete="off"
              autoFocus
              aria-invalid={needsReason}
              onChange={(e) => {
                setReason(e.target.value);
                setNeedsReason(false);
              }}
            />
          </label>
          {needsReason && (
            <p role="alert" className={errorText}>
              {t("needsReason")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busyKind === "void" ? t("voiding") : t("voidConfirm")}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => setVoiding(false)}>
              {t("cancel")}
            </button>
          </div>
        </form>
      )}

      {redeemOption && onRedeem && !redeeming && !editing && !voiding && (
        <div>
          <button
            type="button"
            className={`${btn} flex-wrap gap-x-2`}
            disabled={busy}
            aria-label={t("redeemLabel", { name, amount: formatCents(redeemOption.amountCents, locale) })}
            onClick={() => {
              setRedeemReason("");
              setRedeemIssue(null);
              setRedeeming(true);
            }}
          >
            <span>{t("redeem")}</span>
            <span className={moneyText}>{t("redeemFree", { amount: formatCents(redeemOption.amountCents, locale) })}</span>
          </button>
        </div>
      )}

      {redeemOption && onRedeem && redeeming && (
        <form
          className="flex flex-col gap-3 rounded-xl border border-accent p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            let r = "";
            if (needsManagerToRedeem) {
              r = redeemReason.trim();
              const issue = reasonError(r);
              if (issue) {
                setRedeemIssue(issue);
                return;
              }
            }
            setRedeemIssue(null);
            if (await onRedeem(line, redeemOption, r)) {
              setRedeeming(false);
              setRedeemReason("");
            }
          }}
        >
          <p className="break-words font-medium">{t("redeemConfirm", { name, stamps: redeemStamps })}</p>
          <p className={`${moneyText} text-sm`}>
            {t("redeemFree", { amount: formatCents(redeemOption.amountCents, locale) })}
          </p>
          {needsManagerToRedeem && (
            <>
              <label htmlFor={redeemReasonId} className="flex flex-col gap-1 text-sm">
                {t("redeemReasonLabel")}
                <input
                  id={redeemReasonId}
                  className={field}
                  value={redeemReason}
                  maxLength={MAX_REASON}
                  autoComplete="off"
                  autoFocus
                  aria-invalid={redeemIssue !== null}
                  onChange={(e) => {
                    setRedeemReason(e.target.value);
                    setRedeemIssue(null);
                  }}
                />
              </label>
              <p className="text-sm text-ink-2">{t("redeemNeedsManager")}</p>
            </>
          )}
          {redeemIssue && (
            <p role="alert" className={errorText}>
              {redeemIssue === "control" ? t("reasonControl") : t("needsReason")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busyKind === "reward" ? t("redeeming") : needsManagerToRedeem ? t("redeemAskManager") : t("redeemDo")}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => setRedeeming(false)}>
              {t("cancel")}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
