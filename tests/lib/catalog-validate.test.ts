import { describe, expect, it } from "vitest";
import {
  missingSectionPrices,
  validateGroup,
  validateName,
  validatePromotion,
  type PromotionInput,
} from "@/lib/catalog/validate";

describe("validateName", () => {
  it("recorta y devuelve", () => expect(validateName("  Quesadilla \n")).toBe("Quesadilla"));
  it("vacío o solo espacios -> null", () => {
    expect(validateName("")).toBeNull();
    expect(validateName(" 	 ")).toBeNull();
  });
  it("120 sí, 121 no", () => {
    expect(validateName("a".repeat(120))).toBe("a".repeat(120));
    expect(validateName("a".repeat(121))).toBeNull();
  });
});

describe("validateGroup", () => {
  it("válidos", () => {
    expect(validateGroup({ minSelect: 0, maxSelect: 1 })).toBe(true);
    expect(validateGroup({ minSelect: 2, maxSelect: 2 })).toBe(true);
  });
  it("inválidos", () => {
    expect(validateGroup({ minSelect: -1, maxSelect: 1 })).toBe(false);
    expect(validateGroup({ minSelect: 0, maxSelect: 0 })).toBe(false);
    expect(validateGroup({ minSelect: 3, maxSelect: 2 })).toBe(false);
    expect(validateGroup({ minSelect: 0.5, maxSelect: 2 })).toBe(false);
    expect(validateGroup({ minSelect: 0, maxSelect: NaN })).toBe(false);
  });
});

describe("missingSectionPrices", () => {
  it("devuelve las que faltan", () => {
    expect(missingSectionPrices(["negra", "roja"], ["negra"])).toEqual(["roja"]);
  });
  it("conserva el orden y sin duplicados", () => {
    expect(missingSectionPrices(["c", "a", "c", "b"], ["b"])).toEqual(["c", "a"]);
  });
});

const base3x2: PromotionInput = {
  name: "3x2", kind: "x_for_y", buyQty: 3, payQty: 2, daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
};
const nFor: PromotionInput = {
  name: "3 por 100", kind: "n_for_price", qty: 3, priceCents: 10000, daysOfWeek: [5],
};

describe("validatePromotion", () => {
  it("acepta válidas", () => {
    expect(validatePromotion(base3x2)).toEqual([]);
    expect(
      validatePromotion({ ...nFor, priceCents: 0, timeFrom: "09:00", timeTo: "23:59", validFrom: "2026-01-01", validTo: "2026-01-01" }),
    ).toEqual([]);
  });
  it("rechaza 3x2 con buyQty <= payQty", () => {
    expect(validatePromotion({ ...base3x2, buyQty: 2, payQty: 2 })).toContain("kind_fields");
    expect(validatePromotion({ ...base3x2, buyQty: 2, payQty: 3 })).toContain("kind_fields");
    expect(validatePromotion({ ...base3x2, payQty: 0 })).toContain("kind_fields");
  });
  it("campos del otro tipo o faltantes", () => {
    expect(validatePromotion({ ...base3x2, qty: 3 })).toContain("kind_fields");
    expect(validatePromotion({ ...base3x2, priceCents: 1 })).toContain("kind_fields");
    expect(validatePromotion({ ...nFor, buyQty: 3 })).toContain("kind_fields");
    expect(validatePromotion({ ...nFor, qty: 1 })).toContain("kind_fields");
    expect(validatePromotion({ ...nFor, priceCents: -1 })).toContain("kind_fields");
    expect(validatePromotion({ ...nFor, priceCents: 1.5 })).toContain("kind_fields");
    expect(validatePromotion({ ...nFor, priceCents: undefined })).toContain("kind_fields");
  });
  it("tipo desconocido", () => {
    expect(validatePromotion({ ...base3x2, kind: "otro" as never })).toContain("kind");
  });
  it("nombre", () => {
    expect(validatePromotion({ ...base3x2, name: "  " })).toContain("name");
    expect(validatePromotion({ ...base3x2, name: "x".repeat(121) })).toContain("name");
  });
  it("días vacíos, fuera de rango, repetidos", () => {
    expect(validatePromotion({ ...base3x2, daysOfWeek: [] })).toContain("days");
    expect(validatePromotion({ ...base3x2, daysOfWeek: [0] })).toContain("days");
    expect(validatePromotion({ ...base3x2, daysOfWeek: [8] })).toContain("days");
    expect(validatePromotion({ ...base3x2, daysOfWeek: [1, 1] })).toContain("days");
    expect(validatePromotion({ ...base3x2, daysOfWeek: [1.5] })).toContain("days");
  });
  it("horario invertido, igual, incompleto o mal formado", () => {
    expect(validatePromotion({ ...base3x2, timeFrom: "18:00", timeTo: "09:00" })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeFrom: "09:00", timeTo: "09:00" })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeFrom: "09:00" })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeTo: "09:00", timeFrom: null })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeFrom: "9:00", timeTo: "10:00" })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeFrom: "10:00", timeTo: "24:00" })).toContain("time_window");
    expect(validatePromotion({ ...base3x2, timeFrom: "10:60", timeTo: "11:00" })).toContain("time_window");
  });
  it("vigencia invertida o fecha inválida", () => {
    expect(validatePromotion({ ...base3x2, validFrom: "2026-02-01", validTo: "2026-01-01" })).toContain("validity");
    expect(validatePromotion({ ...base3x2, validFrom: "2026-02-30" })).toContain("validity");
    expect(validatePromotion({ ...base3x2, validTo: "01/02/2026" })).toContain("validity");
    expect(validatePromotion({ ...base3x2, validFrom: "2026-02-01" })).toEqual([]);
  });
  it("devuelve varios códigos a la vez", () => {
    const errs = validatePromotion({ ...base3x2, name: "", daysOfWeek: [], buyQty: 1 });
    expect(errs).toEqual(expect.arrayContaining(["name", "days", "kind_fields"]));
  });
});

describe("casos límite de validación", () => {
  const base = { name: "Promo", kind: "x_for_y" as const, buyQty: 3, payQty: 2, daysOfWeek: [1] };

  it("años bisiestos: 2028-02-29 es válida y 2026-02-29 no", () => {
    expect(validatePromotion({ ...base, validFrom: "2028-02-29" })).toEqual([]);
    expect(validatePromotion({ ...base, validFrom: "2026-02-29" })).toEqual(["validity"]);
  });

  it("validateName con solo espacio duro (nbsp) devuelve null", () => {
    expect(validateName("\u00a0 \u00a0")).toBeNull();
  });

  it("validateName con solo caracteres de formato (ancho cero) devuelve null", () => {
    expect(validateName("\u200b")).toBeNull();
    expect(validateName(" \u200b\u200d ")).toBeNull();
    expect(validateName("a\u200b")).toBe("a\u200b");
  });

  it("la lista exacta de errores de una promoción vacía", () => {
    expect(
      validatePromotion({ name: " ", kind: "x_for_y", daysOfWeek: [], timeFrom: "10:00" }),
    ).toEqual(["name", "kind_fields", "days", "time_window"]);
  });
});
