"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { linkDeviceAction, type LinkState } from "./actions";

const initial: LinkState = {};

export interface BranchOption {
  orgId: string;
  branchId: string;
  orgName: string;
  branchName: string;
  /** Nombre sugerido para un equipo nuevo en esta sucursal ("Caja N"). */
  defaultName: string;
}

const inputClass = "w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-ink";

export default function LinkForm({ options }: { options: BranchOption[] }) {
  const t = useTranslations("caja.link");
  const [state, action, pending] = useActionState(linkDeviceAction, initial);
  const [target, setTarget] = useState(options[0] ? `${options[0].orgId}:${options[0].branchId}` : "");
  // Mientras no lo edite, el nombre sigue a la sucursal elegida.
  const [name, setName] = useState<string | null>(null);
  const suggested = options.find((o) => `${o.orgId}:${o.branchId}` === target)?.defaultName ?? "";

  return (
    <form action={action} className="flex w-full max-w-sm flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        {t("branch")}
        <select
          name="target"
          required
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          className={inputClass}
        >
          {options.map((o) => (
            <option key={o.branchId} value={`${o.orgId}:${o.branchId}`}>
              {t("branchOption", { org: o.orgName, branch: o.branchName })}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("name")}
        <input
          name="name"
          required
          autoComplete="off"
          value={name ?? suggested}
          onChange={(e) => setName(e.target.value)}
          aria-describedby="device-name-hint"
          className={inputClass}
        />
        <span id="device-name-hint" className="text-xs text-ink-2">
          {t("nameHint")}
        </span>
      </label>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {t(`errors.${state.error}`)}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50"
      >
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}
