"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
      className="inline-flex min-h-11 items-center rounded border border-foreground/30 px-3 py-1 text-sm text-foreground"
    >
      {t("theme")}: {dark ? "🌙" : "☀️"}
    </button>
  );
}
