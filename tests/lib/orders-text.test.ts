import { describe, expect, it } from "vitest";
import { hasControlChars } from "@/lib/orders/text";
import { buildCloseInput, noteError, previewTipShares, prorate } from "@/lib/orders/shift-view";
import { authGoneSubject, reasonError } from "@/lib/orders/account-state";
import type { TipConfig } from "@/lib/orders/tips";

describe("hasControlChars", () => {
  it("detecta tabulador, salto de línea, nulo y C1; acepta texto normal", () => {
    for (const bad of ["a\tb", "a\nb", "a\rb", "a\u0000b", "a\u007fb", "a\u0085b"]) {
      expect(hasControlChars(bad)).toBe(true);
    }
    for (const ok of ["", "Cliente frecuente", "café ñ — 10 %", "a b"]) {
      expect(hasControlChars(ok)).toBe(false);
    }
  });
});

describe("nota del corte", () => {
  const cfg: TipConfig = { mode: "business", areas: [] };
  const text = { cash: "10", card: "0", transfer: "0" };
  it("noteError rechaza control y acepta vacío o texto normal", () => {
    expect(noteError("sobró\tuna moneda")).toBe("control");
    expect(noteError("línea 1\nlínea 2")).toBe("control");
    expect(noteError("")).toBeNull();
    expect(noteError("todo bien")).toBeNull();
  });
  it("buildCloseInput no arma el cierre con una nota con control y lo dice aparte de los presentes", () => {
    expect(buildCloseInput("s1", text, "a\tb", [], cfg, [])).toEqual({ ok: false, reason: "note" });
    expect(buildCloseInput("s1", text, "a b", [], cfg, []).ok).toBe(true);
  });
  it("con importes inválidos sigue reportando los importes primero", () => {
    expect(buildCloseInput("s1", { cash: "x", card: "0", transfer: "0" }, "a\tb", [], cfg, [])).toEqual({
      ok: false,
      reason: "counted",
      invalid: ["cash"],
    });
  });
});

describe("motivo de descuento y de promoción quitada", () => {
  it("reasonError distingue vacío, control y válido", () => {
    expect(reasonError("   ")).toBe("empty");
    expect(reasonError("a\tb")).toBe("control");
    expect(reasonError("a\nb")).toBe("control");
    expect(reasonError(" Cliente frecuente ")).toBeNull();
  });
});

describe("aviso cuando la autorización desaparece", () => {
  it("dice qué desapareció según lo que se autorizaba", () => {
    expect(authGoneSubject({ kind: "promotion", promotionId: "p", reason: "r", openedVersion: 1 })).toBe("promotion");
    expect(authGoneSubject({ kind: "discount", discountKind: "percent", value: 1, reason: "r", openedVersion: 1 })).toBe(
      "discount",
    );
    expect(authGoneSubject({ kind: "item", lineId: "l", reason: "r", openedVersion: 1 })).toBe("item");
    expect(authGoneSubject({ kind: "order", reason: "r", openedVersion: 1 })).toBe("order");
    expect(authGoneSubject(null)).toBeNull();
  });
});

describe("reparto previsto de propinas", () => {
  const cfg: TipConfig = {
    mode: "staff",
    areas: [
      { id: "a1", name: "Servicio", share_bps: 6000, sort_order: 1, active: true },
      { id: "a2", name: "Cocina", share_bps: 3000, sort_order: 2, active: true },
      { id: "a3", name: "Caja", share_bps: 1000, sort_order: 3, active: true },
      { id: "a4", name: "Vieja", share_bps: 0, sort_order: 4, active: false },
    ],
  };
  const mem = (id: string, area: string) => ({ membership_id: id, name: id, role: "waiter", tip_area_id: area });
  const members = [mem("m1", "a1"), mem("m3", "a3"), mem("m4", "a4")];

  it("prorate suma exacto y da los centavos sobrantes al mayor residuo", () => {
    expect(prorate(5750, [6000, 3000, 1000])).toEqual([3450, 1725, 575]);
    expect(prorate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(prorate(0, [1, 1])).toEqual([0, 0]);
    expect(prorate(10, [0, 0])).toEqual([0, 0]);
  });
  it("coincide con el caso del recorrido ($57.50: 34.50 / 17.25 / 5.75)", () => {
    const rows = previewTipShares(5750, cfg, members, ["m1", "m3"]);
    expect(rows.map((r) => [r.areaName, r.amountCents, r.presentCount])).toEqual([
      ["Servicio", 3450, 1],
      ["Cocina", 1725, 0],
      ["Caja", 575, 1],
    ]);
  });
  it("no cuenta presentes de áreas inactivas ni ajenos; sin staff queda vacío", () => {
    expect(previewTipShares(100, cfg, members, ["m4", "zz"]).every((r) => r.presentCount === 0)).toBe(true);
    expect(previewTipShares(100, { mode: "business", areas: cfg.areas }, members, ["m1"])).toEqual([]);
    expect(previewTipShares(100, null, members, ["m1"])).toEqual([]);
    expect(previewTipShares(100, { mode: "staff", areas: [] }, members, [])).toEqual([]);
  });
});
