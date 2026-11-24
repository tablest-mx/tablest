"use client";

import { useTranslations } from "next-intl";
import { useEffect, type KeyboardEvent } from "react";
import { btnSquare } from "@/components/ui/classes";
import { cn } from "@/components/ui/cn";
import { XIcon } from "@/components/ui/icons";
import { useDialogFocus } from "@/components/useDialogFocus";
import type { NavGroup } from "@/lib/nav/menu";
import { SidebarNav, type NavControls } from "./Sidebar";

function DrawerPanel({
  nav,
  pathname,
  controls,
  onClose,
  always,
}: {
  nav: NavGroup[];
  pathname: string;
  controls: NavControls;
  onClose: () => void;
  always?: boolean;
}) {
  const t = useTranslations();
  // Foco al panel al abrir, atrapado dentro, y de vuelta al botón de menú al cerrar.
  const ref = useDialogFocus<HTMLDivElement>();

  // Sin desplazamiento de la página mientras el panel está abierto.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  }

  return (
    <div className={cn("fixed inset-0 z-50", !always && "xl:hidden")}>
      <div className="shell-backdrop absolute inset-0 bg-black/50" aria-hidden="true" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={t("nav.menu")}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="shell-drawer absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-3 overflow-y-auto border-r border-line bg-surface p-3 outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="px-2 text-base font-semibold">{t("nav.menu")}</p>
          <button type="button" onClick={onClose} aria-label={t("nav.closeMenu")} className={btnSquare}>
            <XIcon />
          </button>
        </div>
        <SidebarNav nav={nav} pathname={pathname} controls={controls} responsive={false} onNavigate={onClose} />
      </div>
    </div>
  );
}

/** Panel deslizante con fondo atenuado. Solo existe en el DOM mientras está abierto. */
export default function MobileDrawer({
  open,
  ...rest
}: {
  open: boolean;
  nav: NavGroup[];
  pathname: string;
  controls: NavControls;
  onClose: () => void;
  /** También en pantallas anchas (caja no tiene barra lateral fija). */
  always?: boolean;
}) {
  return open ? <DrawerPanel {...rest} /> : null;
}
