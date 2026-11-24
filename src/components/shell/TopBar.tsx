"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import BusinessMark from "@/components/BusinessMark";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { btnSquare } from "@/components/ui/classes";
import { cn } from "@/components/ui/cn";
import { MenuIcon } from "@/components/ui/icons";
import { hrefWithOrg } from "@/lib/nav/org";
import UserMenu from "./UserMenu";

export type TopBarCrumb = { label: string; href?: string };

/** Barra superior fija: menú (hasta 1279 px), miga de pan, negocio, idioma, tema y usuario. */
export default function TopBar({
  crumbs,
  business,
  user,
  orgId = null,
  menuOpen,
  onOpenMenu,
}: {
  crumbs: TopBarCrumb[];
  business: { name: string; logoUrl: string | null };
  user: { name: string; roleLabel: string };
  /** Negocio activo (uno de quien mira): la miga de pan lo conserva en las pantallas por negocio. */
  orgId?: string | null;
  menuOpen: boolean;
  onOpenMenu: () => void;
}) {
  const t = useTranslations();
  return (
    <header className="sticky top-0 z-30 flex min-h-16 items-center gap-2 border-b border-line bg-surface px-3 py-2 sm:gap-3 sm:px-4">
      <button
        type="button"
        onClick={onOpenMenu}
        aria-label={t("nav.openMenu")}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        className={cn(btnSquare, "xl:hidden")}
      >
        <MenuIcon />
      </button>
      <nav aria-label={t("nav.breadcrumb")} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1 text-sm text-ink-2">
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <li key={`${i}-${c.label}`} className={cn("flex min-w-0 items-center gap-1", !last && "max-sm:hidden")}>
                {c.href && !last ? (
                  <Link href={hrefWithOrg(c.href, orgId)} className="inline-flex min-h-11 items-center truncate underline">
                    {c.label}
                  </Link>
                ) : (
                  <span className={cn("truncate", last && "text-base font-semibold text-ink")}>{c.label}</span>
                )}
                {last ? null : (
                  <span aria-hidden="true" className="max-sm:hidden">
                    ›
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="hidden min-w-0 max-w-56 md:block">
        <BusinessMark name={business.name} logoUrl={business.logoUrl} />
      </div>
      <LocaleToggle />
      <ThemeToggle />
      <UserMenu name={user.name} roleLabel={user.roleLabel} />
    </header>
  );
}
