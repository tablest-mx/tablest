"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { linkDeviceAction, type LinkState } from "./actions";

const initial: LinkState = {};

export interface BranchOption {
  orgId: string;
  branchId: string;
  orgName: string;
  branchName: string;
}

export default function LinkForm({ options }: { options: BranchOption[] }) {
  const t = useTranslations("caja.link");
  const [state, action, pending] = useActionState(linkDeviceAction, initial);

  return (
    <form action={action} className="flex w-full max-w-sm flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        {t("branch")}
        <select
          name="target"
          required
          className="w-full rounded border border-foreground/30 bg-background px-3 py-2 text-foreground"
        >
          {options.map((o) => (
            <option key={o.branchId} value={`${o.orgId}:${o.branchId}`}>
              {t("branchOption", { org: o.orgName, branch: o.branchName })}
            </option>
          ))}
        </select>
      </label>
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
