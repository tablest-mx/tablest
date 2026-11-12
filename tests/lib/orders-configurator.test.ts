import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";
import {
  blockedGroupIds,
  disabledOptionIds,
  fromPriceCents,
  groupSelectionHint,
  modifierGroupNames,
  orderTotals,
  selectedOptionRefs,
  toggleOption,
  validateSelection,
} from "@/lib/orders/configurator";
import type { MenuGroup, MenuProduct } from "@/lib/orders/service";

const mod = (id: string, section_id: string | null = null, price_cents = 0) => ({
  id,
  name: id,
  section_id,
  price_cents,
  sort_order: 0,
});
const group = (
  id: string,
  min_select: number,
  max_select: number,
  modifiers = [mod(`${id}-a`), mod(`${id}-b`), mod(`${id}-c`)],
): MenuGroup => ({ id, name: id, min_select, max_select, sort_order: 0, sections: [], modifiers });

// Guisado: obligatorio, exactamente 1. Extra: opcional, hasta 2. Complementos: opcional, hasta 1.
const guisado = group("guisado", 1, 1);
const extra = group("extra", 0, 2);
const crema = group("crema", 0, 1);
const groups = [guisado, extra, crema];

describe("validateSelection", () => {
  it("marca el guisado obligatorio vacío como min", () => {
    const r = validateSelection(groups, []);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual({ guisado: "min" });
  });

  it("marca más de uno elegido en el guisado como max", () => {
    const r = validateSelection(groups, ["guisado-a", "guisado-b"]);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual({ guisado: "max" });
  });

  it("no marca los grupos opcionales vacíos", () => {
    const r = validateSelection(groups, ["guisado-a"]);
    expect(r).toEqual({ ok: true, errors: {} });
  });

  it("marca un grupo opcional que se pasa de su máximo", () => {
    const r = validateSelection(groups, ["guisado-a", "extra-a", "extra-b", "extra-c"]);
    expect(r.errors).toEqual({ extra: "max" });
  });

  it("ignora ids que no pertenecen a ningún grupo", () => {
    expect(validateSelection(groups, ["guisado-a", "otro"]).ok).toBe(true);
  });

  it("sin grupos todo es válido", () => {
    expect(validateSelection([], [])).toEqual({ ok: true, errors: {} });
  });
});

describe("toggleOption", () => {
  it("en un grupo de máximo 1 elegir otra opción reemplaza a la anterior", () => {
    expect(toggleOption(guisado, ["guisado-a", "crema-a"], "guisado-b")).toEqual(["crema-a", "guisado-b"]);
  });

  it("tocar de nuevo la opción elegida la quita solo si el grupo es opcional", () => {
    expect(toggleOption(crema, ["crema-a"], "crema-a")).toEqual([]);
    expect(toggleOption(guisado, ["guisado-a"], "guisado-a")).toEqual(["guisado-a"]);
  });

  it("en un grupo múltiple agrega y quita, y no pasa del máximo", () => {
    expect(toggleOption(extra, [], "extra-a")).toEqual(["extra-a"]);
    expect(toggleOption(extra, ["extra-a"], "extra-b")).toEqual(["extra-a", "extra-b"]);
    expect(toggleOption(extra, ["extra-a", "extra-b"], "extra-c")).toEqual(["extra-a", "extra-b"]);
    expect(toggleOption(extra, ["extra-a", "extra-b"], "extra-a")).toEqual(["extra-b"]);
  });

  it("un id ajeno al grupo no cambia nada", () => {
    expect(toggleOption(extra, ["extra-a"], "otro")).toEqual(["extra-a"]);
  });
});

describe("groupSelectionHint", () => {
  it("describe obligatorio exacto, rango, opcional y opcional con tope", () => {
    expect(groupSelectionHint(guisado)).toEqual({ key: "exact", values: { count: 1 } });
    expect(groupSelectionHint(group("g", 1, 3))).toEqual({ key: "between", values: { min: 1, max: 3 } });
    expect(groupSelectionHint(crema)).toEqual({ key: "optional", values: {} });
    expect(groupSelectionHint(extra)).toEqual({ key: "optionalUpTo", values: { max: 2 } });
  });

  it("toda llave de pista existe en es y en", () => {
    for (const key of ["exact", "between", "optional", "optionalUpTo"] as const) {
      const hint = (m: typeof es) => (m.caja.account.hint as Record<string, string>)[key];
      expect(hint(es), `es.${key}`).toBeTruthy();
      expect(hint(en as typeof es), `en.${key}`).toBeTruthy();
    }
  });
});

