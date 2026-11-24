"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { logoutAction } from "@/app/login/actions";
import { btn } from "@/components/ui/classes";
import { LogoutIcon, UserIcon } from "@/components/ui/icons";

/** Quién es y Cerrar sesión (la misma acción que ya usa el inicio). Escape o un clic fuera lo cierran. */
export default function UserMenu({ name, roleLabel }: { name: string; roleLabel: string }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      // Con Tab fuera del menú (el foco sale del botón y del panel) se cierra, como con Escape.
      onBlur={(e) => {
        if (open && !(e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget))) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls="user-menu-panel"
        aria-label={t("nav.userMenu")}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm font-semibold text-ink"
      >
        <UserIcon />
        <span className="hidden max-w-32 truncate sm:inline">{name}</span>
      </button>
      {open ? (
        <div
          id="user-menu-panel"
          className="shell-popover absolute right-0 top-full z-40 mt-2 flex w-60 max-w-[85vw] flex-col gap-3 rounded-xl border border-line bg-surface-2 p-3"
        >
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-ink">{name}</p>
            <p className="text-sm text-ink-2">{roleLabel}</p>
          </div>
          <form action={logoutAction}>
            <button type="submit" className={`${btn} w-full gap-2`}>
              <LogoutIcon width={18} height={18} />
              {t("common.logout")}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
