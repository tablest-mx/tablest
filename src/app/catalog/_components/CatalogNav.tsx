"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { catalogTabs } from "@/lib/catalog/tabs";

/**
 * Pestañas de la sección. Las pantallas que aún no existen se muestran apagadas con
 * "próximamente" (se activan al agregar su ruta en READY_ROUTES). Conserva `?org=`.
 */
export default function CatalogNav() {
  const t = useTranslations("catalog.nav");
  const pathname = usePathname();
  const org = useSearchParams().get("org");
  const suffix = org ? `?org=${encodeURIComponent(org)}` : "";
  return (
    <nav aria-label={t("label")} className="w-full">
      <ul className="flex flex-wrap gap-2">
        {catalogTabs().map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          const base = "inline-block rounded-md border px-3 py-2 text-sm";
          return (
            <li key={tab.key}>
              {tab.ready ? (
                <Link
                  href={`${tab.href}${suffix}`}
                  aria-current={active ? "page" : undefined}
                  className={`${base} ${active ? "border-foreground bg-foreground text-background" : "border-foreground/30"}`}
                >
                  {t(tab.key)}
                </Link>
              ) : (
                <span aria-disabled="true" className={`${base} border-dashed border-foreground/30 opacity-60`}>
                  {t(tab.key)} <span className="text-xs">({t("soon")})</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
