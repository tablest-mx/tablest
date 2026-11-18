import { describe, expect, it } from "vitest";
import { defaultDeviceName, deviceLogDetail, normalizeDeviceName } from "@/lib/auth/devices";

describe("deviceLogDetail (bitácora de equipos)", () => {
  const ID = "11111111-1111-4111-8111-111111111111";

  it("guarda el id y el nombre del equipo", () => {
    expect(deviceLogDetail(ID, "Caja 1")).toBe(`${ID} Caja 1`);
  });

  it("se recorta a 200 caracteres", () => {
    const detail = deviceLogDetail(ID, "x".repeat(300));
    expect(detail).toHaveLength(200);
    expect(detail.startsWith(`${ID} x`)).toBe(true);
  });
});

describe("defaultDeviceName", () => {
  it("sin equipos: Caja 1", () => {
    expect(defaultDeviceName([])).toBe("Caja 1");
  });

  it("el menor número libre, sin repetir", () => {
    expect(defaultDeviceName(["Caja 1"])).toBe("Caja 2");
    expect(defaultDeviceName(["Caja 1", "Caja 2", "Caja 3"])).toBe("Caja 4");
    expect(defaultDeviceName(["Caja 2", "Caja 3"])).toBe("Caja 1");
    expect(defaultDeviceName(["Caja 1", "Caja 3"])).toBe("Caja 2");
  });

  it("ignora mayúsculas y espacios de más, y nombres que no son 'Caja N'", () => {
    expect(defaultDeviceName(["caja 1", "  CAJA 2  ", "Barra", "Caja", "Caja 01x"])).toBe("Caja 3");
    expect(defaultDeviceName(["Caja   1"])).toBe("Caja 2");
  });

  it("tolera listas raras sin lanzar", () => {
    expect(defaultDeviceName(["Caja 0", "Caja -1", "Caja 1.5"])).toBe("Caja 1");
    expect(defaultDeviceName([null, undefined, 3] as unknown as string[])).toBe("Caja 1");
  });
});

describe("normalizeDeviceName", () => {
  it("recorta espacios y acepta de 1 a 60 caracteres", () => {
    expect(normalizeDeviceName("  Barra  ")).toBe("Barra");
    expect(normalizeDeviceName("x")).toBe("x");
    expect(normalizeDeviceName("x".repeat(60))).toBe("x".repeat(60));
    expect(normalizeDeviceName(`  ${"x".repeat(60)}  `)).toBe("x".repeat(60));
  });

  it("rechaza vacío, solo espacios, más de 60 o algo que no es texto", () => {
    for (const raw of ["", "   ", "\t\n", "x".repeat(61), null, undefined, 5, {}, ["Caja"]]) {
      expect(normalizeDeviceName(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("cuenta caracteres, no unidades de UTF-16 (acentos y emoji)", () => {
    expect(normalizeDeviceName("Señal ñ")).toBe("Señal ñ");
    expect(normalizeDeviceName("☕".repeat(60))).toBe("☕".repeat(60));
    expect(normalizeDeviceName("😀".repeat(60))).toBe("😀".repeat(60));
    expect(normalizeDeviceName("😀".repeat(61))).toBeNull();
  });
});
