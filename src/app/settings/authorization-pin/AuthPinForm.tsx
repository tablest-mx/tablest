"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { setAuthorizationPinAction, type AuthPinState } from "./actions";

const initial: AuthPinState = {};

export default function AuthPinForm({ orgId }: { orgId: string }) {
  const t = useTranslations("settings.authPin");
  const [state, action, pending] = useActionState(setAuthorizationPinAction, initial);

  // noValidate: la validación nativa del navegador frena el envío con un globo que no sale en
  // el árbol de la página ni lo lee un lector de pantalla; el servidor valida igual y su error
  // se pinta abajo con role="alert".
  return (
    <form action={action} noValidate className="flex w-full max-w-sm flex-col gap-3">
      <input type="hidden" name="orgId" value={orgId} />
      <label className="flex flex-col gap-1 text-sm">
        {t("pin")}
        <input
          name="pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          required
          minLength={6}
          maxLength={6}
          pattern="[0-9]{6}"
          className="w-full rounded border border-foreground/30 bg-background px-3 py-2 text-foreground"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("password")}
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={1024}
          className="w-full rounded border border-foreground/30 bg-background px-3 py-2 text-foreground"
        />
      </label>
      {state.error ? (
        <p role="alert" className="text-sm text-red-600">
          {t(`errors.${state.error}`)}
        </p>
      ) : state.done ? (
        <p role="status" className="text-sm">
          {t("done")}
        </p>
      ) : null}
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
