"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { registerAction, type RegisterState } from "./actions";

const initial: RegisterState = {};
const inputClass =
  "w-full min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-ink";

export default function RegisterForm({ orgOnly = false }: { orgOnly?: boolean }) {
  const t = useTranslations("register");
  const [state, action, pending] = useActionState(registerAction, initial);

  return (
    <form action={action} className="flex w-full max-w-sm flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        {t("orgName")}
        <input name="orgName" required maxLength={120} defaultValue={state.values?.orgName} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("displayName")}
        <input name="displayName" required maxLength={120} defaultValue={state.values?.displayName} className={inputClass} />
      </label>
      {!orgOnly && (<>
      <label className="flex flex-col gap-1 text-sm">
        {t("email")}
        <input name="email" type="email" required autoComplete="email" defaultValue={state.values?.email} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("password")}
        <input name="password" type="password" required minLength={8} autoComplete="new-password" className={inputClass} />
      </label>
      </>)}
      {state.confirmEmail && (
        <p role="status" className="text-sm">
          {t("confirmEmail")}
        </p>
      )}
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
