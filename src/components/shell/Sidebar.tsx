"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { cn } from "@/components/ui/cn";
import { HomeIcon } from "@/components/ui/icons";
import { useMediaQuery } from "@/lib/design/use-media-query";
import { activeGroupId } from "@/lib/nav/active";
import type { NavGroup } from "@/lib/nav/menu";
import SidebarGroup from "./SidebarGroup";
import { useOrgNav } from "./useOrgNav";

export type NavControls = {
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
};

/** `nav` con Inicio y los grupos. Lo comparten la barra fija y el panel móvil. */
export function SidebarNav({
  nav,
  pathname,
  controls,
  responsive,
  onNavigate,
  onGroupClick,
}: {
  nav: NavGroup[];
  pathname: string;
  controls: NavControls;
  responsive: boolean;
  onNavigate?: () => void;
  /** Sustituye al abrir/cerrar normal (la franja de iconos abre el panel completo). */
  onGroupClick?: (id: string) => void;
}) {
  const t = useTranslations();
  const items = useOrgNav(nav);
  const activeGroup = activeGroupId(pathname);
  const homeActive = pathname === "/dashboard";
  return (
    <nav aria-label={t("nav.label")}>
      <ul className="flex flex-col gap-1">
        <li>
          <Link
            href="/dashboard"
            aria-current={homeActive ? "page" : undefined}
            title={responsive ? t("nav.home") : undefined}
            onClick={onNavigate}
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm",
              responsive && "justify-center xl:justify-start",
              homeActive
                ? "border-accent bg-surface font-semibold text-accent shadow-[inset_0_0_0_1px_var(--accent)]"
                : "border-transparent font-semibold text-ink",
            )}
          >
            <HomeIcon className="shrink-0" />
            <span className={cn("min-w-0 truncate", responsive && "sr-only xl:not-sr-only")}>{t("nav.home")}</span>
          </Link>
        </li>
        {items.map((group) => (
          <SidebarGroup
            key={group.id}
            group={group}
            open={controls.isOpen(group.id)}
            groupActive={activeGroup === group.id}
            pathname={pathname}
            responsive={responsive}
            onToggle={() => (onGroupClick ? onGroupClick(group.id) : controls.toggle(group.id))}
            onNavigate={onNavigate}
          />
        ))}
      </ul>
    </nav>
  );
}

/**
 * Barra lateral fija: expandida en ≥ 1280 px, franja de iconos en 768–1279 px (un clic en un grupo
 * abre el panel completo) y oculta en teléfono (ahí abre el panel deslizante desde la barra superior).
 */
export default function Sidebar({
  nav,
  pathname,
  controls,
  onOpenPanel,
}: {
  nav: NavGroup[];
  pathname: string;
  controls: NavControls;
  /** Abre el panel completo; recibe el grupo pulsado para dejarlo desplegado. */
  onOpenPanel: (groupId?: string) => void;
}) {
  const wide = useMediaQuery("(min-width: 80rem)");
  return (
    <aside className="sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r border-line bg-surface-2 p-2 md:flex md:w-16 xl:w-64">
      <SidebarNav
        nav={nav}
        pathname={pathname}
        controls={controls}
        responsive
        onGroupClick={wide ? undefined : (id) => onOpenPanel(id)}
      />
    </aside>
  );
}
