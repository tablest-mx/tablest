"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * Foco de un diálogo modal: al montarse el foco entra al contenedor (que debe llevar
 * `tabIndex={-1}`) y al desmontarse vuelve a lo que lo tenía, normalmente el botón que lo abrió.
 * No atrapa el foco: es lo mínimo para que un teclado o un lector de pantalla no se queden en
 * la página de atrás.
 */
export function useDialogFocus<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
