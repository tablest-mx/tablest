"use client";

import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useMediaQuery } from "@/lib/design/use-media-query";
import { activeGroupId } from "@/lib/nav/active";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import type { ShellData } from "@/lib/nav/shell";
import MobileDrawer from "./MobileDrawer";
import Sidebar from "./Sidebar";
import TopBar from "./TopBar";
import { useNavState } from "./useNavState";
import { useActiveShell } from "./useOrgNav";

/**
 * Marco de las pantallas de administración: barra lateral (o panel deslizante), barra superior y
 * el contenido. Los menús ya llegan filtrados por permisos desde el servidor, uno por negocio; aquí
 * se usa el del negocio que se ve (`?org=` propio) o el de por omisión.
 */
export default function AdminShell({ data, children }: { data: ShellData; children: ReactNode }) {
  const t = useTranslations();
  const { nav, business, user, orgId } = useActiveShell(data);
  const pathname = usePathname() ?? "";
  const controls = useNavState(activeGroupId(pathname));
  const [panelOpen, setPanelOpen] = useState(false);
  // En ≥ 1280 px la barra fija ocupa su lugar: un panel abierto se cierra (y suelta el bloqueo del body).
  const wide = useMediaQuery("(min-width: 80rem)");
  if (wide && panelOpen) setPanelOpen(false);
  const crumbs = breadcrumbsFor(pathname).map((c) => ({ label: t(c.labelKey), href: c.href }));

  return (
    <div className="flex min-h-dvh w-full flex-1">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-lg focus:border focus:border-line focus:bg-surface focus:px-4 focus:text-sm focus:font-semibold focus:text-ink"
      >
        {t("nav.skipToContent")}
      </a>
      <Sidebar nav={nav} pathname={pathname} controls={controls} onOpenPanel={(groupId) => {
          // La franja de iconos abre el panel con el grupo pulsado ya desplegado.
          if (groupId && !controls.isOpen(groupId)) controls.toggle(groupId);
          setPanelOpen(true);
        }} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          crumbs={crumbs}
          business={business}
          user={user}
          orgId={orgId}
          menuOpen={panelOpen}
          onOpenMenu={() => setPanelOpen(true)}
        />
        <div id="contenido" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          {/* Con key por ruta, cada pantalla entra con un fundido corto (solo sin "reducir movimiento"). */}
          <div key={pathname} className="page-enter flex min-w-0 flex-1 flex-col">
            {children}
          </div>
        </div>
      </div>
      <MobileDrawer
        open={panelOpen}
        nav={nav}
        pathname={pathname}
        controls={controls}
        onClose={() => setPanelOpen(false)}
      />
    </div>
  );
}
