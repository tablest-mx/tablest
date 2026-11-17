import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Segmented } from "@/components/ui/Segmented";
import { btnSquare } from "@/app/caja/_components/ui";

describe("componentes base de UI", () => {
  it("Button md/lg usan min-h-11 / min-h-14 y el primario usa el acento", () => {
    expect(renderToString(h(Button, { variant: "primary", children: "x" }))).toContain("min-h-11");
    const lg = renderToString(h(Button, { variant: "primary", size: "lg", children: "x" }));
    expect(lg).toContain("min-h-14");
    expect(lg).toContain("bg-accent");
  });
  it("Field con error renderiza role=alert con id coherente", () => {
    const html = renderToString(h(Field, { id: "pin", label: "PIN", error: "Incorrecto", children: h("input", { id: "pin", "aria-describedby": "pin-msg" }) }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('id="pin-msg"');
    expect(html).toContain('for="pin"');
  });
  it("Notice danger usa role=alert y las demás role=status", () => {
    expect(renderToString(h(Notice, { tone: "danger", children: "e" }))).toContain('role="alert"');
    expect(renderToString(h(Notice, { tone: "info", children: "i" }))).toContain('role="status"');
  });
  it("Segmented marca aria-checked en la opción activa", () => {
    const html = renderToString(
      h(Segmented<"a" | "b">, { label: "tipo", value: "b", onChange: () => {}, options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }),
    );
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toContain('role="radiogroup"');
  });
  it("Badge renderiza su contenido", () => {
    expect(renderToString(h(Badge, { tone: "warn", children: "Retardo" }))).toContain("Retardo");
  });
  it("btnSquare mide 44 px de ancho y no trae padding horizontal que pelee con w-11", () => {
    const classes = btnSquare.split(/\s+/);
    expect(classes).toContain("w-11");
    expect(classes).toContain("min-h-11");
    expect(classes.filter((c) => /^(px|pl|pr)-/.test(c))).toEqual([]);
  });
  it("ningún componente de ui usa colores sueltos de Tailwind", () => {
    const dir = "src/components/ui";
    const loose = /\b(bg|text|border|ring|outline|fill|stroke)-(red|amber|green|blue|zinc|gray|slate|neutral|emerald|yellow|orange|white)(-\d+)?\b/;
    for (const f of readdirSync(dir)) {
      expect(readFileSync(`${dir}/${f}`, "utf8"), f).not.toMatch(loose);
    }
  });
});
