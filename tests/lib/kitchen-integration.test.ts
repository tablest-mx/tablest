import { describe, expect, it } from "vitest";
import {
  parseRoundStates,
  roundBadge,
  ROUND_BADGE_KEYS,
  shouldAutoPrintComanda,
  type AccountKitchen,
} from "@/lib/kitchen/integration";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

describe("shouldAutoPrintComanda (la modalidad decide la impresión)", () => {
  it("impresora: la comanda se imprime sola al enviar y al cobrar", () => {
    expect(shouldAutoPrintComanda("printer")).toBe(true);
  });
  it("tablet: no se imprime sola (la ronda llega a la pantalla de cocina)", () => {
    expect(shouldAutoPrintComanda("screen")).toBe(false);
  });
  it("lo desconocido imprime (mejor una comanda de más que una perdida)", () => {
    for (const bad of [undefined, null, "", "Screen", "tablet", 3]) {
      expect(shouldAutoPrintComanda(bad as never)).toBe(true);
    }
  });
});

describe("roundBadge (estado por ronda en la cuenta)", () => {
  const rounds = [
    { round: 1, status: "ready" as const },
    { round: 2, status: "preparing" as const },
    { round: 3, status: "new" as const },
  ];
  const k = (mode: AccountKitchen["mode"]): AccountKitchen => ({ mode, rounds });

  it("modalidad tablet: muestra el estado de cada ronda", () => {
    expect(roundBadge(k("screen"), 1)).toBe("ready");
    expect(roundBadge(k("screen"), 2)).toBe("preparing");
    expect(roundBadge(k("screen"), 3)).toBe("new");
  });
  it("modalidad impresora: nunca hay distintivo, aunque queden filas de antes", () => {
    for (const r of [1, 2, 3]) expect(roundBadge(k("printer"), r)).toBeNull();
  });
  it("una ronda sin fila (se envió impresa antes del cambio) no lleva distintivo", () => {
    expect(roundBadge(k("screen"), 9)).toBeNull();
  });
  it("sin lectura de cocina no hay distintivo", () => {
    expect(roundBadge(null, 1)).toBeNull();
  });
  it("cada distintivo tiene texto en es y en", () => {
    for (const m of [es, en] as Record<string, unknown>[]) {
      const labels = (m.caja as { account: { lines: { roundStatus: Record<string, string> } } }).account.lines.roundStatus;
      for (const key of ROUND_BADGE_KEYS) expect(typeof labels[key], key).toBe("string");
    }
  });
});

describe("parseRoundStates", () => {
  it("se queda con las filas bien formadas y sin duplicar rondas", () => {
    expect(
      parseRoundStates([
        { round: 1, status: "new" },
        { round: 2, status: "ready" },
        { round: 2, status: "preparing" },
        { round: 0, status: "new" },
        { round: 3, status: "cooking" },
        { round: "4", status: "new" },
        null,
        "x",
      ]),
    ).toEqual([
      { round: 1, status: "new" },
      { round: 2, status: "ready" },
    ]);
  });
  it("lo que no es un arreglo es vacío", () => {
    expect(parseRoundStates(null)).toEqual([]);
    expect(parseRoundStates({})).toEqual([]);
  });
});
