import { describe, expect, it } from "vitest";
import { formatWhen } from "@/lib/orders/format-when";
import { buildComanda } from "@/lib/print/comanda";
import { line, order } from "./fixtures";

const NOW = new Date("2026-11-17T18:05:00Z");
const base = { label: "Mesa 5", waiter: "Ana" as string | null, now: NOW, locale: "es" as const, timeZone: "UTC" };
const text = (ls: { text: string }[] | null) => (ls ?? []).map((l) => l.text).join("\n");
const mod = (id: string, name: string) => ({
  id,
  item_id: "l1",
  modifier_id: id,
  name_snapshot: name,
  section_name_snapshot: null,
  price_cents: 1000,
});

describe("buildComanda", () => {
  it("incluye solo líneas activas de la ronda pedida", () => {
    const o = order([
      line({ id: "a", name_snapshot: "Taco", round: 1 }),
      line({ id: "b", name_snapshot: "Refresco", round: 2 }),
      line({ id: "c", name_snapshot: "Anulado", round: 1, status: "void" }),
      line({ id: "d", name_snapshot: "SinEnviar", round: null }),
    ]);
    const out = text(buildComanda(o, 1, { ...base, cols: 32 }));
    expect(out).toContain("Taco");
    expect(out).not.toContain("Refresco");
    expect(out).not.toContain("Anulado");
    expect(out).not.toContain("SinEnviar");
  });
  it("ronda sin líneas activas devuelve null", () => {
    const o = order([line({ round: 1, status: "void" }), line({ id: "x", round: 2 })]);
    expect(buildComanda(o, 1, { ...base, cols: 32 })).toBeNull();
    expect(buildComanda(o, 9, { ...base, cols: 32 })).toBeNull();
    expect(buildComanda(order([]), 1, { ...base, cols: 32 })).toBeNull();
  });
  it("muestra mesa, ronda, hora y quién la tomó", () => {
    const out = text(buildComanda(order([line({ round: 3 })]), 3, { ...base, cols: 32 }));
    expect(out).toContain("Mesa 5");
    expect(out).toContain("Ronda 3");
    expect(out).toContain("Ana");
    expect(out).toMatch(/\d{1,2}:\d{2}/);
  });
  it("sin mesero no imprime la línea del mesero", () => {
    const out = text(buildComanda(order([line()]), 1, { ...base, waiter: null, cols: 32 }));
    expect(out).not.toContain("Ana");
    expect(out).not.toContain("null");
  });
  it("cantidad, opciones y nota, sin precios", () => {
    const o = order([
      line({ qty: 2, name_snapshot: "Hamburguesa", note: "sin cebolla", modifiers: [mod("m1", "Queso extra")] }),
    ]);
    const out = text(buildComanda(o, 1, { ...base, cols: 32 }));
    expect(out).toContain("2x Hamburguesa");
    expect(out).toContain("Queso extra");
    expect(out).toContain("sin cebolla");
    expect(out).not.toContain("$");
  });
  it("orden estable: el de la cuenta", () => {
    const o = order([
      line({ id: "1", name_snapshot: "Zeta" }),
      line({ id: "2", name_snapshot: "Alfa" }),
      line({ id: "3", name_snapshot: "Mango" }),
    ]);
    const out = text(buildComanda(o, 1, { ...base, cols: 32 }));
    expect(out.indexOf("Zeta")).toBeLessThan(out.indexOf("Alfa"));
    expect(out.indexOf("Alfa")).toBeLessThan(out.indexOf("Mango"));
    expect(text(buildComanda(o, 1, { ...base, cols: 32 }))).toBe(out);
  });
  it("en inglés usa las etiquetas en inglés", () => {
    const out = text(buildComanda(order([line({ round: 2 })]), 2, { ...base, locale: "en", cols: 32 }));
    expect(out).toContain("Round 2");
  });
  for (const cols of [32, 48]) {
    it(`nombre largo, opciones y nota larga caben en ${cols} columnas`, () => {
      const o = order([
        line({
          qty: 12,
          name_snapshot: "Hamburguesa especial de la casa con doble carne y queso",
          note: "por favor sin cebolla, con la salsa aparte y bien cocida; es para un niño alérgico",
          modifiers: [
            mod("m1", "Papas a la francesa grandes con queso"),
            mod("m2", "Supercalifragilisticoespialidosisimo-extra-largo-sin-espacios"),
          ],
        }),
      ]);
      const out = buildComanda(o, 1, {
        ...base,
        label: "Para llevar 12 · Cliente con nombre larguísimo",
        waiter: "Maria de los Angeles Hernandez",
        cols,
      })!;
      expect(out.length).toBeGreaterThan(5);
      for (const l of out) {
        expect([...l.text].length).toBeLessThanOrEqual(l.style === "big" ? Math.floor(cols / 2) : cols);
      }
      const joined = out.map((l) => l.text).join(" ");
      expect(joined).toContain("Hamburguesa");
      expect(joined).toContain("alérgico");
    });
  }
});

describe("buildComanda: hora de envío y reimpresión", () => {
  const sentAt = "2026-11-17T18:00:00Z";
  const o = order([line({ round: 2, sent_at: sentAt })]);
  it("usa la hora en que se envió la ronda, no la hora actual", () => {
    const out = text(buildComanda(o, 2, { ...base, cols: 32 }));
    expect(out).toContain(formatWhen(sentAt, "es", "UTC"));
    expect(out).not.toContain(formatWhen(NOW.toISOString(), "es", "UTC"));
  });
  it("sin hora de envío (no debería pasar) cae a la hora actual", () => {
    const out = text(buildComanda(order([line({ round: 2, sent_at: null })]), 2, { ...base, cols: 32 }));
    expect(out).toContain(formatWhen(NOW.toISOString(), "es", "UTC"));
  });
  it("marca REIMPRESA solo cuando se pide como reimpresión", () => {
    expect(text(buildComanda(o, 2, { ...base, cols: 32, reprint: true }))).toContain("REIMPRESA");
    expect(text(buildComanda(o, 2, { ...base, cols: 32 }))).not.toContain("REIMPRESA");
    expect(text(buildComanda(o, 2, { ...base, locale: "en", cols: 32, reprint: true }))).toContain("REPRINT");
  });
});

describe("textos limpios en el ticket", () => {
  const BAD = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/u;
  it("quita dirección de texto, ancho cero y controles de producto, opción, nota y mesero", () => {
    const o = order([
      line({
        round: 1,
        name_snapshot: "Taco‮ ⁦al⁩ pastor​\u0007",
        note: "sin‏ cebolla‪\u0000",
        modifiers: [mod("m1", "Queso‎ extra⁧")],
      }),
    ]);
    const lines = buildComanda(o, 1, { ...base, waiter: "A‮na", label: "Mesa​ 5", cols: 32 }) ?? [];
    for (const l of lines) expect(BAD.test(l.text), JSON.stringify(l.text)).toBe(false);
    const out = text(lines);
    expect(out).toContain("Taco al pastor");
    expect(out).toContain("sin cebolla");
    expect(out).toContain("Queso extra");
    expect(out).toContain("Ana");
  });
  it("un salto de línea en la nota se vuelve espacio", () => {
    const out = text(buildComanda(order([line({ round: 1, note: "sin\ncebolla" })]), 1, { ...base, cols: 32 }));
    expect(out).toContain("sin cebolla");
  });
});
