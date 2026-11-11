/** Resumen legible de cuántas opciones se eligen en un grupo (mínimo y máximo). */
export function describeSelection(min: number, max: number, locale: "es" | "en"): string {
  const es = locale === "es";
  if (min >= 1 && min === max) return es ? `Obligatorio, elige ${min}` : `Required, choose ${min}`;
  if (min >= 1) return es ? `Elige de ${min} a ${max}` : `Choose ${min} to ${max}`;
  return es ? `Opcional, hasta ${max}` : `Optional, up to ${max}`;
}
