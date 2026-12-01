"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { btnPrimary, errorText, field } from "@/components/ui/classes";
import { displayNameOf } from "@/lib/customers/validate";
import { updateCustomerAction } from "../actions";

/** Cambia el nombre de pila (vacío = sin nombre) y la marca de personal. */
export default function CustomerEditForm({
  orgId,
  customerId,
  displayName,
  isStaff,
}: {
  orgId: string;
  customerId: string;
  displayName: string | null;
  isStaff: boolean;
}) {
  const t = useTranslations("clientes.edit");
  const tErr = useTranslations("clientes.errors");
  const router = useRouter();
  const [name, setName] = useState(displayName ?? "");
  const [staff, setStaff] = useState(isStaff);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const clean = displayNameOf(name);
    if (clean === undefined) {
      setError(t("nameInvalid"));
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await updateCustomerAction(orgId, { id: customerId, displayName: clean ?? "", isStaff: staff });
      if (!res.ok) {
        setError(tErr(res.error));
        return;
      }
      setSaved(true);
      router.refresh();
    });
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <label htmlFor="ce-name" className="flex flex-col gap-1 text-sm font-medium">
        {t("name")}
        <input
          id="ce-name"
          className={`${field} font-normal`}
          autoComplete="off"
          maxLength={60}
          value={name}
          aria-invalid={error === t("nameInvalid")}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
            setError(null);
          }}
        />
      </label>
      <label htmlFor="ce-staff" className="flex min-h-11 items-center gap-3 text-sm">
        <input
          id="ce-staff"
          type="checkbox"
          className="h-5 w-5 shrink-0"
          checked={staff}
          onChange={(e) => {
            setStaff(e.target.checked);
            setSaved(false);
          }}
        />
        {t("staff")}
      </label>
      <p className="text-xs text-ink-3">{t("staffHint")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={btnPrimary} disabled={pending}>
          {pending ? t("saving") : t("save")}
        </button>
        {saved && (
          <span role="status" className="text-sm">
            {t("saved")}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
