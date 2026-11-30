import { describe, expect, it } from "vitest";
import { createReprintRequests } from "@/lib/print/reprint-request";

describe("createReprintRequests (un requestId por clic, reutilizado al reintentar)", () => {
  it("cada ronda recibe su id y se reutiliza hasta confirmar", () => {
    let n = 0;
    const r = createReprintRequests(() => `id-${++n}`);
    const a = r.take(1);
    expect(r.take(1)).toBe(a); // reintento tras un fallo: mismo id
    expect(r.take(2)).not.toBe(a);
    r.settle(1); // el servidor aceptó: el siguiente clic es una reimpresión nueva
    expect(r.take(1)).not.toBe(a);
  });
  it("settle de una ronda sin id no falla", () => {
    const r = createReprintRequests(() => "x");
    expect(() => r.settle(9)).not.toThrow();
  });
});
