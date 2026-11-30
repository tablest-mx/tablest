import { describe, expect, it, vi } from "vitest";
import type { PrintJob } from "@/lib/print/jobs";
import { createStationRunner, type RunnerDeps } from "@/lib/print/station-runner";

const J = (n: number, over: Partial<PrintJob> = {}): PrintJob => ({
  jobId: `00000000-0000-4000-8000-00000000000${n}`,
  kind: "comanda",
  orderId: "00000000-0000-4000-8000-0000000000aa",
  round: n,
  reprint: false,
  ...over,
});
const ok = <T,>(data: T) => ({ ok: true as const, data });

function make(over: Partial<RunnerDeps> = {}) {
  const deps: RunnerDeps = {
    claim: vi.fn(async () => ok<PrintJob[]>([])),
    print: vi.fn(async () => "done" as const),
    markDone: vi.fn(async () => ok(null)),
    markFailed: vi.fn(async () => ok(null)),
    retry: vi.fn(async () => ok(null)),
    heartbeat: vi.fn(async () => ok(null)),
    now: () => 1000,
    ...over,
  };
  return { deps, runner: createStationRunner(deps) };
}

describe("StationRunner", () => {
  it("sin trabajos no imprime nada", async () => {
    const { deps, runner } = make();
    await runner.poll();
    expect(deps.claim).toHaveBeenCalledTimes(1);
    expect(deps.print).not.toHaveBeenCalled();
  });

  it("reclama, imprime la URL del trabajo y marca hecho, de uno en uno hasta vaciar", async () => {
    const queue = [[J(1)], [J(2, { reprint: true })], []];
    const order: string[] = [];
    const { deps, runner } = make({
      claim: vi.fn(async () => ok(queue.shift() ?? [])),
      print: vi.fn(async (url: string) => {
        order.push(`print ${url}`);
        return "done" as const;
      }),
      markDone: vi.fn(async (id: string) => {
        order.push(`done ${id.slice(-1)}`);
        return ok(null);
      }),
    });
    await runner.poll();
    expect(order).toEqual([
      "print /imprimir/comanda/00000000-0000-4000-8000-0000000000aa/1",
      "done 1",
      "print /imprimir/comanda/00000000-0000-4000-8000-0000000000aa/2?reimpresa=1",
      "done 2",
    ]);
    expect(deps.claim).toHaveBeenCalledTimes(3);
    const s = runner.getState();
    expect(s.lastPrinted).toEqual({ jobId: J(2).jobId, round: 2, at: 1000 });
    expect(s.busy).toBe(false);
    expect(s.errors).toEqual([]);
  });

  it("no reclama dos veces a la vez (poll reentrante)", async () => {
    let release: (v: "done") => void = () => {};
    const { deps, runner } = make({
      claim: vi.fn().mockResolvedValueOnce(ok([J(1)])).mockResolvedValue(ok([])),
      print: vi.fn(() => new Promise<"done">((r) => (release = r))),
    });
    const first = runner.poll();
    await vi.waitFor(() => expect(deps.print).toHaveBeenCalled());
    await runner.poll();
    expect(deps.claim).toHaveBeenCalledTimes(1);
    release("done");
    await first;
    expect(deps.markDone).toHaveBeenCalledTimes(1);
  });

  it("si la impresión falla, marca fallido y lo deja en la lista; sigue con el siguiente", async () => {
    const queue = [[J(1)], [J(2)], []];
    const results = ["error", "done"] as const;
    let i = 0;
    const { deps, runner } = make({
      claim: vi.fn(async () => ok(queue.shift() ?? [])),
      print: vi.fn(async () => results[i++]),
    });
    await runner.poll();
    expect(deps.markFailed).toHaveBeenCalledWith(J(1).jobId, expect.any(String));
    expect(deps.markDone).toHaveBeenCalledWith(J(2).jobId);
    expect(runner.getState().errors).toEqual([{ jobId: J(1).jobId, round: 1 }]);
  });

  it("Reintentar: llama a retry y quita el error solo si la base lo aceptó", async () => {
    const { deps, runner } = make({
      claim: vi.fn().mockResolvedValueOnce(ok([J(1)])).mockResolvedValue(ok([])),
      print: vi.fn(async () => "error" as const),
      retry: vi.fn().mockResolvedValueOnce({ ok: false, error: "failed" }).mockResolvedValueOnce(ok(null)),
    });
    await runner.poll();
    await runner.retryError(J(1).jobId);
    expect(runner.getState().errors).toHaveLength(1);
    await runner.retryError(J(1).jobId);
    expect(deps.retry).toHaveBeenCalledWith(J(1).jobId);
    expect(runner.getState().errors).toEqual([]);
    await runner.retryError("00000000-0000-4000-8000-0000000000ff");
    expect(deps.retry).toHaveBeenCalledTimes(2);
  });

  it("pestaña oculta: no reclama ni late; al reactivarse late y reclama enseguida", async () => {
    const { deps, runner } = make();
    runner.setVisible(false);
    await runner.poll();
    await runner.beat();
    expect(deps.claim).not.toHaveBeenCalled();
    expect(deps.heartbeat).not.toHaveBeenCalled();
    expect(runner.getState().paused).toBe(true);
    runner.setVisible(true);
    await vi.waitFor(() => expect(deps.claim).toHaveBeenCalledTimes(1));
    expect(deps.heartbeat).toHaveBeenCalledTimes(1);
    expect(runner.getState().paused).toBe(false);
  });

  it("tras stop() ya no reclama ni late", async () => {
    const { deps, runner } = make();
    runner.stop();
    await runner.poll();
    await runner.beat();
    expect(deps.claim).not.toHaveBeenCalled();
    expect(deps.heartbeat).not.toHaveBeenCalled();
  });

  it("si reclamar falla, queda sin conexión y no imprime; se recupera al siguiente ciclo", async () => {
    const { deps, runner } = make({
      claim: vi.fn().mockResolvedValueOnce({ ok: false, error: "failed" }).mockResolvedValue(ok([])),
    });
    await runner.poll();
    expect(runner.getState().connection).toBe("error");
    expect(deps.print).not.toHaveBeenCalled();
    await runner.poll();
    expect(runner.getState().connection).toBe("ok");
  });

  it("claim lanzando una excepción no rompe el ciclo", async () => {
    const { runner } = make({ claim: vi.fn().mockRejectedValue(new Error("red")) });
    await expect(runner.poll()).resolves.toBeUndefined();
    expect(runner.getState().connection).toBe("error");
    expect(runner.getState().busy).toBe(false);
  });

  it("si 'hecho' no se pudo avisar, reintenta y no reimprime", async () => {
    const { deps, runner } = make({
      claim: vi.fn().mockResolvedValueOnce(ok([J(1)])).mockResolvedValue(ok([])),
      markDone: vi.fn().mockResolvedValueOnce({ ok: false, error: "failed" }).mockResolvedValueOnce(ok(null)),
    });
    await runner.poll();
    expect(deps.markDone).toHaveBeenCalledTimes(2);
    expect(deps.print).toHaveBeenCalledTimes(1);
  });

  it("avisa a los suscriptores en cada cambio y deja de hacerlo al cancelar", async () => {
    const { runner } = make({ claim: vi.fn().mockResolvedValueOnce(ok([J(1)])).mockResolvedValue(ok([])) });
    const fn = vi.fn();
    const off = runner.subscribe(fn);
    await runner.poll();
    expect(fn).toHaveBeenCalled();
    const n = fn.mock.calls.length;
    off();
    await runner.beat();
    expect(fn.mock.calls.length).toBe(n);
  });

  it("el latido fallido deja la conexión en error", async () => {
    const { runner } = make({ heartbeat: vi.fn().mockResolvedValue({ ok: false, error: "failed" }) });
    await runner.beat();
    expect(runner.getState().connection).toBe("error");
  });
});
