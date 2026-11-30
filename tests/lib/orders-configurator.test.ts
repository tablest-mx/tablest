import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";
import {
  blockedGroupIds,
  disabledOptionIds,
  fromPriceCents,
  groupSelectionHint,
  modifierGroupNames,
  optionAriaLabel,
  orderTotals,
  presentSelection,
  previewPriceCents,
  selectedOptionRefs,
  sortLineModifiers,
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
  it("con grupos: solo cuenta el grupo obligatorio, no los extras opcionales", () => {
    const product = {
      base_price_cents: 0,
      section_prices: { g1: 5500, g2: 4000, e1: 2500, e2: 1000 },
      groups: [
        { min_select: 1, sections: [{ id: "g1", name: "Negra", sort_order: 0 }, { id: "g2", name: "Verde", sort_order: 1 }] },
        { min_select: 0, sections: [{ id: "e1", name: "Negra", sort_order: 0 }, { id: "e2", name: "Verde", sort_order: 1 }] },
      ],
    };
    expect(fromPriceCents(product)).toBe(4000);
  });
  it("con grupos pero ninguno obligatorio: el mínimo de todas las secciones", () => {
    expect(
      fromPriceCents({
        base_price_cents: 0,
        section_prices: { a: 900, b: 700 },
        groups: [{ min_select: 0, sections: [{ id: "a", name: "A", sort_order: 0 }, { id: "b", name: "B", sort_order: 1 }] }],
      }),
    ).toBe(700);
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

describe("grupo con rango real (between)", () => {
  const g = group("topping", 2, 3, [mod("t1"), mod("t2"), mod("t3"), mod("t4")]);
  it("menos del mínimo es min, dentro del rango es válido, más del máximo es max", () => {
    expect(validateSelection([g], ["t1"]).errors).toEqual({ topping: "min" });
    expect(validateSelection([g], ["t1", "t2"]).ok).toBe(true);
    expect(validateSelection([g], ["t1", "t2", "t3"]).ok).toBe(true);
    expect(validateSelection([g], ["t1", "t2", "t3", "t4"]).errors).toEqual({ topping: "max" });
  });
  it("toggleOption no deja pasar del máximo", () => {
    expect(toggleOption(g, ["t1", "t2", "t3"], "t4")).toEqual(["t1", "t2", "t3"]);
  });
});

describe("presentSelection: el navegador no manda ids que el menú ya quitó", () => {
  const p = { groups: [guisado, extra] };
  it("conserva las opciones vigentes en el orden elegido y suelta las demás", () => {
    expect(presentSelection(p, ["extra-b", "guisado-a", "quitada", "crema-a"])).toEqual(["extra-b", "guisado-a"]);
  });
  it("sin grupos (el producto cambió) no queda nada", () => {
    expect(presentSelection({ groups: [] }, ["guisado-a"])).toEqual([]);
  });
  it("la validación ya ignoraba el id quitado: coherente con lo que se manda", () => {
    const selected = ["guisado-a", "quitada"];
    expect(validateSelection(p.groups, selected).ok).toBe(true);
    expect(presentSelection(p, selected)).toEqual(["guisado-a"]);
  });
});

describe("previewPriceCents", () => {
  const prod = (groups: MenuGroup[], section_prices: Record<string, number>) => ({
    base_price_cents: 4000,
    section_prices,
    groups,
  });
  it("calcula base + opciones por la cantidad", () => {
    const p = prod([group("g", 1, 1, [mod("verde", "s-verde")])], { "s-verde": 1000 });
    expect(previewPriceCents(p, ["verde"], 2)).toBe(10000);
  });
  it("una opción elegida cuya sección ya no tiene precio da null, no lanza", () => {
    const p = prod([group("g", 1, 1, [mod("verde", "s-verde")])], {});
    expect(previewPriceCents(p, ["verde"], 1)).toBeNull();
  });
});

describe("textos de la pantalla de cuenta", () => {
  const placeholders = (v: string) => [...v.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1]).sort();
  const leaves = (o: unknown, p = ""): [string, string][] =>
    o && typeof o === "object"
      ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => leaves(v, `${p}${k}.`))
      : [[p.slice(0, -1), String(o)]];

  it("en caja, caja.account y managerAuth usan los mismos {placeholders} en es y en", () => {
    const esLeaves = new Map([...leaves(es.caja, "caja."), ...leaves(es.managerAuth, "managerAuth.")]);
    const enLeaves = new Map([...leaves(en.caja, "caja."), ...leaves(en.managerAuth, "managerAuth.")]);
    expect([...esLeaves.keys()].sort()).toEqual([...enLeaves.keys()].sort());
    for (const [key, value] of esLeaves) {
      expect(placeholders(enLeaves.get(key) ?? ""), key).toEqual(placeholders(value));
    }
  });

  it("toda llave literal que usan los componentes de la cuenta existe en es y en", () => {
    const dir = path.resolve(__dirname, "../../src/app/caja/cuenta/[id]/_components");
    const files = [
      ...readdirSync(dir)
        .filter((f) => f.endsWith(".tsx"))
        .map((f) => path.join(dir, f)),
      path.resolve(__dirname, "../../src/app/caja/_components/CajaBoard.tsx"),
    ];
    const resolve = (root: unknown, dotted: string): unknown =>
      dotted.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), root);
    let checked = 0;
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/const (\w+) = useTranslations\("([^"]+)"\)/g)) {
        const [, name, ns] = m;
        for (const call of src.matchAll(new RegExp(`\\b${name}\\(\\s*"([^"]+)"`, "g"))) {
          const full = `${ns}.${call[1]}`;
          expect(typeof resolve(es, full), `es ${full} (${path.basename(file)})`).toBe("string");
          expect(typeof resolve(en, full), `en ${full} (${path.basename(file)})`).toBe("string");
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(40);
  });
});

