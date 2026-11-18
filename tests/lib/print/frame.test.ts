import { describe, expect, it } from "vitest";
import { cuentaUrl, comandaUrl, parsePrintMessage, PRINT_MESSAGE, reciboUrl } from "@/lib/print/frame";

const ID = "11111111-1111-4111-8111-111111111111";

describe("rutas de ticket", () => {
  it("arman la ruta de cada ticket", () => {
    expect(comandaUrl(ID, 3)).toBe(`/imprimir/comanda/${ID}/3`);
    expect(cuentaUrl(ID)).toBe(`/imprimir/cuenta/${ID}`);
    expect(reciboUrl(ID)).toBe(`/imprimir/recibo/${ID}`);
  });
});

describe("mensaje del ticket al marco", () => {
  it("acepta solo los estados conocidos", () => {
    for (const status of ["ready", "done", "error"] as const) {
      expect(parsePrintMessage({ type: PRINT_MESSAGE, status })).toBe(status);
    }
  });
  it("ignora cualquier otra cosa", () => {
    expect(parsePrintMessage(null)).toBeNull();
    expect(parsePrintMessage("done")).toBeNull();
    expect(parsePrintMessage({ type: "otro", status: "done" })).toBeNull();
    expect(parsePrintMessage({ type: PRINT_MESSAGE, status: "raro" })).toBeNull();
  });
});
