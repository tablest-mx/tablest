import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const LOOSE =
  /\b(?:dark:)?(?:bg|text|border|ring|outline|fill|stroke|divide|placeholder)-(?:red|amber|green|blue|zinc|gray|slate|neutral|emerald|yellow|orange|white|black|foreground|background)(?:-\d+)?(?:\/\d+)?(?![\w-])/g;
// Excepción única: la cortina oscura detrás de los diálogos.
const ALLOWED = new Set(["bg-black/50"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe("estilo D: solo tokens de color", () => {
  it("ningún archivo de src usa colores sueltos de Tailwind", () => {
    const found: string[] = [];
    for (const f of files("src")) {
      const s = readFileSync(f, "utf8");
      for (const m of s.matchAll(LOOSE)) {
        if (!ALLOWED.has(m[0])) found.push(`${f}: ${m[0]}`);
      }
    }
    expect(found).toEqual([]);
  });
});
