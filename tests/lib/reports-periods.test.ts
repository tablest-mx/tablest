import { describe, expect, it } from "vitest";
import { deltaPercent } from "@/lib/reports/format";
import { addDays, localDate, localMidnight, mondayOf, resolvePeriod, shiftAnchor } from "@/lib/reports/periods";

const CUN = "America/Cancun"; // UTC−5 todo el año
const iso = (d: Date) => d.toISOString();

describe("resolvePeriod: semana lunes a domingo", () => {
  it("ancla en medio de la semana", () => {
    const p = resolvePeriod("week", "2026-11-05", CUN); // jueves
    expect(p.fromDate).toBe("2026-11-02");
    expect(p.toDate).toBe("2026-11-08");
    expect(iso(p.from)).toBe("2026-11-02T05:00:00.000Z");
    expect(iso(p.to)).toBe("2026-11-09T05:00:00.000Z"); // exclusivo: lunes 00:00 local
    expect(p.label).toBe("2026-11-02 – 2026-11-08");
  });

  it("domingo pertenece a la semana que termina; lunes abre la siguiente", () => {
    expect(resolvePeriod("week", "2026-11-08", CUN).fromDate).toBe("2026-11-02");
    expect(resolvePeriod("week", "2026-11-09", CUN).fromDate).toBe("2026-11-09");
    expect(resolvePeriod("week", "2026-11-02", CUN).fromDate).toBe("2026-11-02");
  });

  it("periodo anterior: la semana pasada, pegada", () => {
    const p = resolvePeriod("week", "2026-11-05", CUN);
    expect(p.previous.fromDate).toBe("2026-10-26");
    expect(p.previous.toDate).toBe("2026-11-01");
    expect(iso(p.previous.to)).toBe(iso(p.from));
  });

  it("cruza el fin de año", () => {
    const p = resolvePeriod("week", "2027-01-01", CUN); // viernes
    expect(p.fromDate).toBe("2026-12-28");
    expect(p.toDate).toBe("2027-01-03");
  });
});

describe("resolvePeriod: mes calendario", () => {
  it("noviembre 2026 y su anterior", () => {
    const p = resolvePeriod("month", "2026-11-17", CUN);
    expect(p.fromDate).toBe("2026-11-01");
    expect(p.toDate).toBe("2026-11-30");
    expect(iso(p.to)).toBe("2026-12-01T05:00:00.000Z");
    expect(p.previous.fromDate).toBe("2026-10-01");
    expect(p.previous.toDate).toBe("2026-10-31");
    expect(p.label).toBe("2026-11");
  });

  it("febrero bisiesto y no bisiesto", () => {
    expect(resolvePeriod("month", "2028-02-10", CUN).toDate).toBe("2028-02-29");
    expect(resolvePeriod("month", "2027-02-10", CUN).toDate).toBe("2027-02-28");
    expect(resolvePeriod("month", "2028-03-05", CUN).previous.toDate).toBe("2028-02-29");
  });

  it("enero: el anterior es diciembre del año previo", () => {
    const p = resolvePeriod("month", "2027-01-31", CUN);
    expect(p.previous.fromDate).toBe("2026-12-01");
    expect(p.previous.toDate).toBe("2026-12-31");
  });
});

describe("resolvePeriod: rango libre", () => {
  it("anterior = mismos días justo antes", () => {
    const p = resolvePeriod("custom", "2026-11-10", CUN, { from: "2026-11-10", to: "2026-11-16" });
    expect(p.fromDate).toBe("2026-11-10");
    expect(p.toDate).toBe("2026-11-16");
    expect(p.previous.fromDate).toBe("2026-11-03");
    expect(p.previous.toDate).toBe("2026-11-09");
  });

  it("un solo día", () => {
    const p = resolvePeriod("custom", "2026-11-10", CUN, { from: "2026-11-10", to: "2026-11-10" });
    expect(iso(p.to)).toBe("2026-11-11T05:00:00.000Z");
    expect(p.previous.fromDate).toBe("2026-11-09");
  });

  it("máximo 366 días; invertido o inexistente lanza", () => {
    expect(() => resolvePeriod("custom", "", CUN, { from: "2026-01-01", to: "2027-01-01" })).not.toThrow();
    expect(() => resolvePeriod("custom", "", CUN, { from: "2026-01-01", to: "2027-01-02" })).toThrow();
    expect(() => resolvePeriod("custom", "", CUN, { from: "2026-11-10", to: "2026-11-09" })).toThrow();
    expect(() => resolvePeriod("custom", "", CUN, { from: "2026-02-30", to: "2026-03-01" })).toThrow();
    expect(() => resolvePeriod("custom", "", CUN)).toThrow();
  });
});

