import { describe, expect, it } from "vitest";
import { buildTestTicket } from "@/lib/print/test-ticket";
import { buildTicket, colsFor, type TicketPayload } from "@/lib/print/ticket";

const NOW = new Date("2026-11-17T18:05:00Z");
const opts = { locale: "es" as const, now: NOW, timeZone: "UTC" };
const text = (ls: { text: string }[]) => ls.map((l) => l.text).join("\n");
// "big" se imprime al doble de ancho: ocupa dos columnas por carácter.
const visual = (l: { text: string; style?: string }) => [...l.text].length * (l.style === "big" ? 2 : 1);

describe("buildTestTicket", () => {
  for (const widthMm of [58, 80] as const) {
    const cols = colsFor(widthMm);
    it(`${widthMm} mm: ninguna línea pasa de ${cols} columnas, ni con encabezado y pie largos`, () => {
      const cfg = { widthMm, header: "Restaurante con un nombre larguísimo S.A. de C.V.", footer: "x".repeat(120), cols };
      for (const locale of ["es", "en"] as const) {
        for (const l of buildTestTicket(cfg, { ...opts, locale })) {
          expect(visual(l), l.text).toBeLessThanOrEqual(cols);
        }
      }
    });
  }

  it("lleva el encabezado, el pie, el ancho y una regla de columnas exacta", () => {
    const cols = 32;
    const out = buildTestTicket({ widthMm: 58, header: "Mary Kekas", footer: "Gracias", cols }, opts);
    const t = text(out);
    expect(t).toContain("Mary Kekas");
    expect(t).toContain("Gracias");
    expect(t).toContain("58 mm");
    expect(t).toContain("32");
    expect(out.some((l) => /^1234567890/.test(l.text) && [...l.text].length === cols)).toBe(true);
  });

  it("sin encabezado ni pie no deja líneas vacías de más", () => {
    const out = buildTestTicket({ widthMm: 80, header: "", footer: "", cols: 48 }, opts);
    expect(out.every((l) => l.text.trim() !== "" || l.text === "")).toBe(true);
    expect(text(out)).not.toContain("undefined");
  });

  it("en inglés usa los textos en inglés", () => {
    const out = text(buildTestTicket({ widthMm: 80, header: "X", footer: "", cols: 48 }, { ...opts, locale: "en" }));
    expect(out).toContain("TEST TICKET");
    expect(text(buildTestTicket({ widthMm: 80, header: "X", footer: "", cols: 48 }, opts))).toContain("TICKET DE PRUEBA");
  });
});

describe("buildTicket: prueba", () => {
  it("arma el ticket de prueba con el ancho de la configuración", () => {
    const p: TicketPayload = { kind: "prueba", widthMm: 58, header: "Mary Kekas", footer: "Gracias", label: "", waiter: null };
    const out = buildTicket(p, opts);
    expect(out).not.toBeNull();
    expect(text(out ?? [])).toContain("Mary Kekas");
    expect((out ?? []).every((l) => visual(l) <= 32)).toBe(true);
  });
});
