import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

function scan(re: RegExp): string[] {
  const found: string[] = [];
  for (const f of files("src")) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(re)) found.push(`${f}: ${m[0]}`);
  }
  return found;
}

describe("estilo D: escala de esquinas y sin sombras", () => {
  it("no hay rounded-md ni rounded suelto (solo lg, xl, full)", () => {
    // Lista blanca vacía.
    expect(scan(/(?<![\w-])rounded(?:-md|-sm)?(?![\w-])/g)).toEqual([]);
  });

  it("no hay sombras (shadow-*), salvo el contorno interior de selección shadow-[inset_...]", () => {
    expect(scan(/(?<![\w-])shadow-(?!\[inset_)[\w[]*/g)).toEqual([]);
  });
});

describe("estilo D: texto secundario con tokens, no con opacidad", () => {
  // Conservados a propósito: estados atenuados (inactivo/oculto, tachado) y texto deshabilitado.
  // Se admite `opacity-60|70` solo junto a `line-through`, en `disabled:`/`aria-disabled:`, o en
  // elementos aria-disabled / filas inactivas marcadas con `? "" : "opacity-…"`.
  const ALLOWED_LINE = [
    /line-through/,
    /disabled:opacity/,
    /\? "" : "opacity-\d+"/,
    /aria-disabled="true"/,
    /border-dashed/,
  ];
  it("no se usa opacity-70/80 como color de texto secundario", () => {
    const found: string[] = [];
    for (const f of files("src")) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (!/(?<![:\w-])opacity-(?:70|80)\b/.test(line)) return;
        if (ALLOWED_LINE.some((r) => r.test(line))) return;
        found.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });
});
