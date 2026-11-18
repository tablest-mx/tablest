"use client";

import { useEffect, useRef } from "react";
import { lockAction } from "@/app/caja/actions";

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/**
 * Bloqueo por inactividad de la caja. Tras `timeoutMs` sin tocar ratón, teclado ni
 * pantalla llama a `lockAction`, que cierra la sesión EN EL SERVIDOR y manda a la
 * pantalla de PIN. Este componente solo decide cuándo; no oculta nada por sí mismo.
 */
export default function IdleLock({ timeoutMs }: { timeoutMs: number }) {
  const lastActivity = useRef(0);
  const locking = useRef(false);

  useEffect(() => {
    lastActivity.current = Date.now();

    const lockIfIdle = () => {
      if (locking.current) return;
      if (Date.now() - lastActivity.current < timeoutMs) return;
      locking.current = true;
      void lockAction().catch(() => {
        // Si la llamada falla (sin red), se reintenta en la siguiente revisión.
        locking.current = false;
      });
    };
    const onActivity = () => {
      lastActivity.current = Date.now();
    };
    // Al volver a la pestaña los temporizadores pueden haberse dormido: se revisa ya.
    const onVisible = () => {
      if (document.visibilityState === "visible") lockIfIdle();
    };

    const interval = window.setInterval(lockIfIdle, 1000);
    // `timeoutMs` 0: la sesión ya no debe seguir abierta (equipo eliminado); se cierra ya.
    if (timeoutMs <= 0) lockIfIdle();
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, onActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [timeoutMs]);

  return null;
}
