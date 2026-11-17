import type { KeyboardEvent } from "react";

/**
 * Flechas / Inicio / Fin sobre un grupo de botones con `role` radio o tab: mueve la selección y el
 * foco al vecino (el grupo da un solo punto de tabulación: el seleccionado).
 */
export function rovingKey(e: KeyboardEvent<HTMLElement>, index: number, count: number, select: (i: number) => void): void {
  let next = index;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % count;
  else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index - 1 + count) % count;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = count - 1;
  else return;
  e.preventDefault();
  select(next);
  const sibling = e.currentTarget.parentElement?.children[next];
  if (typeof HTMLElement !== "undefined" && sibling instanceof HTMLElement) sibling.focus();
}
