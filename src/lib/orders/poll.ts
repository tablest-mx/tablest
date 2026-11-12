// Refresco periódico. Es el ÚNICO lugar que sabe cómo se mantienen frescas las pantallas de
// caja: hoy es sondeo; mañana se reemplaza por Realtime sin tocar a los componentes.
// Puro (sin React ni DOM): se prueba con temporizadores falsos.
//
// OJO: la primera corrida ocurre DESPUÉS del intervalo, no al arrancar. Las pantallas cargan sus
// datos iniciales al renderizar (en el servidor) y reciben el sondeo solo para mantenerse al día.
// Además, el `fn` debe LANZAR cuando la acción devuelve `!ok` (no tragarse el error): solo así el
// sondeo cuenta el fallo y aplica el retroceso.

export type PollerDeps = {
  /** Reservado para pruebas; el sondeo no depende del reloj. */
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export type Poller = {
  /** Empieza a sondear: la primera corrida es dentro de `intervalMs`. Idempotente. */
  start(): void;
  /** Detiene todo; una corrida en curso termina pero no programa la siguiente. */
  stop(): void;
  /** Corre ya (si hay una en curso, otra apenas termine). No hace nada si está detenido. */
  refreshNow(): void;
};

const MAX_BACKOFF_MS = 60_000;

/**
 * Llama a `fn` cada `intervalMs` sin traslapar corridas. Tras un error espera el doble por
 * cada fallo seguido (con tope) y vuelve al intervalo normal con el primer éxito.
 */
export function createPoller(
  fn: () => Promise<void>,
  intervalMs: number,
  deps: PollerDeps = {},
): Poller {
  const setT = deps.setTimeout ?? ((f: () => void, ms: number) => globalThis.setTimeout(f, ms));
  const clearT = deps.clearTimeout ?? ((h: unknown) => globalThis.clearTimeout(h as never));

  let started = false;
  let running = false;
  let pending = false;
  let failures = 0;
  let handle: unknown = null;

  const clear = () => {
    if (handle !== null) clearT(handle);
    handle = null;
  };
  const schedule = () => {
    clear();
    const cap = Math.max(intervalMs, MAX_BACKOFF_MS);
    const wait = failures === 0 ? intervalMs : Math.min(intervalMs * 2 ** failures, cap);
    handle = setT(() => {
      handle = null;
      void run();
    }, wait);
  };

  async function run(): Promise<void> {
    if (!started) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      await fn();
      failures = 0;
    } catch {
      failures++;
    } finally {
      running = false;
    }
    if (!started) return;
    if (pending) {
      pending = false;
      clear();
      return run();
    }
    schedule();
  }

  return {
    start() {
      if (started) return;
      started = true;
      failures = 0;
      schedule();
    },
    stop() {
      started = false;
      pending = false;
      clear();
    },
    refreshNow() {
      if (!started) return;
      clear();
      void run();
    },
  };
}
