// Estado puro de los grupos abiertos/cerrados del menú. Se guarda en el navegador (localStorage):
// cualquier valor ilegible se ignora, nunca rompe la pantalla.

export const NAV_STATE_KEY = "tablest.nav";

/** Elección explícita del usuario por grupo: `true` abierto, `false` cerrado. */
export type NavState = Record<string, boolean>;

/** Sin elección propia queda abierto solo el grupo de la pantalla actual. */
export function isGroupOpen(state: NavState, id: string, activeId: string | null): boolean {
  return Object.hasOwn(state, id) ? state[id] === true : id === activeId;
}

export function toggleGroup(state: NavState, id: string, activeId: string | null): NavState {
  return { ...state, [id]: !isGroupOpen(state, id, activeId) };
}

export function parseNavState(raw: string | null): NavState {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const out: NavState = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__proto__") continue;
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeNavState(state: NavState): string {
  return JSON.stringify(state);
}
