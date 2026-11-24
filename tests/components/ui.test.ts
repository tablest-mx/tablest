import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductTile } from "@/components/ui/ProductTile";
import { TableTile } from "@/components/ui/TableTile";
import { btnSquare } from "@/app/caja/_components/ui";

describe("componentes base de UI", () => {
  it("ProductTile: disabled bloquea; busy usa aria-disabled sin disabled; aviso y foto con alt", () => {
    const blocked = renderToString(h(ProductTile, { name: "Taco", price: "$10", disabled: true, notice: "No disponible" }));
    expect(blocked).toContain('disabled=""');
    expect(blocked).toContain("No disponible");
    const busy = renderToString(h(ProductTile, { name: "Taco", price: "$10", busy: true, photoUrl: "/x.jpg", photoAlt: "Foto de Taco" }));
    expect(busy).toContain('aria-disabled="true"');
    expect(busy).not.toContain('disabled=""');
    expect(busy).toContain('alt="Foto de Taco"');
  });
  it("ProductTile sin foto muestra la inicial oculta a lectores", () => {
    const html = renderToString(h(ProductTile, { name: "taco", price: "$10" }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(">T<");
  });
  it("TableTile: con href es enlace con aria-label; sin href es botón con aria-busy y disabled", () => {
    const link = renderToString(h(TableTile, { name: "Mesa 1", state: "occupied", stateLabel: "Ocupada", total: "$5", href: "/caja/cuenta/1", ariaLabel: "Mesa 1, ocupada" }));
    expect(link).toContain('href="/caja/cuenta/1"');
    expect(link).toContain('aria-label="Mesa 1, ocupada"');
    expect(link).toContain("tnum");
    expect(link).toContain("bg-occupied-bg");
    const btn = renderToString(h(TableTile, { name: "Mesa 2", state: "free", stateLabel: "Libre", disabled: true, busy: true }));
    expect(btn).toContain("<button");
    expect(btn).toContain('aria-busy="true"');
    expect(btn).toContain('disabled=""');
  });
  it("btnSquare mide 44 px de ancho y no trae padding horizontal que pelee con w-11", () => {
    const classes = btnSquare.split(/\s+/);
    expect(classes).toContain("w-11");
    expect(classes).toContain("min-h-11");
    expect(classes.filter((c) => /^(px|pl|pr)-/.test(c))).toEqual([]);
  });
  it("btnSquare no se encoge dentro de un renglón flex (en teléfono quedaba de 24 px)", () => {
    expect(btnSquare.split(/\s+/)).toContain("shrink-0");
  });
  it("ningún componente de ui usa colores sueltos de Tailwind", () => {
    const dir = "src/components/ui";
    const loose = /\b(bg|text|border|ring|outline|fill|stroke)-(red|amber|green|blue|zinc|gray|slate|neutral|emerald|yellow|orange|white)(-\d+)?\b/;
    for (const f of readdirSync(dir)) {
      expect(readFileSync(`${dir}/${f}`, "utf8"), f).not.toMatch(loose);
    }
  });
});
