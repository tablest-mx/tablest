// Puente entre el ciclo de la estación y la cola local de impresión: encola una ruta y espera a
// saber cómo terminó ("done" o "error"). La cola no avisa por trabajo; se deduce de su estado: la
// ruta sale de `active`/`pending` y, si apareció un fallido NUEVO con esa ruta, falló.
// La estación reclama de uno en uno, así que la ruta es única en vuelo.

import type { PrintQueue } from "./queue";

export function printAndWait(queue: PrintQueue, url: string): Promise<"done" | "error"> {
  const failedBefore = new Set(queue.getState().failed.filter((j) => j.url === url).map((j) => j.id));
  return new Promise((resolve) => {
    let off = () => {};
    let finished = false;
    const check = () => {
      if (finished) return;
      const s = queue.getState();
      if (s.active === url || s.pending.includes(url)) return;
      finished = true;
      off();
      const fresh = s.failed.filter((j) => j.url === url && !failedBefore.has(j.id));
      for (const j of fresh) queue.dismiss(j.id);
      resolve(fresh.length > 0 ? "error" : "done");
    };
    off = queue.subscribe(check);
    queue.enqueue(url);
    check();
  });
}
