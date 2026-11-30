import { describe, expect, it } from "vitest";
import { marginOf, netOfPriceCents, suggestPriceCents, trafficLight } from "@/lib/inventory/margin";

describe("netOfPriceCents", () => {
  it("precio con IVA incluido → sin IVA, mitades hacia arriba", () => {
    expect(netOfPriceCents(5000, 1600)).toBe(4310); // 5000 / 1.16 = 4310.34
    expect(netOfPriceCents(5800, 1600)).toBe(5000); // exacto
    expect(netOfPriceCents(100, 1600)).toBe(86); // 86.2
    expect(netOfPriceCents(4000, 1600)).toBe(3448); // 3448.27
    expect(netOfPriceCents(3800, 1600)).toBe(3276); // 3275.86 → 3276
  });

  it("mitades hacia arriba justo en .5", () => {
    expect(netOfPriceCents(1, 10000)).toBe(1); // 0.5
    expect(netOfPriceCents(3, 10000)).toBe(2); // 1.5
    expect(netOfPriceCents(5, 10000)).toBe(3); // 2.5
  });

  it("sin IVA (0 bps) el neto es el precio", () => {
    expect(netOfPriceCents(5000, 0)).toBe(5000);
  });

  it("precio 0 da neto 0", () => {
    expect(netOfPriceCents(0, 1600)).toBe(0);
  });

  it("es exacto con precios enormes (producto intermedio mayor a 2^53)", () => {
    // 9e15 × 10000 = 9e19 no cabe en un entero seguro; con tax 0 el neto es el precio
    expect(netOfPriceCents(9_000_000_000_000_000, 0)).toBe(9_000_000_000_000_000);
  });

  it.each([
    ["precio negativo", () => netOfPriceCents(-1, 1600)],
    ["precio no entero", () => netOfPriceCents(50.5, 1600)],
    ["IVA negativo", () => netOfPriceCents(5000, -1)],
    ["IVA no entero", () => netOfPriceCents(5000, 1600.5)],
    ["precio NaN", () => netOfPriceCents(Number.NaN, 1600)],
  ])("lanza RangeError con %s", (_name, call) => {
    expect(call).toThrow(RangeError);
  });
});

describe("marginOf", () => {
  it("usa el precio sin IVA: $50 con IVA 16 % → neto 4310; costo $15.00; margen y % de costo", () => {
    const m = marginOf(5000, 1600, 150_000);
    expect(m.netCents).toBe(4310);
    expect(m.costCents).toBe(1500);
    expect(m.marginCents).toBe(2810);
    expect(m.costPctBps).toBe(3480); // 150 000 cc = 1 500 ¢ ÷ 4 310 ¢ = 34.80 %
  });

  it("costo en centésimas de centavo: el redondeo a centavos es de mitades hacia arriba", () => {
    expect(marginOf(5000, 1600, 150).costCents).toBe(2); // 1.5 ¢
    expect(marginOf(5000, 1600, 149).costCents).toBe(1); // 1.49 ¢
    expect(marginOf(5000, 1600, 50).costCents).toBe(1); // 0.5 ¢
    expect(marginOf(5000, 1600, 49).costCents).toBe(0);
  });

  it("sal 2 g × 80 cc = 160 cc = 1.6 ¢ → 2 ¢ (el % usa el costo exacto, no el redondeado)", () => {
    const m = marginOf(5000, 1600, 160);
    expect(m.costCents).toBe(2);
    expect(m.marginCents).toBe(4308);
    expect(m.costPctBps).toBe(4); // 160 cc ×100 ÷ 4310 = 3.71 bps → 4
  });

  it("costo mayor al neto: margen negativo y costo > 100 %", () => {
    const m = marginOf(1000, 1600, 200_000); // neto 862, costo $20.00
    expect(m.netCents).toBe(862);
    expect(m.marginCents).toBe(862 - 2000);
    expect(m.costPctBps).toBe(23202); // 200 000 × 100 ÷ 862 = 23 201.86
  });

  it("costo 0 es válido aquí (el que llama decide si está incompleto): margen = neto, 0 %", () => {
    expect(marginOf(5000, 1600, 0)).toEqual({ netCents: 4310, costCents: 0, marginCents: 4310, costPctBps: 0 });
  });

  it("sin IVA el neto es el precio", () => {
    const m = marginOf(4000, 0, 140_000);
    expect(m).toEqual({ netCents: 4000, costCents: 1400, marginCents: 2600, costPctBps: 3500 });
  });

  it.each([
    ["precio 0 (división entre cero)", () => marginOf(0, 1600, 100)],
    ["precio negativo", () => marginOf(-100, 1600, 100)],
    ["costo negativo", () => marginOf(5000, 1600, -1)],
    ["costo no entero", () => marginOf(5000, 1600, 10.5)],
    ["IVA no entero", () => marginOf(5000, 16.5, 100)],
    ["costo NaN", () => marginOf(5000, 1600, Number.NaN)],
  ])("lanza RangeError con %s", (_name, call) => {
    expect(call).toThrow(RangeError);
  });
});

