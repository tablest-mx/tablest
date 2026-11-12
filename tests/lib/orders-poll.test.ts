import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPoller } from "@/lib/orders/poll";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createPoller", () => {
  it("corre cada intervalo y no corre antes de start()", async () => {
    const fn = vi.fn(async () => {});
    const p = createPoller(fn, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).not.toHaveBeenCalled();
    p.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(fn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fn).toHaveBeenCalledTimes(3);
    p.stop();
  });

  it("nunca se traslapa: una corrida lenta bloquea la siguiente", async () => {
    let active = 0;
    let maxActive = 0;
    const fn = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 3500));
      active--;
    });
    const p = createPoller(fn, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(1000); // arranca la primera
    p.refreshNow(); // pide otra mientras corre
    await vi.advanceTimersByTimeAsync(10_000);
    expect(maxActive).toBe(1);
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(2);
    p.stop();
  });

  it("stop() evita corridas futuras, incluso la que ya estaba programada", async () => {
    const fn = vi.fn(async () => {});
    const p = createPoller(fn, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    p.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fn).toHaveBeenCalledTimes(1);
    p.refreshNow(); // detenido: no hace nada
    await vi.advanceTimersByTimeAsync(10);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("stop() durante una corrida no programa la siguiente", async () => {
    const fn = vi.fn(() => new Promise<void>((r) => setTimeout(r, 500)));
    const p = createPoller(fn, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(1000);
    p.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("tras un error espera más (retroceso) y se recupera con un éxito", async () => {
    let fail = true;
    const fn = vi.fn(async () => {
      if (fail) throw new Error("red caída");
    });
    const p = createPoller(fn, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    // Tras el primer error la espera es mayor que el intervalo normal.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(2);
    // El segundo error espera aún más.
    await vi.advanceTimersByTimeAsync(3000);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(3);
    fail = false;
    await vi.advanceTimersByTimeAsync(8000);
    const afterOk = fn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn.mock.calls.length).toBe(afterOk + 1); // otra vez cada intervalo
    p.stop();
  });

  it("refreshNow() corre de inmediato y reinicia la cuenta", async () => {
    const fn = vi.fn(async () => {});
    const p = createPoller(fn, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(500);
    p.refreshNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it("start() es idempotente", async () => {
    const fn = vi.fn(async () => {});
    const p = createPoller(fn, 1000);
    p.start();
    p.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    p.stop();
  });
});
