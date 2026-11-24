"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { ChevronDownIcon } from "@/components/ui/icons";
import { NAV_ICONS } from "@/components/ui/nav-icons";
import { cn } from "@/components/ui/cn";
import { isItemActive } from "@/lib/nav/active";
import type { NavGroup } from "@/lib/nav/menu";

/**
 * Un grupo del menú: botón que abre/cierra (`aria-expanded`) y su lista de pantallas. Con
 * `responsive` (barra fija) se comporta como franja de iconos entre 768 y 1279 px: solo el ícono,
 * con el nombre en `title` y para lectores; la lista se ve solo en ≥ 1280 px.
 */
export default function SidebarGroup({
  group,
  open,
  groupActive,
  pathname,
  responsive,
  onToggle,
  onNavigate,
}: {
  group: NavGroup;
  open: boolean;
  groupActive: boolean;
  pathname: string;
  responsive: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
}) {
  const t = useTranslations();
  const Icon = NAV_ICONS[group.icon];
  const label = t(group.labelKey);
  // La barra fija y el panel pueden estar en el DOM a la vez: ids distintos para cada uno.
  const listId = `${responsive ? "nav-group" : "nav-panel-group"}-${group.id}`;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        title={responsive ? label : undefined}
        onClick={onToggle}
        className={cn(
          "flex min-h-11 w-full items-center gap-3 rounded-lg border border-transparent px-3 text-sm font-semibold",
          responsive && "justify-center xl:justify-start",
          groupActive ? "text-accent" : "text-ink",
        )}
      >
        <Icon className="shrink-0" />
        <span className={cn("min-w-0 truncate text-left", responsive && "sr-only xl:not-sr-only")}>{label}</span>
        <ChevronDownIcon
          width={18}
          height={18}
          className={cn("shell-chevron ml-auto shrink-0", open && "rotate-180", responsive && "hidden xl:block")}
        />
      </button>
      <ul
        id={listId}
        hidden={!open}
        className={cn("shell-group-items mt-1 ml-5 flex flex-col gap-1 border-l border-line pl-2", responsive && "max-xl:hidden")}
      >
        {group.items.map((item) => {
          const active = isItemActive(pathname, item);
          const ItemIcon = NAV_ICONS[item.icon];
          return (
            <li key={item.id}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate}
                className={cn(
                  "flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm",
                  active
                    ? "border-accent bg-surface font-semibold text-accent shadow-[inset_0_0_0_1px_var(--accent)]"
                    : "border-transparent font-medium text-ink",
                )}
              >
                <ItemIcon width={18} height={18} className="shrink-0" />
                <span className="min-w-0 truncate">{t(item.labelKey)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
