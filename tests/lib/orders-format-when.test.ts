import { describe, expect, it } from "vitest";
import { formatWhen } from "@/lib/orders/format-when";

// ICU separa la hora y "p.m." con un espacio fino o normal según la versión: se normaliza.
const flat = (s: string) => s.replace(/\s/g, " ");

describe("formatWhen", () => {
  const iso = "2026-11-12T05:14:00Z"; // 23:14 del 11 en Ciudad de México (UTC-6), 05:14 del 12 en UTC

  it("la misma marca de tiempo da la hora local de cada zona", () => {
    expect(flat(formatWhen(iso, "es", "America/Mexico_City"))).toMatch(/11\/11\/26.*11:14 p\.m\./);
    expect(flat(formatWhen(iso, "es", "UTC"))).toMatch(/12\/11\/26.*5:14 a\.m\./);
  });

  it("en inglés usa AM/PM y orden mes/día", () => {
    expect(flat(formatWhen(iso, "en", "America/Mexico_City"))).toMatch(/11\/11\/26.*11:14 PM/);
  });

  it("sin zona explícita usa la del proceso (TZ), no una fija", () => {
    const old = process.env.TZ;
    try {
      process.env.TZ = "Asia/Tokyo";
      expect(flat(formatWhen(iso, "es"))).toMatch(/12\/11\/26.*2:14 p\.m\./);
      process.env.TZ = "America/Mexico_City";
      expect(flat(formatWhen(iso, "es"))).toMatch(/11\/11\/26.*11:14 p\.m\./);
    } finally {
      if (old === undefined) delete process.env.TZ;
      else process.env.TZ = old;
    }
  });

  it("una fecha inválida no lanza", () => {
    expect(formatWhen("no es fecha", "es")).toBe("");
  });
});
