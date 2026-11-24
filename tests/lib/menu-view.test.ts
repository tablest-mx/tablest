import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";
import { activeGroupId, isItemActive } from "@/lib/nav/active";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import { NAV_DEFS } from "@/lib/nav/menu";
import { menuSections, optionPriceCents } from "@/lib/orders/menu-view";
import type { Menu, MenuProduct } from "@/lib/orders/service";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const product = (id: string, category_id: string, over: Partial<MenuProduct> = {}): MenuProduct => ({
  id,
  category_id,
  name: id,
  base_price_cents: 5000,
  image_path: null,
  tax: { kind: "rate", rate_bps: 1600 },
  groups: [],
  section_prices: {},
  ...over,
});
const cat = (id: string) => ({ id, name: id, sort_order: 0, image_path: null });

describe("menuSections", () => {
  it("solo categorías con productos, en el orden del menú", () => {
    const menu: Menu = {
      categories: [cat("bebidas"), cat("vacia"), cat("postres")],
      products: [product("flan", "postres"), product("agua", "bebidas"), product("te", "bebidas")],
    };
    const sections = menuSections(menu);
    expect(sections.map((s) => s.category.id)).toEqual(["bebidas", "postres"]);
    expect(sections[0].products.map((p) => p.id)).toEqual(["agua", "te"]);
  });

  it("menú vacío o sin productos: sin secciones", () => {
    expect(menuSections({ categories: [], products: [] })).toEqual([]);
    expect(menuSections({ categories: [cat("a")], products: [] })).toEqual([]);
  });

  it("ignora productos de una categoría que no está en el menú", () => {
    expect(menuSections({ categories: [cat("a")], products: [product("x", "otra")] })).toEqual([]);
  });
});

describe("optionPriceCents", () => {
  const p = product("p", "c", { section_prices: { s1: 700 } });
  it("opción suelta: su precio; con sección: el de la sección; sin precio de sección: null", () => {
    expect(optionPriceCents(p, { section_id: null, price_cents: 1500 })).toBe(1500);
    expect(optionPriceCents(p, { section_id: "s1", price_cents: 0 })).toBe(700);
    expect(optionPriceCents(p, { section_id: "s2", price_cents: 0 })).toBeNull();
  });
});

describe("Menú en la navegación", () => {
  it("está en el grupo Ventas, al final, en /menu", () => {
    const defs = NAV_DEFS.filter((d) => d.group === "ventas").map((d) => d.id);
    expect(defs.at(-1)).toBe("menu");
    expect(NAV_DEFS.find((d) => d.id === "menu")?.href).toBe("/menu");
  });

  it("ruta, grupo activo y miga de pan", () => {
    expect(activeGroupId("/menu")).toBe("ventas");
    expect(isItemActive("/menu", { id: "menu", href: "/menu" })).toBe(true);
    expect(isItemActive("/caja", { id: "menu", href: "/menu" })).toBe(false);
    expect(breadcrumbsFor("/menu")).toEqual([
      { labelKey: "nav.groups.ventas" },
      { labelKey: "nav.items.menu" },
    ]);
  });

  it("tiene texto en es y en", () => {
    for (const m of [es, en]) {
      expect(typeof m.nav.items.menu).toBe("string");
      for (const key of ["title", "intro", "categories", "empty", "emptyCategory", "photoAlt", "from", "details", "close", "noOptions", "readOnly", "failed", "noBusiness"]) {
        expect(typeof (m.menuView as Record<string, unknown>)[key], key).toBe("string");
      }
    }
  });
});

describe("pantalla Menú: solo lectura y segura", () => {
  const page = read("src/app/menu/page.tsx");
  it("exige sesión y que el menú de su puesto incluya Menú; no usa service_role ni acciones", () => {
    expect(page).toContain("loadActiveShell");
    expect(page).toContain('"menu"');
    expect(page).not.toMatch(/service_role|createAdminClient|"use server"/);
  });

  it("los componentes no tienen escritura ni botón de agregar", () => {
    const dir = ["src/app/menu/_components/MenuBrowser.tsx"];
    for (const f of dir) {
      const src = read(f);
      expect(src, f).not.toMatch(/"use server"|\.insert\(|\.update\(|\.delete\(|\.rpc\(|fetch\(/);
      expect(src, f).toContain("ProductTile");
      expect(src, f).toContain("useDialogFocus");
    }
  });

  it("el diseño de la caja no cambia: la caja no importa nada de /menu", () => {
    expect(read("src/app/caja/page.tsx")).not.toContain("app/menu");
  });
});
