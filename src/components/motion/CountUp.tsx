"use client";

import { useLocale } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { formatCents } from "@/lib/catalog/money";
import { COUNT_UP_MS, countUpValue } from "@/lib/motion/count-up";
import { prefersReducedMotion } from "@/lib/motion/reduced";

/**
 * Número que cuenta hacia arriba (solo en reportes y tablero). El valor FINAL siempre está en
 * texto: es lo que se renderiza en el servidor y lo que leen los lectores de pantalla (`sr-only`);
 * la parte que se mueve va con `aria-hidden`. Con "reducir movimiento" no hay conteo. `kind`:
 * "money" (centavos) o "count" (entero), en vez de una función de formato, para poder usarlo desde
 * un Server Component.
 */
export default function CountUp({ value, kind, className }: { value: number; kind: "money" | "count"; className?: string }) {
  const locale = useLocale() === "en" ? "en" : "es";
  const target = Math.round(value);
  // Cuadro actual de la animación; solo vale mientras su destino sea el valor de ahora.
  const [frame, setFrame] = useState<{ target: number; value: number } | null>(null);
  // Desde dónde arranca el siguiente conteo: 0 la primera vez, el último valor mostrado después.
  const last = useRef(0);

  useEffect(() => {
    if (prefersReducedMotion()) {
      last.current = target;
      return;
    }
    const start = last.current;
    if (start === target) return;
    const t0 = performance.now();
    let id = 0;
    const tick = (now: number) => {
      const t = (now - t0) / COUNT_UP_MS;
      const v = countUpValue(start, target, t);
      last.current = v;
      setFrame({ target, value: v });
      if (t < 1) id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [target]);

  const shown = frame && frame.target === target ? frame.value : target;
  const text = (n: number) => (kind === "money" ? formatCents(n, locale) : String(n));
  return (
    <span className={className ? `tnum ${className}` : "tnum"}>
      <span aria-hidden="true">{text(shown)}</span>
      <span className="sr-only">{text(target)}</span>
    </span>
  );
}
