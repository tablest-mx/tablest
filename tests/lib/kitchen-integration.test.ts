import { describe, expect, it } from "vitest";
import {
  parseRoundStates,
  roundBadge,
  ROUND_BADGE_KEYS,
  shouldPrintSentRound,
  type AccountKitchen,
} from "@/lib/kitchen/integration";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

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

describe("shouldPrintSentRound (lo que hizo la base decide la impresión)", () => {
  const k = (mode: AccountKitchen["mode"], rounds: AccountKitchen["rounds"]): AccountKitchen => ({ mode, rounds });

  it("la ronda enviada tiene fila de cocina: llegó a la tablet, no se imprime", () => {
    expect(shouldPrintSentRound(k("screen", [{ round: 2, status: "new" }]), 2)).toBe(false);
  });

  it("sin fila para esa ronda: se imprime (la base la envió en modalidad impresora)", () => {
    expect(shouldPrintSentRound(k("printer", []), 1)).toBe(true);
    expect(shouldPrintSentRound(k("screen", [{ round: 1, status: "ready" }]), 2)).toBe(true);
  });

  it("la modalidad leída DESPUÉS no cuenta: cambió a tablet tras enviar en impresora → se imprime", () => {
    expect(shouldPrintSentRound(k("screen", []), 3)).toBe(true);
  });

  it("cambió a impresora tras enviar en tablet → no se imprime (la ronda ya está en la tablet)", () => {
    expect(shouldPrintSentRound(k("printer", [{ round: 3, status: "new" }]), 3)).toBe(false);
  });

  it("sin lectura (falló) o ronda rara: se imprime", () => {
    expect(shouldPrintSentRound(null, 1)).toBe(true);
    expect(shouldPrintSentRound(undefined, 1)).toBe(true);
    expect(shouldPrintSentRound(k("screen", [{ round: 1, status: "new" }]), Number.NaN)).toBe(true);
  });
});
