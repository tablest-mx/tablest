"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { field } from "@/components/ui/classes";
import { hrefWithSeries, parseSeries } from "@/lib/reports/series";

/**
 * Menú desplegable NATIVO (`select`) que navega al elegir: con teclado, lector de pantalla y
 * selector del teléfono funciona sin nada extra. Cada opción es una dirección completa (la URL
 * manda) y conserva la serie de la gráfica (`?s=`) que se esté viendo.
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
  const router = useRouter();
  const raw = useSearchParams().get("s");
  const series = raw ? parseSeries(raw) : null;
  const known = options.some((o) => o.href === value);
  const href = (h: string) => (series ? hrefWithSeries(h, series) : h);
  return (
    <label className="flex min-w-0 grow basis-44 flex-col gap-1 text-sm font-medium sm:max-w-xs">
      {label}
      <select value={known ? href(value) : ""} onChange={(e) => router.push(e.target.value)} className={field}>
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
  );
}
