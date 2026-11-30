import { describe, expect, it } from "vitest";
import { createPrintQueue, type FrameSignal, type PrintDriver } from "@/lib/print/queue";
import { printAndWait } from "@/lib/print/queue-wait";

function fake() {
  const opened: { url: string; signal: (s: FrameSignal) => void }[] = [];
  const timers: (() => void)[] = [];
  const driver: PrintDriver = {
    open(url, signal) {
      opened.push({ url, signal });
      return () => {};
    },
    setTimer(fn) {
      timers.push(fn);
      return () => {};
    },
  };
  return { opened, queue: createPrintQueue(driver) };
}

describe("printAndWait", () => {
  it("resuelve 'done' cuando el marco avisa done", async () => {
    const { opened, queue } = fake();
    const p = printAndWait(queue, "/imprimir/comanda/a/1");
    opened[0].signal("ready");
    opened[0].signal("done");
    await expect(p).resolves.toBe("done");
  });

  it("resuelve 'error' si el marco avisa error y retira el fallo de la cola local (la pantalla ya lo muestra)", async () => {
    const { opened, queue } = fake();
    const p = printAndWait(queue, "/imprimir/comanda/a/1");
    opened[0].signal("error");
    await expect(p).resolves.toBe("error");
    expect(queue.getState().failed).toEqual([]);
  });

  it("un fallo anterior con la misma ruta no cuenta como el de ahora", async () => {
    const { opened, queue } = fake();
    queue.enqueue("/x");
    opened[0].signal("error");
    expect(queue.getState().failed).toHaveLength(1);
    const p = printAndWait(queue, "/x");
    opened[1].signal("done");
    await expect(p).resolves.toBe("done");
    expect(queue.getState().failed).toHaveLength(1);
  });

  it("espera su turno detrás de otros trabajos de la cola local", async () => {
    const { opened, queue } = fake();
    queue.enqueue("/otro");
    let settled = false;
    const p = printAndWait(queue, "/mio").then((r) => ((settled = true), r));
    await Promise.resolve();
    expect(settled).toBe(false);
    opened[0].signal("done");
    opened[1].signal("done");
    await expect(p).resolves.toBe("done");
  });
});
