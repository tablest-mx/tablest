"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { registerAction, type RegisterState } from "./actions";

const initial: RegisterState = {};
const inputClass =
  "w-full rounded border border-foreground/30 bg-background px-3 py-2 text-foreground";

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
        <p role="alert" className="text-sm text-red-600">
          {t(`errors.${state.error}`)}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="rounded bg-foreground px-4 py-2 text-background disabled:opacity-50"
      >
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}
