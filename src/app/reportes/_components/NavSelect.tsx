"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { btn, field } from "@/components/ui/classes";
import { hrefWithSeries, parseSeries } from "@/lib/reports/series";

/**
 * Menú desplegable NATIVO (`select`) con confirmación: elegir una opción (con flechas, lector de
 * pantalla o el selector del teléfono) solo cambia la elección; se navega al pulsar "Ir" (44 px) o
 * Enter en el menú. Así las flechas no saltan de pantalla en pantalla (WCAG 3.2.2). Cada opción es
 * una dirección completa (la URL manda) y conserva la serie de la gráfica (`?s=`) que se esté viendo.
 */
export default function NavSelect({
  label,
  options,
  value,
  placeholder,
}: {
  label: string;
  options: { href: string; label: string }[];
  /** Dirección de la opción actual (debe ser una de `options`). */
  value: string;
  /** Texto de la opción vacía cuando `value` no es ninguna de las opciones (aún no se eligió). */
  placeholder?: string;
}) {
  const t = useTranslations("reportes");
  const router = useRouter();
  const raw = useSearchParams().get("s");
  const series = raw ? parseSeries(raw) : null;
  const known = options.some((o) => o.href === value);
  const href = (h: string) => (series ? hrefWithSeries(h, series) : h);
  const current = known ? href(value) : "";
  const [choice, setChoice] = useState<string | null>(null);
  const selected = choice ?? current;

  function go() {
    if (selected && selected !== current) router.push(selected);
  }
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    go();
  }
  function onKeyDown(e: KeyboardEvent<HTMLSelectElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      go();
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex min-w-0 grow basis-44 items-end gap-2 sm:max-w-xs">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
        {label}
        <select value={selected} onChange={(e) => setChoice(e.target.value)} onKeyDown={onKeyDown} className={field}>
          {!known && (
            <option value="" disabled>
              {placeholder ?? ""}
            </option>
          )}
          {options.map((o) => (
            <option key={o.href} value={href(o.href)}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" aria-label={t("goTo", { label })} className={`${btn} shrink-0`}>
        {t("go")}
      </button>
    </form>
  );
}
