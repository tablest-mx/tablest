"use client";

import { useRef } from "react";

/**
 * Un `requestId` por intento. Reintentar el MISMO envío (misma firma) reutiliza el id, así que si
 * falló la red el servidor no escribe dos veces; si cambian los datos, es otro intento. Al tener
 * éxito se llama `done()` y el siguiente envío estrena id.
 */
export function useAttempt() {
  const ref = useRef<{ sig: string; id: string } | null>(null);
  return {
    idFor(sig: string): string {
      if (ref.current?.sig !== sig) ref.current = { sig, id: crypto.randomUUID() };
      return ref.current.id;
    },
    done() {
      ref.current = null;
    },
  };
}
