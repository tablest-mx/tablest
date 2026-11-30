import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

/** Llaves estáticas `t("...")` de un componente, resueltas contra su espacio de nombres. */
function missingKeys(component: string, tVar: string, ns: string, lang: "es" | "en"): string[] {
  const src = read(component);
  const keys = [...src.matchAll(new RegExp(`\\b${tVar}\\("([A-Za-z0-9_.]+)"`, "g"))].map((m) => m[1]);
  const root = JSON.parse(read(`src/i18n/messages/${lang}.json`)) as Record<string, unknown>;
  const base = ns.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], root);
  return keys.filter((k) => typeof k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], base) !== "string");
}

describe("interruptor de descuento por venta: todos sus textos existen", () => {
  for (const lang of ["es", "en"] as const) {
    it(`ConsumeSwitch no pide llaves que falten en ${lang}`, () => {
      expect(missingKeys("src/app/inventario/existencias/_components/ConsumeSwitch.tsx", "t", "inventario.stock.consume", lang)).toEqual([]);
    });
  }
});
