import type { CSSProperties, ReactNode } from "react";

/** Máximo escalón del retardo: con el paso de globals.css (30 ms) el último entra a los 180 ms. */
const MAX_STEP = 6;

/**
 * Entrada suave de un elemento de lista o tarjeta (opacidad y 6 px de desplazamiento). `index`
 * escalona la entrada; con "reducir movimiento" la clase no hace nada y todo se ve de golpe.
 */
export default function Reveal({
  as: Tag = "div",
  index = 0,
  className,
  children,
}: {
  as?: "div" | "li" | "section";
  index?: number;
  className?: string;
  children: ReactNode;
}) {
  const step = Math.min(MAX_STEP, Math.max(0, Math.floor(index)));
  const style = { "--reveal-i": step } as CSSProperties;
  return (
    <Tag className={className ? `reveal ${className}` : "reveal"} style={style}>
      {children}
    </Tag>
  );
}
