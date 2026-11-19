"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import type { PermissionEditError } from "@/lib/auth/permissions";
import { EMAIL_ONLY_PERMISSIONS, isGrantable } from "@/lib/auth/permission-rules";
import { ROLES, type MemberRole } from "@/lib/auth/roles";
import { setRolePermissionAction } from "./actions";

interface Props {
  orgId: string;
  permissions: string[];
  granted: Record<MemberRole, string[]>;
}

/**
 * Casillas rol × permiso. Cada cambio va al servidor en el acto; la casilla solo
 * queda marcada si el servidor lo aceptó. La columna del dueño está marcada y
 * deshabilitada: sus permisos no se editan (lo impone la base, no esta pantalla).
 */
export default function PermissionsGrid({ orgId, permissions, granted }: Props) {
  const t = useTranslations("settings.permissions");
  const tRoles = useTranslations("common.roles");
  const [state, setState] = useState(
    () => new Set(ROLES.flatMap((role) => granted[role].map((key) => `${role}:${key}`))),
  );
  const [error, setError] = useState<PermissionEditError | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const name = (key: string) => (t.has(`names.${key}`) ? t(`names.${key}`) : key);

  const toggle = (role: MemberRole, key: string, enabled: boolean) => {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await setRolePermissionAction(orgId, role, key, enabled);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setState((prev) => {
        const next = new Set(prev);
        if (enabled) next.add(`${role}:${key}`);
        else next.delete(`${role}:${key}`);
        return next;
      });
      setSaved(true);
    });
  };

  return (
    <section className="flex w-full max-w-3xl flex-col gap-3">
      <table className="w-full text-left text-sm">
        <thead>
          <tr>
            <th scope="col" className="py-2">
              {t("permission")}
            </th>
            {ROLES.map((role) => (
              <th key={role} scope="col" className="py-2 text-center">
                {tRoles(role)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {permissions.map((key) => (
            <tr key={key} className="border-t border-line">
              <th scope="row" className="py-2 font-normal">
                {name(key)}
              </th>
              {ROLES.map((role) => {
                const has = state.has(`${role}:${key}`);
                // Solo puestos con correo (reports.view): no se puede marcar; si quedó marcado, sí se quita.
                const blocked = !isGrantable(role, key) && !has;
                return (
                  <td key={role} className="py-2 text-center">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      aria-label={t("toggleLabel", { role: tRoles(role), permission: name(key) })}
                      title={blocked ? t("emailOnly") : undefined}
                      checked={role === "owner" ? true : has}
                      disabled={role === "owner" || blocked || pending}
                      onChange={(e) => toggle(role, key, e.target.checked)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-ink-2">{t("ownerFixed")}</p>
      {permissions.some((key) => EMAIL_ONLY_PERMISSIONS.includes(key)) && (
        <p className="text-sm text-ink-2">{t("emailOnly")}</p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(`errors.${error}`)}
        </p>
      ) : (
        <p role="status" className="text-sm">
          {pending ? t("saving") : saved ? t("saved") : ""}
        </p>
      )}
    </section>
  );
}
