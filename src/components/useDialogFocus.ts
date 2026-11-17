"use client";

import { useEffect, useRef, type RefObject } from "react";
import { isTabbable, nextFocusIndex } from "@/lib/design/focus-trap";

const CANDIDATES =
  "a[href],area[href],button,input:not([type=hidden]),select,textarea,summary,iframe,[contenteditable=''],[contenteditable='true'],[tabindex]";

/** Controles a los que llega Tab dentro de `root`, en orden del documento. */
function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CANDIDATES)].filter((el) => {
    const style = getComputedStyle(el);
    return isTabbable({
      disabled: el.matches(":disabled"),
      hidden: el.closest("[hidden],[inert]") !== null,
      tabIndex: el.tabIndex,
      visible: el.getClientRects().length > 0 && style.visibility !== "hidden",
    });
  });
}

/**
 * Mantiene el foco dentro de `root`: Tab desde el último vuelve al primero y Mayús+Tab al revés.
 * Ignora las teclas que vienen de otro diálogo anidado dentro de `root` (ese atrapa las suyas).
 */
export function trapTabKey(e: KeyboardEvent, root: HTMLElement): void {
  if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target && target !== root && target.closest('[role="dialog"]') !== root) return;
  const items = tabbables(root);
  const active = document.activeElement;
  const current = active instanceof HTMLElement ? items.indexOf(active) : -1;
  const next = nextFocusIndex(items.length, current, e.shiftKey);
  if (next === null) return;
  e.preventDefault();
  (next === -1 ? root : items[next]).focus();
}

/**
 * Foco de un diálogo modal: al montarse el foco entra al contenedor (que debe llevar
 * `tabIndex={-1}`), Tab y Mayús+Tab quedan atrapados dentro (`trapTabKey`) y al desmontarse el
 * foco vuelve a lo que lo tenía, normalmente el botón que lo abrió.
 */
export function useDialogFocus<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const root = ref.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (root) trapTabKey(e, root);
    };
    root?.addEventListener("keydown", onKey);
    return () => {
      root?.removeEventListener("keydown", onKey);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
