"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { authSubmit, errorBox, field } from "@/components/ui/classes";
import { registerAction, type RegisterState } from "./actions";

const initial: RegisterState = {};

export default function RegisterForm({ orgOnly = false }: { orgOnly?: boolean }) {
  const t = useTranslations("register");
  const [state, action, pending] = useActionState(registerAction, initial);

  return (
    <form action={action} className="flex w-full flex-col gap-4 text-left">
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("orgName")}
        <input name="orgName" required maxLength={120} defaultValue={state.values?.orgName} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("displayName")}
        <input name="displayName" required maxLength={120} defaultValue={state.values?.displayName} className={field} />
      </label>
      {!orgOnly && (<>
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("email")}
        <input name="email" type="email" required autoComplete="email" defaultValue={state.values?.email} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("password")}
        <input name="password" type="password" required minLength={8} autoComplete="new-password" className={field} />
      </label>
      </>)}
      {state.confirmEmail && (
        <p role="status" className="text-sm text-ink-2">
          {t("confirmEmail")}
        </p>
      )}
      {state.error && (
        <p role="alert" className={errorBox}>
          {t(`errors.${state.error}`)}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className={authSubmit}
      >
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}
