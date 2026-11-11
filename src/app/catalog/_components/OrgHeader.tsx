import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { OrgRef } from "../_lib/page-context";

/** Negocio actual y, si hay varios, el selector (`?org=`), como en /settings/permissions. */
export default async function OrgHeader({ orgs, org, path }: { orgs: OrgRef[]; org: OrgRef; path: string }) {
  const t = await getTranslations("catalog");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{t("business", { name: org.name })}</p>
      {orgs.length > 1 && (
        <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-3 text-sm">
          {orgs.map((o) => (
            <Link
              key={o.id}
              href={`${path}?org=${o.id}`}
              className={o.id === org.id ? "font-semibold" : "underline"}
              aria-current={o.id === org.id ? "true" : undefined}
            >
              {o.name}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
