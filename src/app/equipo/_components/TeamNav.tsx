"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { TeamTabItem } from "@/lib/clock/team-view";

/** Pestañas de /equipo. Las pantallas que aún no existen salen apagadas con "próximamente". */
export default function TeamNav({ items }: { items: TeamTabItem[] }) {
  const t = useTranslations("equipo");
  const pathname = usePathname();
  return (
    <nav aria-label={t("nav.label")} className="w-full">
      <ul className="flex flex-wrap gap-2">
        {items.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          const base = "inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-sm";
          return (
            <li key={tab.key}>
              {tab.ready ? (
                <Link
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={`${base} ${active ? "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line-strong bg-surface-2"}`}
                >
                  {t(`nav.${tab.key}`)}
                </Link>
              ) : (
                <span aria-disabled="true" className={`${base} border-dashed border-line opacity-60`}>
                  {t(`nav.${tab.key}`)} <span className="ml-1 text-xs">({t("soon")})</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
