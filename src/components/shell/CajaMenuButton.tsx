"use client";

import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { btnSquare } from "@/components/ui/classes";
import { MenuIcon } from "@/components/ui/icons";
import { activeGroupId } from "@/lib/nav/active";
import type { NavGroup } from "@/lib/nav/menu";
import MobileDrawer from "./MobileDrawer";
import { useNavState } from "./useNavState";

/**
 * Botón de menú discreto de la caja (44 px): abre el mismo panel de la administración, con lo que
 * el puesto puede abrir. La caja no lleva barra lateral ni barra superior.
 */
export default function CajaMenuButton({ nav }: { nav: NavGroup[] }) {
  const t = useTranslations();
  const pathname = usePathname() ?? "";
  const controls = useNavState(activeGroupId(pathname));
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("nav.openMenu")}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={btnSquare}
      >
        <MenuIcon />
      </button>
      <MobileDrawer open={open} nav={nav} pathname={pathname} controls={controls} onClose={() => setOpen(false)} always />
    </>
  );
}
