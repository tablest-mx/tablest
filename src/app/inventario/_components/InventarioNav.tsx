"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { inventoryScopeQuery, type InventoryTabItem } from "@/lib/inventory/tabs";

/**
 * Pestañas de /inventario. Conservan el negocio y la sucursal elegidos (`?org=`, `?branch=`): el
 * layout del servidor no los ve y no se vuelve a pintar al navegar, así que se leen aquí. Las tres
 * pantallas existen (hay una página por pestaña), por eso no hay estado "próximamente" en la barra.
 */
export default function InventarioNav({ items }: { items: InventoryTabItem[] }) {
  const t = useTranslations("inventario.tabs");
  const pathname = usePathname();
  const params = useSearchParams();
  const suffix = inventoryScopeQuery({ org: params.get("org"), branch: params.get("branch") });
  return (
    <nav aria-label={t("label")} className="w-full">
      <ul className="flex flex-wrap gap-2">
        {items.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          const base = "inline-flex min-h-11 items-center rounded-lg border px-3 py-2 text-sm";
          return (
            <li key={tab.key}>
              <Link
                href={`${tab.href}${suffix}`}
                aria-current={active ? "page" : undefined}
                className={`${base} ${active ? "border-accent bg-surface text-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line-strong bg-surface-2"}`}
              >
                {t(tab.key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
