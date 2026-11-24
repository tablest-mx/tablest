"use client";

import { useCallback, useEffect, useState } from "react";
import { isGroupOpen, NAV_STATE_KEY, parseNavState, serializeNavState, toggleGroup, type NavState } from "@/lib/nav/state";

/**
 * Grupos abiertos/cerrados del menú, recordados en el navegador. El primer render (servidor e
 * hidratación) usa solo el grupo activo; la elección guardada se lee después de hidratar. Si el
 * almacenamiento no sirve (modo privado, bloqueado) el menú funciona igual, sin recordar.
 */
export function useNavState(activeGroup: string | null) {
  const [state, setState] = useState<NavState>({});

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sincroniza con localStorage tras hidratar
      setState(parseNavState(localStorage.getItem(NAV_STATE_KEY)));
    } catch {}
  }, []);

  const toggle = useCallback(
    (id: string) => {
      const next = toggleGroup(state, id, activeGroup);
      setState(next);
      try {
        localStorage.setItem(NAV_STATE_KEY, serializeNavState(next));
      } catch {}
    },
    [state, activeGroup],
  );

  const isOpen = useCallback((id: string) => isGroupOpen(state, id, activeGroup), [state, activeGroup]);

  return { isOpen, toggle };
}
