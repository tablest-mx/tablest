// Ciclo de la estación de impresión (Etapa 1). Puro: sin React, DOM ni red; quien lo monta le da
// las operaciones (acciones de servidor y la cola local de impresión) y los relojes.
//
// Reglas:
// - Un trabajo a la vez: se reclama de uno en uno (`limit` 1) y no se pide otro hasta cerrar el actual,
//   así nunca queda reclamado algo que esta pestaña no esté imprimiendo.
// - Nunca se imprime algo que no se reclamó: la única fuente de trabajos es `claim`.
// - Pestaña oculta: ni se reclama ni se avisa que la estación está en línea (sería mentir: el
//   navegador puede no imprimir en segundo plano); al reactivarse se late y se reclama enseguida.

import { jobUrl, type PrintJob } from "./jobs";
import type { R } from "./stations-service";

export type RunnerDeps = {
  claim: () => Promise<R<PrintJob[]>>;
  /** Imprime la ruta en la cola local y espera el aviso del marco ("done"/"error"). */
  print: (url: string) => Promise<"done" | "error">;
  markDone: (jobId: string) => Promise<R<null>>;
  markFailed: (jobId: string, error: string) => Promise<R<null>>;
  retry: (jobId: string) => Promise<R<null>>;
  heartbeat: () => Promise<R<null>>;
  now: () => number;
};

export type RunnerState = {
  /** Hay un trabajo reclamado en curso. */
  busy: boolean;
  /** Pestaña oculta: no reclama ni late. */
  paused: boolean;
  /** "error" si el último latido o reclamo no llegó al servidor. */
  connection: "ok" | "error";
  lastPrinted: { jobId: string; round: number; at: number } | null;
  /** Trabajos que fallaron al imprimir y esperan "Reintentar". */
  errors: { jobId: string; round: number }[];
  /** Cuántos trabajos ha impreso esta pestaña. */
  printedCount: number;
};

export type StationRunner = {
  poll(): Promise<void>;
  beat(): Promise<void>;
  setVisible(visible: boolean): void;
  stop(): void;
  retryError(jobId: string): Promise<void>;
  getState(): RunnerState;
  subscribe(listener: () => void): () => void;
};

export const POLL_MS = 5_000;
export const HEARTBEAT_MS = 15_000;
const ATTEMPTS = 3;
const PRINT_ERROR = "print_failed";

export function createStationRunner(deps: RunnerDeps): StationRunner {
  let visible = true;
  let stopped = false;
  let polling = false;
  let state: RunnerState = {
    busy: false,
    paused: false,
    connection: "ok",
    lastPrinted: null,
    errors: [],
    printedCount: 0,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<RunnerState>) => {
    state = { ...state, ...patch };
    for (const l of [...listeners]) l();
  };
  const active = () => visible && !stopped;
  const sync = (r: { ok: boolean }) => {
    const connection = r.ok ? "ok" : "error";
    if (connection !== state.connection) set({ connection });
  };

  async function attempt(fn: () => Promise<R<null>>): Promise<boolean> {
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        if ((await fn()).ok) return true;
      } catch {
        // se reintenta
      }
    }
    return false;
  }

  async function handle(job: PrintJob): Promise<void> {
    set({ busy: true });
    let result: "done" | "error";
    try {
      result = await deps.print(jobUrl(job));
    } catch {
      result = "error";
    }
    if (result === "done") {
      // Ya salió el papel: avisar "hecho" varias veces; nunca se reimprime desde aquí.
      await attempt(() => deps.markDone(job.jobId));
      set({
        busy: false,
        lastPrinted: { jobId: job.jobId, round: job.round, at: deps.now() },
        printedCount: state.printedCount + 1,
      });
    } else {
      await attempt(() => deps.markFailed(job.jobId, PRINT_ERROR));
      set({ busy: false, errors: [...state.errors, { jobId: job.jobId, round: job.round }] });
    }
  }

  const runner: StationRunner = {
    async poll() {
      if (!active() || polling) return;
      polling = true;
      try {
        while (active()) {
          let r: R<PrintJob[]>;
          try {
            r = await deps.claim();
          } catch {
            set({ connection: "error" });
            return;
          }
          sync(r);
          if (!r.ok || r.data.length === 0) return;
          await handle(r.data[0]);
        }
      } finally {
        polling = false;
      }
    },
    async beat() {
      if (!active()) return;
      try {
        sync(await deps.heartbeat());
      } catch {
        set({ connection: "error" });
      }
    },
    setVisible(v) {
      if (visible === v) return;
      visible = v;
      set({ paused: !v });
      if (v) void runner.beat().then(() => runner.poll());
    },
    stop() {
      stopped = true;
    },
    async retryError(jobId) {
      if (!state.errors.some((e) => e.jobId === jobId)) return;
      let accepted = false;
      try {
        accepted = (await deps.retry(jobId)).ok;
      } catch {
        accepted = false;
      }
      if (accepted) set({ errors: state.errors.filter((e) => e.jobId !== jobId) });
    },
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
  return runner;
}
