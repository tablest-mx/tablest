// Cola de impresión (Impresión, revisión). Pura: sin DOM ni React; el marco oculto y los relojes
// los pone un "driver" (en el navegador, `print-manager.ts`; en las pruebas, uno falso).
//
// Reglas:
// - Un trabajo a la vez, en el orden en que se pidieron. Una impresión nueva NUNCA cancela la que
//   está cargando o imprimiendo: se encola detrás.
// - Un trabajo que ya avisó "done" deja su marco un momento (`lingerMs`) antes de quitarlo, para
//   que el sistema termine de tomar la hoja; el siguiente arranca enseguida.
// - Un trabajo fallido (error del ticket, no es un ticket, no avisó a tiempo) no se pierde: queda
//   en `failed` hasta que se reintenta o se descarta.

/** Señales del marco: las tres del ticket (`frame.ts`) más "not_ticket" (cargó otra página). */
export type FrameSignal = "ready" | "done" | "error" | "not_ticket";

export type PrintDriver = {
  /** Abre el ticket `url` en un marco oculto; `signal` recibe sus avisos. Devuelve cómo cerrarlo. */
  open(url: string, signal: (s: FrameSignal) => void): () => void;
  /** Reloj cancelable. */
  setTimer(fn: () => void, ms: number): () => void;
};

export type PrintJob = { id: number; url: string };

export type PrintQueueState = {
  /** Ruta del trabajo en curso, o null. */
  active: string | null;
  /** Rutas en espera, en orden. */
  pending: string[];
  /** Trabajos que no se pudieron imprimir (se reintentan o se descartan). */
  failed: PrintJob[];
};

export type PrintQueueOptions = {
  /** Máximo para que el ticket cargue y avise "ready". */
  readyMs: number;
  /** Máximo desde "ready" hasta "done" (sin modo kiosk, el diálogo de Chrome lo retiene). */
  printMs: number;
  /** Cuánto se deja el marco tras "done" antes de quitarlo. */
  lingerMs: number;
};

export const DEFAULT_PRINT_QUEUE_OPTIONS: PrintQueueOptions = {
  readyMs: 20000,
  printMs: 120000,
  lingerMs: 1500,
};

export type PrintQueue = {
  enqueue(url: string): void;
  /** Vuelve a encolar el fallido `id` (o todos, sin `id`). */
  retry(id?: number): void;
  /** Descarta el fallido `id` (o todos, sin `id`). */
  dismiss(id?: number): void;
  /** Instantánea inmutable: la misma referencia mientras nada cambie. */
  getState(): PrintQueueState;
  subscribe(listener: () => void): () => void;
};

export function createPrintQueue(
  driver: PrintDriver,
  options: PrintQueueOptions = DEFAULT_PRINT_QUEUE_OPTIONS,
): PrintQueue {
  let nextId = 1;
  const pending: PrintJob[] = [];
  let failed: PrintJob[] = [];
  let active: { job: PrintJob; close: () => void; cancelTimer: () => void } | null = null;
  let state: PrintQueueState = { active: null, pending: [], failed: [] };
  const listeners = new Set<() => void>();

  const publish = () => {
    state = { active: active?.job.url ?? null, pending: pending.map((j) => j.url), failed: [...failed] };
    for (const l of [...listeners]) l();
  };

  /** Termina el trabajo en curso (ok o fallido) y arranca el siguiente. */
  const finish = (ok: boolean) => {
    const cur = active;
    if (!cur) return;
    active = null;
    cur.cancelTimer();
    if (ok) {
      driver.setTimer(cur.close, options.lingerMs);
    } else {
      cur.close();
      failed = [...failed, cur.job];
    }
    startNext();
  };

  const startNext = () => {
    while (!active && pending.length > 0) {
      const job = pending.shift()!;
      const slot = { job, close: () => {}, cancelTimer: () => {} };
      active = slot;
      const mine = () => active === slot;
      slot.cancelTimer = driver.setTimer(() => mine() && finish(false), options.readyMs);
      try {
        slot.close = driver.open(job.url, (s) => {
          if (!mine()) return;
          if (s === "ready") {
            slot.cancelTimer();
            slot.cancelTimer = driver.setTimer(() => mine() && finish(false), options.printMs);
          } else if (s === "done") {
            finish(true);
          } else {
            finish(false);
          }
        });
      } catch {
        slot.cancelTimer();
        active = null;
        failed = [...failed, job];
      }
    }
    publish();
  };

  return {
    enqueue(url) {
      pending.push({ id: nextId++, url });
      startNext();
    },
    retry(id) {
      const again = failed.filter((j) => id === undefined || j.id === id);
      if (again.length === 0) return;
      failed = failed.filter((j) => !again.includes(j));
      pending.push(...again);
      startNext();
    },
    dismiss(id) {
      const before = failed.length;
      failed = failed.filter((j) => id !== undefined && j.id !== id);
      if (failed.length !== before) publish();
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
