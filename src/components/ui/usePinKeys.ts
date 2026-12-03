"use client";

import { useEffect, useRef } from "react";
import { keyTargetOf, pinKeyAction } from "@/lib/design/pin-keys";

type Handlers = {
  /** Si es false (enviando, confirmando, otra pantalla) no se escucha el teclado. */
  enabled: boolean;
  onDigit: (digit: string) => void;
  onBack: () => void;
  onClear: () => void;
  onSubmit: () => void;
};

/**
 * Deja escribir el PIN con el teclado físico además de las teclas en pantalla. Escucha en la ventana
 * para que siga funcionando después de tocar una tecla en pantalla (que se queda con el foco).
 */
export function usePinKeys(handlers: Handlers): void {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  const { enabled } = handlers;
  useEffect(() => {
    if (!enabled) return;
    const listener = (e: KeyboardEvent) => {
      const action = pinKeyAction(e, keyTargetOf(e.target));
      if (!action) return;
      e.preventDefault();
      const h = ref.current;
      if (action.type === "digit") h.onDigit(action.digit);
      else if (action.type === "back") h.onBack();
      else if (action.type === "clear") h.onClear();
      else h.onSubmit();
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [enabled]);
}
