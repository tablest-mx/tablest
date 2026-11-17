"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { MoonIcon, SunIcon } from "@/components/ui/icons";
import { isDarkActive, THEME_STORAGE_KEY, themeValue } from "@/lib/theme";

export default function ThemeToggle() {
  const t = useTranslations("common");
  // Mismo valor que el servidor en el primer render; el tema real (que ya puso el
  // script del <head>) se lee después de hidratar para no provocar un desajuste.
  const [dark, setDark] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sincroniza con el DOM tras hidratar
    setDark(isDarkActive(document.documentElement));
  }, []);

  function toggle() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeValue(next));
    } catch {}
    setDark(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={dark}
      aria-label={t("themeToggle")}
      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-3 text-ink-2"
    >
      {dark ? <MoonIcon /> : <SunIcon />}
    </button>
  );
}
