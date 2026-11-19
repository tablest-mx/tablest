import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileInput } from "@/components/ui/classes";

// Los botones nativos de "elegir archivo" miden ~20 px: muy chicos para el dedo. Todo
// `<input type="file">` debe usar `fileInput` (botón de 44 px con `file:`) o estar oculto
// (`sr-only` + `tabIndex={-1}`) detrás de un botón propio de 44 px.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx$/.test(f) ? [p] : [];
  });
}

describe("elegir archivo: control de 44 px", () => {
  it("la clase compartida da al botón nativo al menos 44 px de alto", () => {
    expect(fileInput).toMatch(/(^|\s)file:min-h-11(\s|$)/);
    expect(fileInput).toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(fileInput).toMatch(/file:rounded-lg/);
    expect(fileInput).toMatch(/file:border-line/);
  });

  it("todo input de archivo usa `fileInput` o va oculto detrás de un botón", () => {
    const bad: string[] = [];
    for (const f of files("src")) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/type="file"/g)) {
        // La etiqueta completa: del `<input` anterior al `/>` siguiente (los `=>` de los
        // manejadores no la cortan).
        const start = src.lastIndexOf("<input", m.index);
        const end = src.indexOf("/>", m.index);
        const tag = src.slice(start, end + 2);
        const hidden = /className="sr-only"/.test(tag) && /tabIndex=\{-1\}/.test(tag);
        if (!hidden && !/className=\{fileInput\}/.test(tag)) bad.push(`${f}: ${tag.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("las pantallas de foto de producto y de categoría lo usan", () => {
    for (const f of ["src/app/catalog/products/_components/ProductPhoto.tsx", "src/app/catalog/_components/CategoriesManager.tsx"]) {
      expect(readFileSync(f, "utf8"), f).toContain("className={fileInput}");
    }
  });
});
