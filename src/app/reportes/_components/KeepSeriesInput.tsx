"use client";

import { useSearchParams } from "next/navigation";
import { isSeriesKey } from "@/lib/reports/series";

/**
 * Campo oculto `s` para los formularios GET de reportes (rango libre): conserva la serie elegida
 * de la gráfica al aplicar. Lee la dirección actual (la serie se cambia sin recargar); sin `?s=`
 * válido no agrega nada.
 */
export default function KeepSeriesInput() {
  const raw = useSearchParams().get("s");
  return isSeriesKey(raw) ? <input type="hidden" name="s" value={raw} /> : null;
}
