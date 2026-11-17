"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { btnPrimary, card, errorText, field } from "@/app/caja/_components/ui";
import type { AttendanceSettings } from "@/lib/clock/attendance";
import { NUMERIC_RULES, rulesFromDraft, rulesToDraft, type NumericRule, type RulesDraft } from "@/lib/clock/schedule-view";
import { setAttendanceSettingsAction } from "../../actions";

type Status = { kind: "ok" | "error"; text: string } | null;

/**
 * Reglas de asistencia de la sucursal (tolerancia, límites de horas, inicio de semana). Muestra los
 * valores actuales; guardar manda las siete reglas. El inicio de semana no cambia si la sucursal
 * ya tiene semanas de horario: la base responde `conflict` y aquí se explica y se restaura.
 */
export default function RulesForm({
  settings,
  canEdit,
  onSaved,
  onAttempt,
}: {
  settings: AttendanceSettings;
  canEdit: boolean;
  onSaved: (s: AttendanceSettings) => void;
  /** Se avisa al intentar guardar, para que la cuadrícula quite su aviso anterior. */
  onAttempt?: () => void;
}) {
  const t = useTranslations("equipo.horarios.rules");
  const te = useTranslations("equipo.errors");
  const uid = useId();
  const [draft, setDraft] = useState<RulesDraft>(() => rulesToDraft(settings));
  const [bad, setBad] = useState<NumericRule[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const set = <K extends keyof RulesDraft>(k: K, v: RulesDraft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setStatus(null);
  };

  const save = async () => {
    if (busy) return;
    onAttempt?.();
    const { settings: next, errors } = rulesFromDraft(draft);
    setBad(errors);
    if (!next) {
      setStatus({ kind: "error", text: t("invalid") });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const r = await setAttendanceSettingsAction(next);
      if (r.ok) {
        setStatus({ kind: "ok", text: t("saved") });
        onSaved(r.data);
      } else if (r.error === "conflict" && next.week_starts_on !== settings.week_starts_on) {
        // La sucursal ya tiene semanas: el inicio de semana vuelve a su valor para poder guardar lo demás.
        setDraft((d) => ({ ...d, week_starts_on: String(settings.week_starts_on) }));
        setStatus({ kind: "error", text: t("weekLocked") });
      } else if (r.error === "forbidden") {
        setStatus({ kind: "error", text: t("forbidden") });
      } else if (r.error === "invalid" || r.error === "failed") {
        setStatus({ kind: "error", text: r.error === "invalid" ? t("invalid") : t("failed") });
      } else {
        setStatus({ kind: "error", text: te(r.error === "stale" || r.error === "conflict" ? r.error : "failed") });
      }
    } catch {
      setStatus({ kind: "error", text: t("failed") });
    }
    setBusy(false);
  };

  return (
    <form
      className={`${card} flex min-w-0 flex-col gap-4`}
      aria-labelledby={`${uid}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${uid}-title`} className="text-lg font-medium">
          {t("title")}
        </h3>
        <p className="text-sm text-ink-2">{t("hint")}</p>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        {NUMERIC_RULES.map((k) => {
          const id = `${uid}-${k}`;
          const invalid = bad.includes(k);
          return (
            <div key={k} className="flex min-w-0 flex-col gap-1">
              <label htmlFor={id} className="text-sm font-medium">
                {t(`fields.${k}.label`)}
              </label>
              {k === "week_starts_on" ? (
                <select
                  id={id}
                  className={field}
                  value={draft.week_starts_on}
                  disabled={!canEdit || busy}
                  aria-describedby={`${id}-hint`}
                  onChange={(e) => set("week_starts_on", e.target.value)}
                >
                  {(["1", "2", "3", "4", "5", "6", "7"] as const).map((d) => (
                    <option key={d} value={d}>
                      {t(`weekDays.${d}`)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  className={field}
                  value={draft[k]}
                  disabled={!canEdit || busy}
                  aria-invalid={invalid ? true : undefined}
                  aria-describedby={`${id}-hint`}
                  onChange={(e) => set(k, e.target.value)}
                />
              )}
              <p id={`${id}-hint`} className={`text-xs ${invalid ? errorText : "text-ink-2"}`}>
                {t(`fields.${k}.hint`)}
              </p>
            </div>
          );
        })}
      </div>

      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          className="size-6 shrink-0"
          checked={draft.overtime_outside_shift}
          disabled={!canEdit || busy}
          onChange={(e) => set("overtime_outside_shift", e.target.checked)}
        />
        <span className="min-w-0">{t("overtime")}</span>
      </label>

      <p className="text-sm font-medium">{t("accountantNote")}</p>

      {status && (
        <p
          role={status.kind === "error" ? "alert" : "status"}
          className={status.kind === "error" ? errorText : "text-sm font-medium"}
        >
          {status.text}
        </p>
      )}

      {canEdit && (
        <div>
          <button type="submit" className={btnPrimary} disabled={busy}>
            {busy ? t("saving") : t("save")}
          </button>
        </div>
      )}
    </form>
  );
}
