"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import type { OrderErrorKey } from "@/lib/orders/errors";
import {
  activeShareTotal,
  bpsToPercent,
  draftToInputs,
  MAX_TIP_AREA_NAME,
  MAX_TIP_AREAS,
  moveItem,
  tipConfigError,
  type TipConfig,
  type TipMember,
  type TipMode,
} from "@/lib/orders/tips";
import { setMemberTipAreaAction, setTipConfigAction } from "../actions";

type Row = {
  key: string;
  id: string | null;
  name: string;
  percent: string;
  active: boolean;
};

// Clave fija por fila del borrador (no se muestra): evita remontar los campos al editar o reordenar.
let rowCounter = 0;
const nextKey = () => `row-${rowCounter++}`;

const BUTTON =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-line px-3 text-sm disabled:opacity-50";
const FIELD =
  "min-h-11 w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-ink";

const toRows = (areas: TipConfig["areas"], nextKey: () => string): Row[] =>
  areas.map((a) => ({
    key: nextKey(),
    id: a.id,
    name: a.name,
    percent: bpsToPercent(a.share_bps),
    active: a.active,
  }));

/**
 * Configuración de propinas: modo del negocio, lista de áreas (porcentaje, orden, activa) y
 * asignación de empleados. Todo el estado vive aquí con claves fijas por fila; la pantalla se
 * queda con lo que cada acción devuelve (no se revalida ninguna ruta). Que el botón de guardar
 * se apague es comodidad: la base vuelve a validar todo.
 */
