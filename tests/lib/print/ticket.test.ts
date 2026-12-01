import { describe, expect, it } from "vitest";
import { buildTicket, colsFor, type TicketPayload } from "@/lib/print/ticket";
import { line, order } from "./fixtures";

const NOW = new Date("2026-11-17T18:05:00Z");
const opts = { locale: "es" as const, now: NOW, timeZone: "UTC" };
const base = { widthMm: 80 as const, header: "Mary Kekas", footer: "Gracias", label: "Mesa 5", waiter: "Ana" };
const text = (ls: { text: string }[] | null) => (ls ?? []).map((l) => l.text).join("\n");

describe("colsFor", () => {
  it("58 mm son 32 columnas y 80 mm son 48", () => {
    expect(colsFor(58)).toBe(32);
    expect(colsFor(80)).toBe(48);
  });
});

describe("buildTicket", () => {
  const o = order([line({ id: "a", name_snapshot: "Taco", round: 1 }), line({ id: "b", name_snapshot: "Refresco", round: 2 })]);

  it("comanda: solo la ronda pedida y no usa el encabezado del negocio", () => {
    const p: TicketPayload = { ...base, kind: "comanda", order: o, round: 2 };
    const out = text(buildTicket(p, opts));
    expect(out).toContain("Refresco");
    expect(out).not.toContain("Taco");
    expect(out).toContain("Mesa 5");
    expect(out).toContain("Ana");
  });

  it("comanda: una ronda sin líneas activas no imprime (null)", () => {
    expect(buildTicket({ ...base, kind: "comanda", order: o, round: 9 }, opts)).toBeNull();
  });

  it("cuenta: lleva encabezado y pie del negocio y ninguna línea excede las columnas", () => {
    for (const widthMm of [58, 80] as const) {
      const lines = buildTicket({ ...base, widthMm, kind: "cuenta", order: o }, opts) ?? [];
      const out = text(lines);
      expect(out).toContain("Mary Kekas");
      expect(out).toContain("Gracias");
      const cols = colsFor(widthMm);
      for (const l of lines) expect(l.text.length).toBeLessThanOrEqual(l.style === "big" ? Math.floor(cols / 2) : cols);
    }
  });

  it("recibo: trae el folio de la venta", () => {
    const sale = { ...o, folio: 77, tip_cents: 0, closed_at: "2026-11-17T18:00:00Z", payments: [], refunds: [], refunded_cents: 0, refunded_tip_cents: 0 };
    const out = text(buildTicket({ ...base, kind: "recibo", sale }, opts));
    expect(out).toContain("#77");
  });

  it("recibo: pasa los sellos del cliente al armado y sin ellos no cambia", () => {
    const sale = { ...o, folio: 77, tip_cents: 0, closed_at: "2026-11-17T18:00:00Z", payments: [], refunds: [], refunded_cents: 0, refunded_tip_cents: 0 };
    const plain = text(buildTicket({ ...base, kind: "recibo", sale }, opts));
    expect(text(buildTicket({ ...base, kind: "recibo", sale, stamps: { stamps: 7, required: 10 } }, opts))).toContain("Sellos: 7/10");
    expect(text(buildTicket({ ...base, kind: "recibo", sale, stamps: null }, opts))).toBe(plain);
  });
});

describe("buildTicket: comanda reimpresa", () => {
  const o = order([line({ id: "a", name_snapshot: "Taco", round: 1 })]);
  it("pasa la marca de reimpresión al armado", () => {
    expect(text(buildTicket({ ...base, kind: "comanda", order: o, round: 1, reprint: true }, opts))).toContain("REIMPRESA");
    expect(text(buildTicket({ ...base, kind: "comanda", order: o, round: 1, reprint: false }, opts))).not.toContain("REIMPRESA");
  });
});
