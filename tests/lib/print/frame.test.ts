import { describe, expect, it } from "vitest";
import {
  cuentaUrl,
  comandaUrl,
  paidComandaUrl,
  parseVista,
  pruebaUrl,
  vistaUrl,
  parsePrintMessage,
  PRINT_MESSAGE,
  reciboUrl,
  reprintRounds,
} from "@/lib/print/frame";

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

describe("comanda al cobrar (sent_round)", () => {
  it("si el cobro mandó una ronda a cocina, da la ruta de su comanda", () => {
    expect(paidComandaUrl({ order_id: ID, sent_round: 3 })).toBe(comandaUrl(ID, 3));
  });
  it("sin ronda nueva (todo ya estaba enviado) no imprime nada", () => {
    expect(paidComandaUrl({ order_id: ID, sent_round: null })).toBeNull();
    expect(paidComandaUrl({ order_id: ID, sent_round: 0 })).toBeNull();
    expect(paidComandaUrl({ order_id: ID, sent_round: 1.5 })).toBeNull();
  });
});

describe("rondas que se pueden reimprimir", () => {
  it("solo rondas enviadas con al menos una línea activa, en orden", () => {
    const lines = [
      { status: "active" as const, round: 2 },
      { status: "void" as const, round: 1 },
      { status: "active" as const, round: null },
      { status: "active" as const, round: 2 },
      { status: "void" as const, round: 3 },
      { status: "active" as const, round: 3 },
      { status: "void" as const, round: 4 },
    ];
    expect(reprintRounds(lines)).toEqual([2, 3]);
    expect(reprintRounds([])).toEqual([]);
  });
});

describe("comanda reimpresa", () => {
  it("la reimpresión lo dice en la ruta; la primera impresión no", () => {
    expect(comandaUrl(ID, 3, { reprint: true })).toBe(`/imprimir/comanda/${ID}/3?reimpresa=1`);
    expect(comandaUrl(ID, 3)).toBe(`/imprimir/comanda/${ID}/3`);
    expect(paidComandaUrl({ order_id: ID, sent_round: 2 })).not.toContain("reimpresa");
  });
});

describe("vista previa (?vista=1)", () => {
  it("solo el valor exacto '1' la activa", () => {
    expect(parseVista("1")).toBe(true);
    expect(parseVista(["1"])).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", " 1", "11", ["0", "1"], []]) {
      expect(parseVista(v as string | string[] | undefined)).toBe(false);
    }
  });
  it("vistaUrl agrega vista=1 y conserva reimpresa y org", () => {
    expect(vistaUrl(reciboUrl(ID))).toBe(`/imprimir/recibo/${ID}?vista=1`);
    expect(vistaUrl(comandaUrl(ID, 2, { reprint: true }))).toBe(`/imprimir/comanda/${ID}/2?reimpresa=1&vista=1`);
    expect(vistaUrl(pruebaUrl(ID))).toBe(`/imprimir/prueba?org=${ID}&vista=1`);
  });
  it("vistaUrl no duplica el parametro", () => {
    expect(vistaUrl(vistaUrl(cuentaUrl(ID)))).toBe(`/imprimir/cuenta/${ID}?vista=1`);
  });
});
