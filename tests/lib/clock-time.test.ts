import { describe, expect, it } from "vitest";
import {
  addDays,
  isoDow,
  localDate,
  localTime,
  weekStartOf,
  zonedToUtc,
} from "@/lib/clock/time";

describe("localDate y localTime", () => {
  it("localDate de 2026-11-13T04:30Z en America/Cancun es 2026-11-12", () => {
    expect(localDate("2026-11-13T04:30:00Z", "America/Cancun")).toBe("2026-11-12");
  });

  it("localTime da HH:MM en la zona de la sucursal, con 00 y no 24 a medianoche", () => {
    expect(localTime("2026-11-13T14:12:00Z", "America/Cancun")).toBe("09:12");
    expect(localTime("2026-11-13T05:00:00Z", "America/Cancun")).toBe("00:00");
  });

  it("New York cambia de desfase con el horario de verano", () => {
    expect(localTime("2026-07-01T16:00:00Z", "America/New_York")).toBe("12:00");
    expect(localTime("2026-12-01T16:00:00Z", "America/New_York")).toBe("11:00");
  });
});

describe("zonedToUtc", () => {
  it("zonedToUtc('2026-11-13','09:00','America/Cancun') = 14:00Z", () => {
    expect(zonedToUtc("2026-11-13", "09:00", "America/Cancun").toISOString()).toBe(
      "2026-11-13T14:00:00.000Z",
    );
  });

  it("acepta la hora con segundos como la devuelve Postgres (HH:MM:SS)", () => {
    expect(zonedToUtc("2026-11-13", "09:00:00", "America/Cancun").toISOString()).toBe(
      "2026-11-13T14:00:00.000Z",
    );
  });

  it("America/Cancun no tiene horario de verano: mismo desfase en marzo y en noviembre", () => {
    expect(zonedToUtc("2026-03-08", "02:30", "America/Cancun").toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
    expect(zonedToUtc("2026-11-01", "01:30", "America/Cancun").toISOString()).toBe(
      "2026-11-01T06:30:00.000Z",
    );
  });

  it("en America/New_York 2026-03-08 02:30 (inexistente) avanza a 03:00 EDT", () => {
    const at = zonedToUtc("2026-03-08", "02:30", "America/New_York");
    expect(at.toISOString()).toBe("2026-03-08T07:00:00.000Z");
    expect(localTime(at.toISOString(), "America/New_York")).toBe("03:00");
  });

  it("en America/New_York 2026-11-01 01:30 (ambigua) resuelve a un instante válido", () => {
    const at = zonedToUtc("2026-11-01", "01:30", "America/New_York");
    expect(localDate(at.toISOString(), "America/New_York")).toBe("2026-11-01");
    expect(localTime(at.toISOString(), "America/New_York")).toBe("01:30");
    // La primera de las dos (EDT): la más temprana.
    expect(at.toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("America/Mexico_City histórico: 2022-04-03 02:30 avanza a 03:00 CDT; en 2026 ya no hay DST", () => {
    expect(zonedToUtc("2022-04-03", "02:30", "America/Mexico_City").toISOString()).toBe(
      "2022-04-03T08:00:00.000Z",
    );
    expect(zonedToUtc("2022-07-01", "09:00", "America/Mexico_City").toISOString()).toBe(
      "2022-07-01T14:00:00.000Z",
    );
    expect(zonedToUtc("2026-07-01", "09:00", "America/Mexico_City").toISOString()).toBe(
      "2026-07-01T15:00:00.000Z",
    );
  });

  it("es el inverso de localDate/localTime en horas normales", () => {
    const at = zonedToUtc("2026-06-15", "23:45", "America/New_York");
    expect(localDate(at.toISOString(), "America/New_York")).toBe("2026-06-15");
    expect(localTime(at.toISOString(), "America/New_York")).toBe("23:45");
  });
});

describe("fechas de calendario", () => {
  it("addDays cruza meses, años y febrero bisiesto", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDays("2026-11-13", 0)).toBe("2026-11-13");
  });

  it("isoDow: lunes 1, domingo 7", () => {
    expect(isoDow("2026-11-09")).toBe(1);
    expect(isoDow("2026-11-13")).toBe(5);
    expect(isoDow("2026-11-15")).toBe(7);
  });

  it("weekStartOf con week_starts_on 1 (lunes) y 7 (domingo)", () => {
    expect(weekStartOf("2026-11-13", 1)).toBe("2026-11-09");
    expect(weekStartOf("2026-11-09", 1)).toBe("2026-11-09");
    expect(weekStartOf("2026-11-15", 1)).toBe("2026-11-09");
    expect(weekStartOf("2026-11-13", 7)).toBe("2026-11-08");
    expect(weekStartOf("2026-11-15", 7)).toBe("2026-11-15");
    expect(weekStartOf("2026-11-14", 7)).toBe("2026-11-08");
  });
});
