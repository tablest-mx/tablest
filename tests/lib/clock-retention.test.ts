import { describe, expect, it } from "vitest";
import { isPhotoExpired, PHOTO_GRACE_DAYS, photoRetentionCutoff } from "@/lib/clock/retention";

/**
 * Plazo de las fotos del checador: el mes en curso (calendario, zona de la sucursal) y 10 días
 * más. Las fotos de un mes M se borran cuando pasan 10 días del fin de M; el corte es la
 * medianoche local del día 1 del mes que contenía "hoy − 10 días".
 */

const CUN = "America/Cancun"; // UTC−5 fijo
const iso = (d: Date) => d.toISOString();

describe("photoRetentionCutoff", () => {
  it("el plazo es de 10 días", () => {
    expect(PHOTO_GRACE_DAYS).toBe(10);
  });

  it("11 de diciembre 00:00 en Cancún: ya se borran las de noviembre", () => {
    expect(iso(photoRetentionCutoff(new Date("2026-12-11T05:00:00Z"), CUN))).toBe("2026-12-01T05:00:00.000Z");
  });

  it("10 de diciembre 23:59:59 en Cancún: noviembre aún se conserva", () => {
    expect(iso(photoRetentionCutoff(new Date("2026-12-11T04:59:59Z"), CUN))).toBe("2026-11-01T05:00:00.000Z");
  });

  it("a mitad de mes solo se borran los meses anteriores al pasado", () => {
    expect(iso(photoRetentionCutoff(new Date("2026-11-28T18:00:00Z"), CUN))).toBe("2026-11-01T05:00:00.000Z");
    expect(iso(photoRetentionCutoff(new Date("2026-11-05T18:00:00Z"), CUN))).toBe("2026-10-01T05:00:00.000Z");
  });

  it("cambio de año: diciembre se borra el 11 de enero, no el 10", () => {
    expect(iso(photoRetentionCutoff(new Date("2027-01-10T12:00:00Z"), CUN))).toBe("2026-12-01T05:00:00.000Z");
    expect(iso(photoRetentionCutoff(new Date("2027-01-11T05:00:00Z"), CUN))).toBe("2027-01-01T05:00:00.000Z");
  });

  it("año bisiesto: el 29 de febrero se conserva hasta el 10 de marzo", () => {
    const leapDay = "2028-02-29T20:00:00Z";
    expect(isPhotoExpired(leapDay, new Date("2028-03-11T04:59:59Z"), CUN)).toBe(false); // 10 mar 23:59:59
    expect(isPhotoExpired(leapDay, new Date("2028-03-11T05:00:00Z"), CUN)).toBe(true); // 11 mar 00:00
    // Enero de 31 días restados de un marzo con febrero de 29: el corte del 10 de marzo es el 1 de febrero.
    expect(iso(photoRetentionCutoff(new Date("2028-03-10T17:00:00Z"), CUN))).toBe("2028-02-01T05:00:00.000Z");
  });

  it("fin de mes corto y largo: 31 de enero y 30 de abril", () => {
    expect(isPhotoExpired("2027-02-01T04:59:00Z", new Date("2027-02-11T05:00:00Z"), CUN)).toBe(true); // 31 ene 23:59
    expect(isPhotoExpired("2027-02-01T05:00:00Z", new Date("2027-02-11T05:00:00Z"), CUN)).toBe(false); // 1 feb 00:00
    expect(isPhotoExpired("2027-05-01T04:30:00Z", new Date("2027-05-11T05:00:00Z"), CUN)).toBe(true); // 30 abr 23:30
  });

  it("la zona de la sucursal manda: el mismo instante es de otro mes en otra zona", () => {
    const now = new Date("2026-12-11T03:00:00Z"); // 10 dic 22:00 en Cancún; 11 dic 03:00 en UTC
    expect(iso(photoRetentionCutoff(now, CUN))).toBe("2026-11-01T05:00:00.000Z");
    expect(iso(photoRetentionCutoff(now, "UTC"))).toBe("2026-12-01T00:00:00.000Z");
    // 1 dic 04:30Z: en Cancún es 30 de noviembre (vencida el 11 de diciembre); en UTC, diciembre.
    const photo = "2026-12-01T04:30:00Z";
    expect(isPhotoExpired(photo, new Date("2026-12-11T05:00:00Z"), CUN)).toBe(true);
    expect(isPhotoExpired(photo, new Date("2026-12-11T05:00:00Z"), "UTC")).toBe(false);
  });

  it("zona con horario de verano: la medianoche local del día 1 con su desfase de ese día", () => {
    // Nueva York: 1 nov 2026 es EDT (UTC−4) hasta las 2:00; 1 dic es EST (UTC−5).
    expect(iso(photoRetentionCutoff(new Date("2026-11-20T12:00:00Z"), "America/New_York"))).toBe("2026-11-01T04:00:00.000Z");
    expect(iso(photoRetentionCutoff(new Date("2026-12-15T12:00:00Z"), "America/New_York"))).toBe("2026-12-01T05:00:00.000Z");
  });

  it("nunca vence una foto del mes en curso, a ninguna hora del mes", () => {
    for (let day = 1; day <= 30; day++) {
      const now = new Date(Date.UTC(2026, 10, day, 23, 0)); // noviembre
      expect(isPhotoExpired("2026-11-01T05:00:00Z", now, CUN), `día ${day}`).toBe(false);
    }
  });

  it("zona inválida o fecha inválida: lanza (nunca adivina un corte)", () => {
    expect(() => photoRetentionCutoff(new Date("2026-12-11T05:00:00Z"), "Marte/Olympus")).toThrow();
    expect(() => photoRetentionCutoff(new Date("no"), CUN)).toThrow();
    expect(() => isPhotoExpired("no es fecha", new Date("2026-12-11T05:00:00Z"), CUN)).toThrow();
  });
});
