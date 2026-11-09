"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

const STORAGE_KEY = "theme";

export default function ThemeToggle() {
  const t = useTranslations("common");
  const [dark, setDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"),
  );

  function toggle() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem(STORAGE_KEY, next ? "dark" : "light");
    } catch {}
    setDark(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={dark}
      className="rounded border border-foreground/30 px-3 py-1 text-sm text-foreground"
    >
      {t("theme")}: {dark ? "🌙" : "☀️"}
    </button>
  );
}