describe("opciones sin precio de sección", () => {
  const product = (g: MenuGroup[], section_prices: Record<string, number>): MenuProduct => ({
    id: "p",
    category_id: "c",
    name: "Quesadilla",
    base_price_cents: 4000,
    image_path: null,
    tax: { kind: "rate", rate_bps: 1600 },
    groups: g,
    section_prices,
  });
  const verde = mod("verde", "s-verde");
  const negra = mod("negra", "s-negra");
  const libre = mod("libre", null, 800);

  it("deshabilita las opciones cuya sección no tiene precio para el producto", () => {
    const p = product([group("guisado", 1, 1, [verde, negra]), group("comp", 0, 1, [libre])], {
      "s-verde": 0,
    });
    expect([...disabledOptionIds(p)]).toEqual(["negra"]);
  });

  it("un grupo obligatorio sin opciones disponibles queda bloqueado", () => {
    const sinOpciones = product([group("guisado", 1, 1, [])], {});
    expect([...blockedGroupIds(sinOpciones)]).toEqual(["guisado"]);
    const todasSinPrecio = product([group("guisado", 1, 1, [negra])], {});
    expect([...blockedGroupIds(todasSinPrecio)]).toEqual(["guisado"]);
    const ok = product([group("guisado", 1, 1, [verde, negra])], { "s-verde": 0 });
    expect([...blockedGroupIds(ok)]).toEqual([]);
  });

  it("un grupo opcional sin opciones no bloquea", () => {
    expect([...blockedGroupIds(product([group("extra", 0, 2, [])], {}))]).toEqual([]);
  });

  it("selectedOptionRefs toma sección y precio fijo del menú, en el orden de los grupos", () => {
    const p = product([group("g1", 1, 1, [verde]), group("g2", 0, 1, [libre])], { "s-verde": 1000 });
    expect(selectedOptionRefs(p, ["libre", "verde", "ajeno"])).toEqual([
      { sectionId: "s-verde", priceCents: 0 },
      { sectionId: null, priceCents: 800 },
    ]);
  });
});

describe("orderTotals", () => {
  const line = (status: "active" | "void", qty: number, total: number, tax: number) => ({
    status,
    qty,
    line_total_cents: total,
    tax_cents: tax,
  });

  it("suma solo las líneas activas", () => {
    expect(
      orderTotals([line("active", 1, 5800, 800), line("void", 3, 9999, 1379), line("active", 2, 7000, 966)]),
    ).toEqual({ totalCents: 12800, taxCents: 1766, subtotalCents: 11034, itemCount: 3 });
  });

  it("sin líneas todo es cero", () => {
    expect(orderTotals([])).toEqual({ totalCents: 0, taxCents: 0, subtotalCents: 0, itemCount: 0 });
  });
});

describe("paridad de la pantalla de cuenta", () => {
  const keys = (o: unknown, p = ""): string[] =>
    o && typeof o === "object"
      ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${p}${k}.`))
      : [p.slice(0, -1)];

  it("caja.account tiene las mismas llaves en es y en", () => {
    expect(keys(es.caja.account).sort()).toEqual(keys(en.caja.account).sort());
  });
});

describe("fromPriceCents", () => {
  it("base 0 con precios por sección: el mínimo de las secciones", () => {
    expect(fromPriceCents({ base_price_cents: 0, section_prices: { a: 3500, b: 2500, c: 4000 } })).toBe(2500);
  });
  it("con precio base propio o sin secciones no hay precio desde", () => {
    expect(fromPriceCents({ base_price_cents: 4500, section_prices: { a: 900 } })).toBeNull();
    expect(fromPriceCents({ base_price_cents: 0, section_prices: {} })).toBeNull();
  });
});

describe("modifierGroupNames", () => {
  const mod = (id: string) => ({ id, name: id, section_id: null, price_cents: 0, sort_order: 0 });
  const group = (id: string, name: string, ids: string[]) => ({
    id,
    name,
    min_select: 0,
    max_select: 1,
    sort_order: 0,
    sections: [],
    modifiers: ids.map(mod),
  });
  it("relaciona cada opción con el nombre de su grupo, en todos los productos", () => {
    const m = modifierGroupNames([
      { groups: [group("g1", "Guisado", ["quesillo", "rajas"]), group("g2", "Extras", ["queso2"])] },
      { groups: [group("g2", "Extras", ["queso2", "crema"])] },
    ]);
    expect(m.get("quesillo")).toBe("Guisado");
    expect(m.get("queso2")).toBe("Extras");
    expect(m.get("crema")).toBe("Extras");
    expect(m.get("desconocida")).toBeUndefined();
  });
});
