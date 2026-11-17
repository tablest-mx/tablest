"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { authSubmit, errorBox, field } from "@/components/ui/classes";
import { loginAction, type LoginState } from "./actions";

const initial: LoginState = {};

export default function LoginForm() {
  const t = useTranslations("login");
  const [state, action, pending] = useActionState(loginAction, initial);

  return (
    <form action={action} className="flex w-full flex-col gap-4 text-left">
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("email")}
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={state.values?.email}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {t("password")}
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className={field}
        />
      </label>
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
