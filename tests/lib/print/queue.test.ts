import { describe, expect, it } from "vitest";
import { createPrintQueue, type FrameSignal, type PrintDriver } from "@/lib/print/queue";

/** Driver falso: registra marcos abiertos/cerrados y deja disparar señales y relojes a mano. */
function fakeDriver() {
  const frames: { url: string; signal: (s: FrameSignal) => void; closed: boolean }[] = [];
  const timers: { fn: () => void; ms: number; cancelled: boolean; fired: boolean }[] = [];
  const driver: PrintDriver = {
    open(url, signal) {
      const f = { url, signal, closed: false };
      frames.push(f);
      return () => {
        f.closed = true;
      };
    },
    setTimer(fn, ms) {
      const t = { fn, ms, cancelled: false, fired: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
  };
  /** Dispara los relojes vivos de `ms` milisegundos. */
  const fire = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.cancelled && !x.fired)) {
      t.fired = true;
      t.fn();
    }
  };
  const open = () => frames.filter((f) => !f.closed);
  return { driver, frames, timers, fire, open };
}

const OPTS = { readyMs: 100, printMs: 200, lingerMs: 10 };

describe("cola de impresión", () => {
  it("imprime un trabajo y quita su marco solo un momento después de terminar", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/a");
    expect(d.frames.map((f) => f.url)).toEqual(["/a"]);
    expect(q.getState().active).toBe("/a");
    d.frames[0].signal("ready");
    d.frames[0].signal("done");
    expect(d.frames[0].closed).toBe(false);
    d.fire(OPTS.lingerMs);
    expect(d.frames[0].closed).toBe(true);
    expect(q.getState()).toMatchObject({ active: null, pending: [], failed: [] });
  });

  it("una impresión nueva NO cancela la que está cargando: se encola en orden", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/comanda");
    q.enqueue("/cuenta");
    q.enqueue("/recibo");
    expect(d.frames.map((f) => f.url)).toEqual(["/comanda"]);
    expect(d.frames[0].closed).toBe(false);
    expect(q.getState().pending).toEqual(["/cuenta", "/recibo"]);

    d.frames[0].signal("ready");
    d.frames[0].signal("done");
    expect(d.frames.map((f) => f.url)).toEqual(["/comanda", "/cuenta"]);
    d.frames[1].signal("ready");
    d.frames[1].signal("done");
    d.frames[2].signal("ready");
    d.frames[2].signal("done");
    d.fire(OPTS.lingerMs);
    expect(d.open()).toEqual([]);
    expect(q.getState()).toMatchObject({ active: null, pending: [], failed: [] });
  });

  it("si el ticket avisa error o no es un ticket, el trabajo queda fallido y sigue el siguiente", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/a");
    q.enqueue("/b");
    d.frames[0].signal("error");
    expect(d.frames[0].closed).toBe(true);
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a"]);
    expect(q.getState().active).toBe("/b");
    d.frames[1].signal("not_ticket");
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a", "/b"]);
    expect(q.getState().active).toBeNull();
  });

  it("si no avisa a tiempo que va a imprimir, falla; si avisó, espera más (el diálogo bloquea)", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/a");
    d.fire(OPTS.readyMs);
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a"]);

    q.enqueue("/b");
    d.frames[1].signal("ready");
    d.fire(OPTS.readyMs); // ya cancelado: no hace nada
    expect(q.getState().active).toBe("/b");
    d.fire(OPTS.printMs);
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a", "/b"]);
  });

  it("las señales de un marco ya resuelto se ignoran", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/a");
    d.frames[0].signal("ready");
    d.frames[0].signal("done");
    d.frames[0].signal("error");
    expect(q.getState().failed).toEqual([]);
  });

  it("reintentar vuelve a encolar los fallidos (sin perderlos) y descartar los quita", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    q.enqueue("/a");
    d.frames[0].signal("error");
    q.enqueue("/b");
    d.frames[1].signal("error");
    q.retry();
    expect(q.getState().failed).toEqual([]);
    expect(q.getState().active).toBe("/a");
    expect(q.getState().pending).toEqual(["/b"]);
    d.frames[2].signal("error");
    d.frames[3].signal("ready");
    d.frames[3].signal("done");
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a"]);
    q.dismiss();
    expect(q.getState().failed).toEqual([]);
  });

  it("avisa a los suscriptores y da la misma instantánea mientras nada cambia", () => {
    const d = fakeDriver();
    const q = createPrintQueue(d.driver, OPTS);
    let calls = 0;
    const off = q.subscribe(() => calls++);
    const s0 = q.getState();
    expect(q.getState()).toBe(s0);
    q.enqueue("/a");
    expect(calls).toBeGreaterThan(0);
    expect(q.getState()).not.toBe(s0);
    off();
    const before = calls;
    d.frames[0].signal("error");
    expect(calls).toBe(before);
  });

  it("si abrir el marco falla, el trabajo queda fallido y la cola sigue", () => {
    const d = fakeDriver();
    let first = true;
    const driver: PrintDriver = {
      ...d.driver,
      open(url, signal) {
        if (first) {
          first = false;
          throw new Error("sin documento");
        }
        return d.driver.open(url, signal);
      },
    };
    const q = createPrintQueue(driver, OPTS);
    q.enqueue("/a");
    q.enqueue("/b");
    expect(q.getState().failed.map((j) => j.url)).toEqual(["/a"]);
    expect(q.getState().active).toBe("/b");
  });
});
