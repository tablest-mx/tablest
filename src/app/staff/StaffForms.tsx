"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { STAFF_ROLES } from "@/lib/auth/roles";
import {
  createStaffAction,
  resetPinAction,
  setActiveAction,
  type StaffFormState,
} from "./actions";

const initial: StaffFormState = {};
// Solo puestos que entran con PIN (cajero, mesero, cocina); gerentes y dueños usan cuenta con correo.
const STAFF_ROLE_OPTIONS = STAFF_ROLES;
const inputClass =
  "w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-ink";
const buttonClass = "rounded-lg bg-accent px-3 py-2 text-sm text-on-accent disabled:opacity-50";

const PIN_PROPS = {
  name: "pin",
  type: "password",
  inputMode: "numeric",
  autoComplete: "off",
  required: true,
  // PIN nuevo: 5 o 6 dígitos (`isValidNewPin`; la base lo exige también).
  minLength: 5,
  maxLength: 6,
  pattern: "[0-9]{5,6}",
} as const;

const ROLES = STAFF_ROLE_OPTIONS;

function Feedback({ state, done }: { state: StaffFormState; done: string }) {
  const t = useTranslations("staff");
  if (state.error) {
    return (
      <p role="alert" className="text-sm text-danger">
        {t(`errors.${state.error}`)}
      </p>
    );
  }
  return state.done ? (
    <p role="status" className="text-sm">
      {done}
    </p>
  ) : null;
}

export function AddStaffForm({ orgId }: { orgId: string }) {
  const t = useTranslations("staff.add");
  const tRoles = useTranslations("common.roles");
  const [state, action, pending] = useActionState(createStaffAction, initial);

  return (
    <form action={action} className="flex w-full max-w-sm flex-col gap-3">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <input type="hidden" name="orgId" value={orgId} />
      <label className="flex flex-col gap-1 text-sm">
        {t("name")}
        <input name="displayName" required maxLength={120} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("role")}
        <select name="role" defaultValue="cashier" className={inputClass}>
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {tRoles(role)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("pin")}
        <input {...PIN_PROPS} className={inputClass} />
      </label>
      <Feedback state={state} done={t("done")} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}

export function ResetPinForm({ orgId, membershipId }: { orgId: string; membershipId: string }) {
  const t = useTranslations("staff.list");
  const [state, action, pending] = useActionState(resetPinAction, initial);

  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="membershipId" value={membershipId} />
      <div className="flex items-center gap-2">
        <input {...PIN_PROPS} aria-label={t("newPin")} placeholder={t("newPin")} className={`${inputClass} max-w-32`} />
        <button type="submit" disabled={pending} className={buttonClass}>
          {pending ? t("working") : t("resetPin")}
        </button>
      </div>
      <Feedback state={state} done={t("pinDone")} />
    </form>
  );
}

export function ToggleActiveForm({
  orgId,
  membershipId,
  active,
}: {
  orgId: string;
  membershipId: string;
  active: boolean;
}) {
  const t = useTranslations("staff.list");
  const [state, action, pending] = useActionState(setActiveAction, initial);

  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="orgId" value={orgId} />
      <input type="hidden" name="membershipId" value={membershipId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <button type="submit" disabled={pending} className="text-left text-sm underline disabled:opacity-50">
        {pending ? t("working") : active ? t("deactivate") : t("activate")}
      </button>
      <Feedback state={state} done={t("statusDone")} />
    </form>
  );
}