describe("resolvePeriod: entrada inválida", () => {
  it("ancla, zona o tipo malos lanzan", () => {
    expect(() => resolvePeriod("week", "2026-13-01", CUN)).toThrow();
    expect(() => resolvePeriod("week", "11/05/2026", CUN)).toThrow();
    expect(() => resolvePeriod("week", "2026-11-05", "Nope/Zone")).toThrow();
    expect(() => resolvePeriod("year" as never, "2026-11-05", CUN)).toThrow();
  });
});

describe("independencia de la zona del equipo", () => {
  it("zona con horario de verano: medianoches locales correctas en ambos lados del cambio", () => {
    const NY = "America/New_York";
    // Antes del cambio (EDT, UTC−4) y después (EST, UTC−5): 1-nov-2026 es domingo del cambio.
    expect(iso(localMidnight("2026-10-31", NY))).toBe("2026-10-31T04:00:00.000Z");
    expect(iso(localMidnight("2026-11-01", NY))).toBe("2026-11-01T04:00:00.000Z"); // aún EDT a las 00:00
    expect(iso(localMidnight("2026-11-02", NY))).toBe("2026-11-02T05:00:00.000Z");
    // La semana del cambio dura 169 horas.
    const p = resolvePeriod("week", "2026-11-01", NY); // domingo, semana 26-oct a 1-nov
    expect(p.fromDate).toBe("2026-10-26");
    expect((p.to.getTime() - p.from.getTime()) / 3_600_000).toBe(169);
    // Primavera: 8-mar-2026 pierde una hora.
    const spring = resolvePeriod("week", "2026-03-09", NY);
    expect(spring.fromDate).toBe("2026-03-09");
    expect((resolvePeriod("week", "2026-03-08", NY).to.getTime() - resolvePeriod("week", "2026-03-08", NY).from.getTime()) / 3_600_000).toBe(167);
  });

  it("zona al este de UTC", () => {
    expect(iso(localMidnight("2026-11-02", "Asia/Tokyo"))).toBe("2026-11-01T15:00:00.000Z");
  });

  it("el resultado no cambia con la zona del proceso", () => {
    const saved = process.env.TZ;
    try {
      const results = ["UTC", "Asia/Kolkata", "America/Los_Angeles"].map((tz) => {
        process.env.TZ = tz;
        const p = resolvePeriod("week", "2026-11-05", CUN);
        return [iso(p.from), iso(p.to), iso(p.previous.from)];
      });
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  it("venta a las 23:59 y a las 00:01 cae en el día local correcto", () => {
    expect(localDate(new Date("2026-11-03T04:59:00Z"), CUN)).toBe("2026-11-02"); // 23:59 Cancún
    expect(localDate(new Date("2026-11-03T05:01:00Z"), CUN)).toBe("2026-11-03"); // 00:01
    const p = resolvePeriod("week", "2026-11-02", CUN);
    expect(new Date("2026-11-03T04:59:00Z") >= p.from && new Date("2026-11-03T04:59:00Z") < p.to).toBe(true);
    const next = resolvePeriod("week", "2026-11-09", CUN);
    expect(new Date("2026-11-09T05:01:00Z") >= next.from).toBe(true);
    expect(new Date("2026-11-09T04:59:00Z") < p.to).toBe(true);
  });
});

describe("cambio de horario a las 00:00 (la medianoche no existe ese día)", () => {
  const SCL = "America/Santiago"; // 2026-09-06 00:00 → 01:00 (−04 → −03)
  const HAV = "America/Havana"; // 2026-03-08 00:00 → 01:00 (−05 → −04)
  it("Santiago: el primer instante del 6 de sept es la 01:00 local, no las 23:00 del día 5", () => {
    const m = localMidnight("2026-09-06", SCL);
    expect(iso(m)).toBe("2026-09-06T04:00:00.000Z");
    expect(localDate(m, SCL)).toBe("2026-09-06");
    expect(localDate(new Date(m.getTime() - 1), SCL)).toBe("2026-09-05");
  });
  it("La Habana: el primer instante del 8 de marzo es la 01:00 local", () => {
    const m = localMidnight("2026-03-08", HAV);
    expect(iso(m)).toBe("2026-03-08T05:00:00.000Z");
    expect(localDate(m, HAV)).toBe("2026-03-08");
    expect(localDate(new Date(m.getTime() - 1), HAV)).toBe("2026-03-07");
  });
  it("días vecinos y el cambio de vuelta no se mueven", () => {
    expect(iso(localMidnight("2026-09-05", SCL))).toBe("2026-09-05T04:00:00.000Z");
    expect(iso(localMidnight("2026-09-07", SCL))).toBe("2026-09-07T03:00:00.000Z");
    expect(iso(localMidnight("2026-04-05", SCL))).toBe("2026-04-05T04:00:00.000Z");
    expect(iso(localMidnight("2026-11-01", HAV))).toBe("2026-11-01T04:00:00.000Z");
  });
  it("un periodo que empieza ese día abarca solo días locales del periodo", () => {
    const p = resolvePeriod("custom", "2026-09-06", SCL, { from: "2026-09-06", to: "2026-09-06" });
    expect(localDate(p.from, SCL)).toBe("2026-09-06");
    expect(localDate(new Date(p.to.getTime() - 1), SCL)).toBe("2026-09-06");
    // La semana anterior a la del 7 de sept termina justo donde empieza el 7.
    const w = resolvePeriod("week", "2026-09-07", SCL);
    expect(iso(w.previous.to)).toBe(iso(w.from));
    expect(localDate(w.previous.from, SCL)).toBe("2026-08-31");
  });
});

describe("ayudantes", () => {
  it("mondayOf y addDays", () => {
    expect(mondayOf("2026-11-08")).toBe("2026-11-02");
    expect(mondayOf("2026-11-02")).toBe("2026-11-02");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("shiftAnchor mueve semana, mes y rango", () => {
    expect(shiftAnchor("week", "2026-11-05", -1).anchor).toBe("2026-10-29");
    expect(shiftAnchor("week", "2026-11-05", 1).anchor).toBe("2026-11-12");
    expect(shiftAnchor("month", "2026-01-31", -1).anchor).toBe("2025-12-01");
    expect(shiftAnchor("month", "2026-12-15", 1).anchor).toBe("2027-01-01");
    const r = shiftAnchor("custom", "x", 1, { from: "2026-11-10", to: "2026-11-16" });
    expect(r.custom).toEqual({ from: "2026-11-17", to: "2026-11-23" });
  });
});

describe("deltaPercent", () => {
  it("sube, baja, sin cambio", () => {
    expect(deltaPercent(112, 100)).toBeCloseTo(12);
    expect(deltaPercent(50, 100)).toBe(-50);
    expect(deltaPercent(100, 100)).toBe(0);
  });
  it("sin base (anterior 0) es null; de 0 a algo no se inventa", () => {
    expect(deltaPercent(100, 0)).toBeNull();
    expect(deltaPercent(0, 0)).toBeNull();
    expect(deltaPercent(Number.NaN, 5)).toBeNull();
  });
  it("anterior negativo usa su valor absoluto como base", () => {
    expect(deltaPercent(-50, -100)).toBe(50);
  });
});