describe("trafficLight", () => {
  it("verde si cumple la meta, amarillo hasta 500 bps peor, rojo si es peor", () => {
    expect(trafficLight(3500, 3500)).toBe("green");
    expect(trafficLight(3000, 3500)).toBe("green");
    expect(trafficLight(0, 3500)).toBe("green");
    expect(trafficLight(3501, 3500)).toBe("amber");
    expect(trafficLight(3999, 3500)).toBe("amber");
    expect(trafficLight(4000, 3500)).toBe("amber"); // meta + 500 exacto
    expect(trafficLight(4001, 3500)).toBe("red");
    expect(trafficLight(23202, 3500)).toBe("red");
  });

  it("sin meta no hay semáforo", () => {
    expect(trafficLight(3500, null)).toBe("none");
    expect(trafficLight(0, null)).toBe("none");
    expect(trafficLight(99999, null)).toBe("none");
  });

  it("una meta inválida (0, negativa, NaN) tampoco da semáforo", () => {
    expect(trafficLight(3500, 0)).toBe("none");
    expect(trafficLight(3500, -100)).toBe("none");
    expect(trafficLight(3500, Number.NaN)).toBe("none");
  });

  it("un porcentaje que no es número tampoco da semáforo (nunca un rojo falso)", () => {
    expect(trafficLight(Number.NaN, 3500)).toBe("none");
    expect(trafficLight(Number.POSITIVE_INFINITY, 3500)).toBe("none");
  });
});

describe("suggestPriceCents", () => {
  it("ejemplo: costo $15.00, IVA 16 %, meta 35 % → $50.00 (el mínimo es $49.71)", () => {
    expect(suggestPriceCents(150_000, 1600, 3500)).toBe(5000);
    // y de verdad cumple la meta con el margen que muestra la pantalla
    expect(trafficLight(marginOf(5000, 1600, 150_000).costPctBps, 3500)).toBe("green");
    // un peso menos ya no cumple
    expect(trafficLight(marginOf(4900, 1600, 150_000).costPctBps, 3500)).not.toBe("green");
  });

  it("si el precio mínimo ya es múltiplo de 100 no se sube de más", () => {
    expect(suggestPriceCents(5000, 0, 5000)).toBe(100); // costo 50 ¢ ÷ 50 % = $1.00 exacto
    expect(suggestPriceCents(5001, 0, 5000)).toBe(200); // $1.0002 → hacia arriba al peso
  });

  it("siempre hacia arriba, nunca al peso más cercano", () => {
    // costo $17.15 = 171 500 cc a 35 %: mínimo exacto $49.00 → 49; con 1 cc más, $49.0029 → 50
    expect(suggestPriceCents(171_500, 0, 3500)).toBe(4900);
    expect(suggestPriceCents(171_501, 0, 3500)).toBe(5000);
  });

  it("si el redondeo del precio sin IVA hace que el mínimo exacto no se vea verde, sube otro peso", () => {
    // mínimo exacto $2.00 (199.9 ¢), pero con IVA 8 % el neto redondea a 185 ¢ y el costo sale
    // 1001 bps > meta 1000: la pantalla lo pintaría amarillo. Sugerir $3.00 (666 bps, verde).
    expect(trafficLight(marginOf(200, 800, 1851).costPctBps, 1000)).toBe("amber");
    expect(suggestPriceCents(1851, 800, 1000)).toBe(300);
    expect(trafficLight(marginOf(300, 800, 1851).costPctBps, 1000)).toBe("green");
  });

  it("un costo muy pequeño sugiere al menos $1.00", () => {
    expect(suggestPriceCents(1, 1600, 3500)).toBe(100);
  });

  it("propiedades: múltiplo de 100, ≥ al mínimo exacto, el semáforo sale verde y no se pasa de más", () => {
    const taxes = [0, 800, 1600];
    const targets = [1000, 2500, 3000, 3333, 3500, 5000, 7500, 10000];
    const costs: number[] = [];
    for (let c = 1; c <= 400; c += 7) costs.push(c);
    for (let c = 400; c <= 600_000; c = Math.floor(c * 1.173) + 11) costs.push(c);
    let checked = 0;
    for (const tax of taxes) {
      for (const target of targets) {
        for (const costCc of costs) {
          const p = suggestPriceCents(costCc, tax, target);
          expect(p % 100).toBe(0);
          expect(p).toBeGreaterThanOrEqual(100);
          // mínimo exacto: p ≥ costCc × (10000 + tax) / (target × 100)  (en enteros, sin dividir)
          expect(BigInt(p) * BigInt(target) * BigInt(100) >= BigInt(costCc) * BigInt(10000 + tax)).toBe(true);
          // lo que ve el usuario: semáforo verde
          expect(trafficLight(marginOf(p, tax, costCc).costPctBps, target)).toBe("green");
          // no se pasa de más: dos pesos menos ya no cumple el mínimo exacto
          expect(BigInt(p - 200) * BigInt(target) * BigInt(100) < BigInt(costCc) * BigInt(10000 + tax)).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it.each([
    ["costo 0", () => suggestPriceCents(0, 1600, 3500)],
    ["costo negativo", () => suggestPriceCents(-1, 1600, 3500)],
    ["costo no entero", () => suggestPriceCents(100.5, 1600, 3500)],
    ["meta 0 (división entre cero)", () => suggestPriceCents(100, 1600, 0)],
    ["meta mayor a 10000", () => suggestPriceCents(100, 1600, 10001)],
    ["meta no entera", () => suggestPriceCents(100, 1600, 3500.5)],
    ["IVA negativo", () => suggestPriceCents(100, -1, 3500)],
  ])("lanza RangeError con %s", (_name, call) => {
    expect(call).toThrow(RangeError);
  });
});
