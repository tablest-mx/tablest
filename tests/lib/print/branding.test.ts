import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pageTitle } from "@/lib/branding/names";
import { logoWidthMm, ticketHeader, ticketLogoUrl } from "@/lib/print/branding";
import { buildTicket, colsFor, type TicketPayload } from "@/lib/print/ticket";
import { line, order, sale } from "./fixtures";

const read = (p: string) => readFileSync(p, "utf8");
const URL = "https://example.test/mono.png";

describe("encabezado del ticket: nombre comercial > encabezado de Impresión > nombre del negocio", () => {
  it("el nombre comercial manda aunque haya un encabezado guardado en Impresión", () => {
    expect(ticketHeader("Taquería Centro", "Mary Kekas", "Mary Kekas")).toBe("Taquería Centro");
    expect(ticketHeader("  Taquería Centro  ", "Otro", "Mary Kekas")).toBe("Taquería Centro");
  });
  it("sin nombre comercial (null, vacío o solo espacios) sale el encabezado definido en Impresión", () => {
    expect(ticketHeader(null, "Otro", "Mary Kekas")).toBe("Otro");
    expect(ticketHeader("", "Otro", "Mary Kekas")).toBe("Otro");
    expect(ticketHeader("   ", "  Hola  ", "Mary Kekas")).toBe("Hola");
  });
  it("sin nombre comercial ni encabezado (vacío o solo espacios) sale el nombre del negocio", () => {
    expect(ticketHeader(null, "", "Mary Kekas")).toBe("Mary Kekas");
    expect(ticketHeader(null, "   ", "  Mary Kekas ")).toBe("Mary Kekas");
  });
  it("el encabezado resuelto es el que sale en la cuenta y el recibo", () => {
    const base = { widthMm: 80 as const, footer: "", label: "Mesa 1", waiter: null };
    const opts = { locale: "es" as const, now: new Date("2026-11-17T18:00:00Z"), timeZone: "UTC" };
    const o = order([line()]);
    const cuenta = buildTicket({ ...base, header: ticketHeader(null, "", "Mary Kekas"), kind: "cuenta", order: o }, opts)!;
    expect(cuenta.some((l) => l.text.includes("Mary Kekas"))).toBe(true);
    const recibo = buildTicket(
      { ...base, header: ticketHeader("Comercial", "Mary Kekas", "Mary Kekas"), kind: "recibo", sale: sale([line()]) },
      opts,
    )!;
    expect(recibo.some((l) => l.text.includes("Comercial"))).toBe(true);
    expect(recibo.some((l) => l.text.includes("Mary Kekas"))).toBe(false);
  });
  it("el cargador y la vista previa de Impresión usan la misma regla con el nombre comercial", () => {
    const load = read("src/lib/print/load.ts");
    expect(load).toMatch(/ticketHeader\(\s*profile\.data\.commercialName/);
    const form = read("src/app/settings/impresion/_components/PrintSettingsForm.tsx");
    expect(form).toContain("ticketHeader(commercialName");
    const page = read("src/app/settings/impresion/page.tsx");
    expect(page).toContain("commercialName");
  });
});

describe("logo en el ticket", () => {
  const base = { widthMm: 80 as const, header: "", footer: "", label: "", waiter: null, logoUrl: URL };
  it("cuenta, recibo y prueba lo piden; la comanda nunca", () => {
    const o = order([line()]);
    const cases: [TicketPayload, string | null][] = [
      [{ ...base, kind: "cuenta", order: o }, URL],
      [{ ...base, kind: "recibo", sale: sale([line()]) }, URL],
      [{ ...base, kind: "prueba" }, URL],
      [{ ...base, kind: "comanda", order: o, round: 1 }, null],
    ];
    for (const [p, expected] of cases) expect(ticketLogoUrl(p), p.kind).toBe(expected);
  });
  it("sin logo, o con una dirección que no es http(s) ni relativa, el ticket sigue igual (solo texto)", () => {
    const o = order([line()]);
    expect(ticketLogoUrl({ ...base, logoUrl: null, kind: "cuenta", order: o })).toBeNull();
    expect(ticketLogoUrl({ ...base, logoUrl: undefined, kind: "cuenta", order: o })).toBeNull();
    expect(ticketLogoUrl({ ...base, logoUrl: "javascript:alert(1)", kind: "cuenta", order: o })).toBeNull();
    expect(ticketLogoUrl({ ...base, logoUrl: "data:text/html,x", kind: "cuenta", order: o })).toBeNull();
  });
  it("el texto del ticket no cambia por llevar logo", () => {
    const o = order([line()]);
    const opts = { locale: "es" as const, now: new Date("2026-11-17T18:00:00Z"), timeZone: "UTC" };
    const a = buildTicket({ ...base, header: "X", kind: "cuenta", order: o }, opts);
    const b = buildTicket({ ...base, header: "X", logoUrl: null, kind: "cuenta", order: o }, opts);
    expect(a).toEqual(b);
  });
  it("tamaño natural (8 puntos por mm) hasta 384 puntos = 48 mm, igual en 58 y 80 mm", () => {
    expect(logoWidthMm(300)).toBe(300 / 8);
    expect(logoWidthMm(384)).toBe(48);
    expect(logoWidthMm(100)).toBe(12.5);
    // Un logo viejo de 576 puntos (antes se generaba al ancho de 80 mm) se limita a 48 mm.
    expect(logoWidthMm(576)).toBe(48);
    expect(logoWidthMm(9999)).toBe(48);
    // 48 mm es la zona imprimible de 58 mm (32 columnas de 1,5 mm): cabe en los dos papeles.
    expect(logoWidthMm(9999)).toBe(colsFor(58) * 1.5);
    expect(logoWidthMm(9999)).toBeLessThan(colsFor(80) * 1.5);
  });
  it("un ancho absurdo (0, negativo, NaN) no rompe: sin ancho propio", () => {
    for (const w of [0, -5, Number.NaN, Infinity]) expect(logoWidthMm(w)).toBeNull();
  });
});

describe("pantallas de ticket: logo sin romper la impresión", () => {
  it("TicketView: pixelado, espera a que cargue y sigue sin él si falla", () => {
    const src = read("src/app/imprimir/_components/TicketView.tsx");
    expect(src).toMatch(/image-rendering:\s*pixelated|imageRendering:\s*"pixelated"/);
    expect(src).toContain("onLoad");
    expect(src).toContain("onError");
    expect(src).toContain("logoWidthMm");
    expect(src).toMatch(/window\.print\(\)/);
  });
  it("TicketClient pasa el logo del ticket (también en la vista previa)", () => {
    const src = read("src/app/imprimir/_components/TicketClient.tsx");
    expect(src).toContain("ticketLogoUrl");
  });
  it("el cargador lee el perfil con la sesión de caja y no pide logo para la comanda", () => {
    const src = read("src/lib/print/load.ts");
    expect(src).toContain("getBusinessProfile");
    expect(src).toContain("ticketHeader");
    expect(src).toMatch(/kind: "comanda"[^\n]*/);
    expect(src).not.toMatch(/kind: "comanda"[^\n]*logoUrl/);
  });
});

describe("título de la pestaña", () => {
  it("con nombre del restaurante, ese; sin él, Table St.", () => {
    expect(pageTitle("Mary Kekas")).toBe("Mary Kekas");
    expect(pageTitle(null)).toBe("Table St.");
    expect(pageTitle("")).toBe("Table St.");
    expect(pageTitle("   ")).toBe("Table St.");
  });
  it("el layout raíz usa generateMetadata con el nombre del negocio y no falla sin sesión", () => {
    const src = read("src/app/layout.tsx");
    expect(src).toContain("generateMetadata");
    expect(src).toContain("resolveTitle");
    const cur = read("src/lib/branding/current.ts");
    expect(cur).toMatch(/try\s*{/);
  });
});

describe("marca del restaurante en pantallas", () => {
  it("tablero, caja y PIN muestran el logo y el nombre del negocio", () => {
    for (const f of ["src/app/dashboard/page.tsx", "src/app/caja/page.tsx", "src/app/caja/unlock/page.tsx"]) {
      expect(read(f), f).toContain("<BusinessMark");
    }
  });
  it("la marca del restaurante no se pinta con color de marca suelto y oculta el logo si no carga", () => {
    const src = read("src/components/BusinessMark.tsx");
    expect(src.startsWith('"use client"')).toBe(true);
    expect(src).toContain("onError");
    expect(src).not.toMatch(/08B1AA/i);
  });
});
