"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { btn, btnPrimary, errorText, field } from "@/app/caja/_components/ui";
import ManagerAuthDialog from "@/components/ManagerAuthDialog";
import { useDialogFocus } from "@/components/useDialogFocus";
import {
  correctionDraftProblem,
  correctionFailurePlan,
  correctionFingerprint,
  correctionScope,
  correctionTargetGone,
  currentMs,
  localInputToIso,
  nextCorrectionRequest,
  receiptMatches,
  type CorrectionReceipt,
  type CorrectionRequestState,
  type DraftProblem,
  type ShownEntry,
} from "@/lib/clock/entries-view";
import { formatClockTime } from "@/lib/clock/pad-state";
import type { AttendanceData, CorrectionKind, StaffRow } from "@/lib/clock/service";
import { localDate, localTime } from "@/lib/clock/time";
import { teamErrorKey } from "@/lib/clock/team-view";
import { createBusyGuard, thrownResult } from "@/lib/orders/account-state";
import type { OrderResult } from "@/lib/orders/errors";
import { newRequestId } from "@/lib/orders/payments";
import { correctEntryAction } from "../../actions";

const MAX_REASON = 200;

export type CorrectionTarget = {
  mode: "add" | "replace" | "void";
  staff: StaffRow;
  /** Checada que se reemplaza o anula; null al agregar. */
  entry: ShownEntry | null;
};

type Note = { kind: "problem"; problem: DraftProblem } | { kind: "error"; key: string } | { kind: "gone" } | null;

/**
 * Agregar, corregir o anular una checada. Lleva motivo (y hora salvo al anular); un gerente o
 * dueño autoriza con su PIN viendo persona, tipo, hora y motivo. El comprobante queda atado a la
 * checada (a la persona al agregar), al tipo, al motivo y al minuto de la hora, y se suelta tras
 * cualquier resultado real. Cada borrador distinto lleva un `requestId` nuevo (huella del
 * cuerpo); un `conflict` abandona el identificador. Si lo que se corregía deja de existir
 * mientras el gerente teclea, el diálogo del PIN se cierra CON AVISO y no reaparece solo.
 */