export default function TipsScreen({
  initialConfig,
  initialMembers,
}: {
  initialConfig: TipConfig;
  initialMembers: TipMember[];
}) {
  const t = useTranslations("settings.tips");
  const tRoles = useTranslations("common.roles");

  const [config, setConfig] = useState(initialConfig);
  const [mode, setMode] = useState<TipMode>(initialConfig.mode);
  const [rows, setRows] = useState<Row[]>(() =>
    toRows(initialConfig.areas, nextKey),
  );
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<OrderErrorKey | null>(null);
  const [pending, startTransition] = useTransition();

  const [members, setMembers] = useState(initialMembers);
  const [memberBusy, setMemberBusy] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<{
    id: string;
    error: OrderErrorKey;
  } | null>(null);
  const [memberSaved, setMemberSaved] = useState<string | null>(null);

  const inputs = draftToInputs(rows);
  const problem = inputs ? tipConfigError(mode, inputs) : null;
  const total = inputs ? activeShareTotal(inputs) : null;
  const canSave = dirty && !pending && inputs !== null && problem === null;

  const edit = (fn: () => void) => {
    fn();
    setDirty(true);
    setSaved(false);
    setError(null);
  };
  const patch = (key: string, change: Partial<Row>) =>
    edit(() =>
      setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r))),
    );

  const save = () => {
    if (!canSave || !inputs) return;
    startTransition(async () => {
      // Si la acción rechaza (red caída), se avisa aquí en vez de perder la pantalla.
      let r: Awaited<ReturnType<typeof setTipConfigAction>>;
      try {
        r = await setTipConfigAction({ mode, areas: inputs });
      } catch {
        r = { ok: false, error: "failed" };
      }
      if (!r.ok) {
        setError(r.error);
        setSaved(false);
        return;
      }
      setConfig(r.data);
      setMode(r.data.mode);
      setRows(toRows(r.data.areas, nextKey));
      const inactive = new Set(
        r.data.areas.filter((a) => !a.active).map((a) => a.id),
      );
      setMembers((ms) =>
        ms.map((m) =>
          m.tip_area_id && inactive.has(m.tip_area_id)
            ? { ...m, tip_area_id: null }
            : m,
        ),
      );
      setDirty(false);
      setSaved(true);
      setError(null);
    });
  };

  const assign = (membershipId: string, areaId: string | null) => {
    setMemberBusy(membershipId);
    setMemberError(null);
    setMemberSaved(null);
    startTransition(async () => {
      let r: Awaited<ReturnType<typeof setMemberTipAreaAction>>;
      try {
        r = await setMemberTipAreaAction({ membershipId, areaId });
      } catch {
        r = { ok: false, error: "failed" };
      }
      setMemberBusy(null);
      if (!r.ok) {
        setMemberError({ id: membershipId, error: r.error });
        return;
      }
      setMembers((ms) =>
        ms.map((m) =>
          m.membership_id === membershipId
            ? { ...m, tip_area_id: r.data.tip_area_id }
            : m,
        ),
      );
      setMemberSaved(membershipId);
    });
  };

  const assignable = config.areas.filter((a) => a.active);
  const roleLabel = (role: string) =>
    role === "owner" ||
    role === "manager" ||
    role === "cashier" ||
    role === "waiter"
      ? tRoles(role)
      : role;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-8">
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-lg font-semibold">
          {t("mode.legend")}
        </legend>
        {(["business", "staff"] as const).map((m) => (
          <label
            key={m}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line p-3"
          >
            <input
              type="radio"
              name="tip-mode"
              value={m}
              checked={mode === m}
              onChange={() => edit(() => setMode(m))}
              className="mt-1 size-5 shrink-0"
            />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{t(`mode.${m}`)}</span>
              <span className="text-sm opacity-80">{t(`mode.${m}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <section className="flex flex-col gap-3" aria-labelledby="tips-areas">
        <h2 id="tips-areas" className="text-lg font-semibold">
          {t("areas.title")}
        </h2>
        <p className="text-sm opacity-80">{t("areas.hint")}</p>
        {rows.length === 0 && <p className="text-sm">{t("areas.empty")}</p>}
        <ul className="flex flex-col gap-3">
          {rows.map((r, i) => (
            <li
              key={r.key}
              className={`flex flex-col gap-3 rounded-xl border border-line p-3 ${
                r.active ? "" : "opacity-70"
              }`}
            >
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                  {t("areas.name")}
                  <input
                    value={r.name}
                    maxLength={MAX_TIP_AREA_NAME + 40}
                    onChange={(e) => patch(r.key, { name: e.target.value })}
                    className={FIELD}
                  />
                </label>
                <label className="flex w-28 flex-col gap-1 text-sm">
                  {t("areas.percent")}
                  <span className="flex items-center gap-1">
                    <input
                      value={r.percent}
                      inputMode="decimal"
                      aria-invalid={draftToInputs([r]) === null}
                      onChange={(e) =>
                        patch(r.key, { percent: e.target.value })
                      }
                      className={FIELD}
                    />
                    <span aria-hidden="true">%</span>
                  </span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={r.active}
                    onChange={(e) => patch(r.key, { active: e.target.checked })}
                    className="size-5"
                  />
                  {r.active ? t("areas.active") : t("areas.inactive")}
                </label>
                <span className="ml-auto flex gap-2">
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={i === 0}
                    aria-label={t("areas.moveUp", { name: r.name })}
                    onClick={() =>
                      edit(() => setRows((rs) => moveItem(rs, i, -1)))
                    }
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={i === rows.length - 1}
                    aria-label={t("areas.moveDown", { name: r.name })}
                    onClick={() =>
                      edit(() => setRows((rs) => moveItem(rs, i, 1)))
                    }
                  >
                    ↓
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={BUTTON}
            disabled={rows.length >= MAX_TIP_AREAS}
            onClick={() =>
              edit(() =>
                setRows((rs) => [
                  ...rs,
                  {
                    key: nextKey(),
                    id: null,
                    name: t("areas.newName"),
                    percent: "0",
                    active: true,
                  },
                ]),
              )
            }
          >
            {t("areas.add")}
          </button>
          {rows.length >= MAX_TIP_AREAS && (
            <span className="text-sm">
              {t("areas.maxReached", { max: MAX_TIP_AREAS })}
            </span>
          )}
        </div>

        <p aria-live="polite" className="text-sm font-medium">
          {total === null
            ? ""
            : t("areas.total", { total: bpsToPercent(total) })}
        </p>
        {inputs === null && (
          <p role="alert" className="text-sm text-danger">
            {t("areas.badPercent")}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {t(`areas.problems.${problem}`)}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {t(`errors.${error}`)}
          </p>
        )}
        {saved && !dirty && (
          <p role="status" className="text-sm">
            {t("areas.saved")}
          </p>
        )}
        {dirty && !error && !problem && inputs !== null && (
          <p role="status" className="text-sm opacity-80">
            {t("areas.unsaved")}
          </p>
        )}
        <button
          type="button"
          onClick={save}
          disabled={!canSave}
          className="min-h-11 min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50"
        >
          {pending && memberBusy === null ? t("areas.saving") : t("areas.save")}
        </button>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="tips-members">
        <h2 id="tips-members" className="text-lg font-semibold">
          {t("members.title")}
        </h2>
        <p className="text-sm opacity-80">{t("members.hint")}</p>
        {assignable.length === 0 && (
          <p className="text-sm">{t("members.noAreas")}</p>
        )}
        {members.length === 0 && (
          <p className="text-sm">{t("members.empty")}</p>
        )}
        <ul className="flex flex-col gap-3">
          {members.map((m) => (
            <li
              key={m.membership_id}
              className="flex flex-col gap-2 rounded-xl border border-line p-3"
            >
              <p className="break-words font-medium">
                {m.name}{" "}
                <span className="text-sm font-normal opacity-80">
                  · {roleLabel(m.role)}
                </span>
              </p>
              <select
                aria-label={t("members.areaLabel", { name: m.name })}
                className={FIELD}
                value={m.tip_area_id ?? ""}
                disabled={memberBusy === m.membership_id}
                onChange={(e) =>
                  assign(
                    m.membership_id,
                    e.target.value === "" ? null : e.target.value,
                  )
                }
              >
                <option value="">{t("members.none")}</option>
                {assignable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {memberBusy === m.membership_id && (
                <p role="status" className="text-sm opacity-80">
                  {t("members.saving")}
                </p>
              )}
              {memberSaved === m.membership_id && memberBusy === null && (
                <p role="status" className="text-sm">
                  {t("members.saved")}
                </p>
              )}
              {memberError?.id === m.membership_id && (
                <p role="alert" className="text-sm text-danger">
                  {t(`errors.${memberError.error}`)}
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