describe("sortLineModifiers", () => {
  // Orden de catálogo "malo": el opcional "extra" quedó antes del obligatorio "guisado".
  const product = { groups: [extra, guisado, crema] };
  const line = (id: string) => ({ modifier_id: id });

  it("pone primero el grupo obligatorio y luego los opcionales en el orden del catálogo", () => {
    const out = sortLineModifiers(
      [line("crema-a"), line("extra-b"), line("guisado-c"), line("extra-a")],
      product,
    );
    expect(out.map((m) => m.modifier_id)).toEqual(["guisado-c", "extra-a", "extra-b", "crema-a"]);
  });

  it("no depende del orden de entrada (las opciones llegan ordenadas por id)", () => {
    const a = sortLineModifiers([line("extra-a"), line("guisado-a")], product);
    const b = sortLineModifiers([line("guisado-a"), line("extra-a")], product);
    expect(a).toEqual(b);
  });

  it("una opción que el menú ya no ofrece va al final, en su orden original", () => {
    const out = sortLineModifiers([line("viejo-2"), line("extra-a"), line("viejo-1"), line("guisado-a")], product);
    expect(out.map((m) => m.modifier_id)).toEqual(["guisado-a", "extra-a", "viejo-2", "viejo-1"]);
  });

  it("sin producto en el menú conserva el orden y no muta la entrada", () => {
    const input = [line("b"), line("a")];
    const out = sortLineModifiers(input, undefined);
    expect(out.map((m) => m.modifier_id)).toEqual(["b", "a"]);
    expect(out).not.toBe(input);
  });
});

describe("optionAriaLabel", () => {
  it("nombre y precio", () => {
    expect(optionAriaLabel("Espinacas", "+$25.00", null)).toBe("Espinacas, +$25.00");
  });
  it("sin precio solo el nombre", () => {
    expect(optionAriaLabel("Crema", null, null)).toBe("Crema");
  });
  it("no disponible reemplaza al precio", () => {
    expect(optionAriaLabel("Crema", "+$8.00", "No disponible")).toBe("Crema, No disponible");
  });
});
