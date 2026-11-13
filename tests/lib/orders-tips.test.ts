import { describe, expect, it } from "vitest";
import {
  activeShareTotal,
  bpsToPercent,
  draftToInputs,
  moveItem,
  percentToBps,
  tipConfigError,
  type TipAreaInput,
} from "@/lib/orders/tips";

const area = (name: string, shareBps: number, active = true): TipAreaInput => ({
  id: null,
  name,
  shareBps,
  active,
});

describe("activeShareTotal", () => {
  it("suma solo las áreas activas", () => {
    expect(
      activeShareTotal([
        { shareBps: 6000, active: true },
        { shareBps: 3000, active: true },
        { shareBps: 5000, active: false },
      ]),
    ).toBe(9000);
    expect(activeShareTotal([])).toBe(0);
  });
});

describe("tipConfigError", () => {
  it("null con 6000/3000/1000 en modo staff", () => {
    expect(tipConfigError("staff", [area("Cocina", 6000), area("Salón", 3000), area("Barra", 1000)])).toBeNull();
  });
  it("sum cuando las activas no suman 10000", () => {
    expect(tipConfigError("staff", [area("Cocina", 6000), area("Salón", 3000)])).toBe("sum");
    expect(tipConfigError("staff", [area("Cocina", 6000), area("Salón", 5000)])).toBe("sum");
  });
  it("las inactivas no cuentan para la suma", () => {
    expect(tipConfigError("staff", [area("Cocina", 10000), area("Vieja", 5000, false)])).toBeNull();
  });
  it("no_active en staff sin áreas o con todas inactivas", () => {
    expect(tipConfigError("staff", [])).toBe("no_active");
    expect(tipConfigError("staff", [area("Cocina", 10000, false)])).toBe("no_active");
  });
  it("en modo negocio no exige suma ni áreas", () => {
    expect(tipConfigError("business", [])).toBeNull();
    expect(tipConfigError("business", [area("Cocina", 9000)])).toBeNull();
  });
  it("name con nombre vacío, de solo espacios o de más de 60", () => {
    expect(tipConfigError("business", [area("", 0)])).toBe("name");
    expect(tipConfigError("business", [area("   ", 0)])).toBe("name");
    expect(tipConfigError("business", [area("x".repeat(61), 0)])).toBe("name");
    expect(tipConfigError("business", [area("x".repeat(60), 0)])).toBeNull();
  });
  it("duplicate con nombres repetidos sin distinguir mayúsculas ni espacios de los bordes", () => {
    expect(tipConfigError("staff", [area("Cocina", 5000), area("cocina", 5000)])).toBe("duplicate");
    expect(tipConfigError("business", [area("Cocina", 0), area(" COCINA ", 0)])).toBe("duplicate");
  });
  it("el nombre se revisa también en áreas inactivas", () => {
    expect(tipConfigError("business", [area("A", 0), area("a", 0, false)])).toBe("duplicate");
  });
});

describe("percentToBps", () => {
  it("convierte porcentajes con hasta dos decimales", () => {
    expect(percentToBps("60")).toBe(6000);
    expect(percentToBps("33.33")).toBe(3333);
    expect(percentToBps("33,33")).toBe(3333);
    expect(percentToBps("0")).toBe(0);
    expect(percentToBps("100")).toBe(10000);
    expect(percentToBps(" 12.5 ")).toBe(1250);
    expect(percentToBps("0.07")).toBe(7);
  });
  it("texto inválido o fuera de rango es null", () => {
    for (const t of ["", " ", "abc", "-1", "101", "100.01", "33.333", "1e2", "12%", "1.", ".5", "1,2,3"]) {
      expect(percentToBps(t)).toBeNull();
    }
  });
});

describe("bpsToPercent", () => {
  it("es el inverso de percentToBps", () => {
    expect(bpsToPercent(6000)).toBe("60");
    expect(bpsToPercent(3333)).toBe("33.33");
    expect(bpsToPercent(1250)).toBe("12.5");
    expect(bpsToPercent(7)).toBe("0.07");
    expect(bpsToPercent(0)).toBe("0");
    for (const n of [0, 1, 7, 100, 1250, 3333, 9999, 10000]) {
      expect(percentToBps(bpsToPercent(n))).toBe(n);
    }
  });
});

describe("draftToInputs", () => {
  it("convierte el borrador y conserva el orden", () => {
    expect(
      draftToInputs([
        { id: "a", name: " Cocina ", percent: "60", active: true },
        { id: null, name: "Salón", percent: "40", active: false },
      ]),
    ).toEqual([
      { id: "a", name: "Cocina", shareBps: 6000, active: true },
      { id: null, name: "Salón", shareBps: 4000, active: false },
    ]);
  });
  it("null si algún porcentaje no se entiende", () => {
    expect(draftToInputs([{ id: null, name: "A", percent: "x", active: true }])).toBeNull();
  });
});

describe("moveItem", () => {
  it("sube y baja sin mutar y respeta los bordes", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(list, 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(list, 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveItem(list, 2, 1)).toEqual(["a", "b", "c"]);
    expect(list).toEqual(["a", "b", "c"]);
  });
});