export default function CorrectionDialog({
  target,
  date,
  data,
  onChanged,
  onClose,
}: {
  target: CorrectionTarget;
  /** Día que se está viendo (fecha por omisión al agregar). */
  date: string;
  data: AttendanceData;
  /** Relee el día; devuelve si pudo. */
  onChanged: () => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useTranslations("equipo.checadas");
  const td = useTranslations("equipo.checadas.dialog");
  const te = useTranslations("equipo.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const dateId = useId();
  const timeId = useId();
  const reasonId = useId();
  const tz = data.timezone;
  const { mode, staff, entry } = target;

  const [kind, setKind] = useState<CorrectionKind>(mode === "void" ? "void" : (entry?.kind as "in" | "out" | undefined) ?? "in");
  const [dateText, setDateText] = useState(entry ? localDate(entry.occurred_at, tz) : date);
  const [timeText, setTimeText] = useState(entry ? localTime(entry.occurred_at, tz) : "");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState<Note>(null);
  const [asking, setAsking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [receipt, setReceipt] = useState<CorrectionReceipt | null>(null);
  const [guard] = useState(createBusyGuard);
  // Identificador del intento: nace con el diálogo; cambia si cambia el borrador o hay `conflict`.
  const requestRef = useRef<CorrectionRequestState>({ requestId: newRequestId(), bodyKey: null });

  const entryId = entry?.id ?? null;
  const atIso = kind === "void" ? null : localInputToIso(dateText, timeText, tz);
  const body = { staffId: staff.id, entryId, kind, atIso: atIso === "" ? null : atIso, reason };
  const scope = correctionScope(body);
  const gone = correctionTargetGone(data, entryId);
  const clock = (iso: string) => `${localDate(iso, tz)} ${formatClockTime(iso, locale, tz)}`;
  const kindName = (k: CorrectionKind) => t(`kind.${k}`);

  // Lo que se corregía ya no existe, o el borrador dejó de ser válido mientras el gerente teclea:
  // el diálogo del PIN se cierra con aviso (no desaparece en silencio ni reaparece solo).
  if (asking && (scope === null || gone) && !submitting) {
    setAsking(false);
    setNote(gone ? { kind: "gone" } : { kind: "problem", problem: kind !== "void" && !atIso ? "time" : "reason" });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !asking) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting, asking]);

  const edit = (apply: () => void) => {
    apply();
    setNote(null);
  };

  const send = async (authorizationId: string) => {
    if (scope === null) return;
    // Doble toque: el segundo llega antes de que React pinte el botón desactivado.
    if (!guard.tryAcquire()) return;
    setSubmitting(true);
    setNote(null);
    try {
      requestRef.current = nextCorrectionRequest(requestRef.current, correctionFingerprint(body), newRequestId);
      let res: OrderResult<unknown>;
      try {
        res = await correctEntryAction({
          staffId: staff.id,
          entryId,
          kind,
          at: body.atIso,
          reason: reason.trim(),
          requestId: requestRef.current.requestId,
          authorizationId,
        });
      } catch {
        res = thrownResult();
      }
      // El comprobante se suelta tras cualquier resultado real: no se sabe si la base lo gastó.
      setReceipt(null);
      if (res.ok) {
        setDone(true);
        await onChanged();
      } else {
        const plan = correctionFailurePlan(res.error);
        if (plan.freshId) requestRef.current = { requestId: newRequestId(), bodyKey: null };
        setNote({ kind: "error", key: res.error });
        if (plan.reload) await onChanged();
      }
    } finally {
      guard.release();
      setSubmitting(false);
    }
  };

  const submit = () => {
    if (submitting || done) return;
    const problem = correctionDraftProblem({
      kind,
      date: dateText,
      time: timeText,
      reason,
      tz,
      nowMs: currentMs(),
      originalIso: mode === "replace" && entry ? entry.occurred_at : null,
    });
    if (problem !== null || scope === null) {
      setNote({ kind: "problem", problem: problem ?? "reason" });
      return;
    }
    if (gone) {
      setNote({ kind: "gone" });
      return;
    }
    if (receiptMatches(receipt, scope) && receipt) {
      void send(receipt.id);
    } else {
      setReceipt(null);
      setAsking(true);
    }
  };

  const title =
    mode === "add"
      ? td("titleAdd", { name: staff.name })
      : mode === "replace"
        ? td("titleReplace", { name: staff.name, kind: kindName(entry?.kind ?? "in").toLowerCase() })
        : td("titleVoid", { name: staff.name, kind: kindName(entry?.kind ?? "in").toLowerCase() });

  const details = (
    <div className="flex min-w-0 flex-col gap-1 break-words">
      <p className="font-medium">{td("detailsStaff", { name: staff.name })}</p>
      <p>{td("detailsKind", { kind: kindName(kind) })}</p>
      {kind === "void" ? <p>{td("detailsVoid")}</p> : atIso && <p>{td("detailsTime", { time: clock(atIso) })}</p>}
      {entry && <p className="opacity-80">{td("detailsEntry", { time: clock(entry.occurred_at) })}</p>}
    </div>
  );

  const noteText =
    note === null
      ? null
      : note.kind === "problem"
        ? td(`problems.${note.problem}`)
        : note.kind === "gone"
          ? td("gone")
          : note.key === "forbidden"
            ? td("forbidden")
            : note.key === "conflict"
              ? `${td("conflictNote")} ${te("conflict")}`
              : note.key === "failed"
                ? `${te("failed")} ${td("failedNote")}`
                : te(teamErrorKey(note.key));

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="correction-title"
        className="flex max-h-[95dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-lg bg-surface p-4 text-ink shadow-lg outline-none sm:rounded-lg"
      >
        <h2 id="correction-title" className="break-words text-xl font-semibold">
          {title}
        </h2>

        {done ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="font-medium">
              {td("done")}
            </p>
            <button type="button" className={btnPrimary} onClick={onClose}>
              {td("close")}
            </button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {entry && <p className="text-sm">{td("original", { time: clock(entry.occurred_at) })}</p>}

            {mode === "add" && (
              <div role="group" aria-label={td("kindLabel")} className="flex flex-col gap-1 text-sm">
                <span>{td("kindLabel")}</span>
                <div className="flex flex-wrap gap-2">
                  {(["in", "out"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={kind === k}
                      disabled={submitting}
                      className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-md border px-3 py-2 text-base disabled:opacity-50 ${kind === k ? "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line"}`}
                      onClick={() => edit(() => setKind(k))}
                    >
                      {kindName(k)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode !== "void" && (
              <div className="flex flex-wrap gap-2">
                <label htmlFor={dateId} className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                  {td("dateLabel")}
                  <input
                    id={dateId}
                    type="date"
                    className={field}
                    value={dateText}
                    disabled={submitting}
                    aria-invalid={note?.kind === "problem" && (note.problem === "time" || note.problem === "range")}
                    onChange={(e) => edit(() => setDateText(e.target.value))}
                  />
                </label>
                <label htmlFor={timeId} className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                  {td("timeLabel")}
                  <input
                    id={timeId}
                    type="time"
                    step={60}
                    className={field}
                    value={timeText}
                    disabled={submitting}
                    aria-invalid={note?.kind === "problem" && (note.problem === "time" || note.problem === "future")}
                    onChange={(e) => edit(() => setTimeText(e.target.value))}
                  />
                </label>
              </div>
            )}

            <label htmlFor={reasonId} className="flex flex-col gap-1 text-sm">
              {td("reasonLabel")}
              <input
                id={reasonId}
                className={field}
                value={reason}
                maxLength={MAX_REASON}
                autoComplete="off"
                disabled={submitting}
                aria-invalid={note?.kind === "problem" && note.problem === "reason"}
                onChange={(e) => edit(() => setReason(e.target.value))}
              />
              <span className="text-xs opacity-70">{td("reasonHint")}</span>
            </label>

            {mode === "void" && <p className="text-sm font-medium">{td("voidWarning")}</p>}
            <p className="text-sm">{td("needsManager")}</p>

            {noteText && (
              <p role="alert" className={errorText}>
                {noteText}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="submit" className={btnPrimary} disabled={submitting}>
                {submitting ? td("submitting") : td("continue")}
              </button>
              <button type="button" className={btn} disabled={submitting} onClick={onClose}>
                {td("cancel")}
              </button>
            </div>
          </form>
        )}
      </div>

      {asking && scope && (
        <ManagerAuthDialog
          // La llave incluye lo que ve el gerente: si cambia algo, el diálogo se rehace.
          key={`${scope.subject}:${scope.version}:${scope.reason}:${scope.amount ?? ""}`}
          permissionKey="clock.correct"
          subjectId={scope.subject}
          subjectVersion={scope.version}
          subjectReason={scope.reason}
          // El minuto Unix no es dinero: viaja a la base para atar el comprobante pero no se muestra.
          subjectAmountCents={scope.amount}
          hideAmount
          details={details}
          onAuthorized={(a) => {
            setAsking(false);
            const granted: CorrectionReceipt = { ...scope, id: a.authorizationId };
            setReceipt(granted);
            void send(granted.id);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>
  );
}
