import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { APP_NAME } from "@/config/app";

const SRC = path.resolve(__dirname, "../../src");
const ALLOWED = path.join(SRC, "config", "app.ts");
const TEXT_EXT = /\.(ts|tsx|js|jsx|json|css|md|mdx|html)$/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

describe("APP_NAME", () => {
  it("es un string no vacío", () => {
    expect(typeof APP_NAME).toBe("string");
    expect(APP_NAME.length).toBeGreaterThan(0);
  });

  it("el literal 'Table St' solo aparece en src/config/app.ts", () => {
    const offenders = walk(SRC)
      .filter((f) => f !== ALLOWED && TEXT_EXT.test(f))
      .filter((f) => fs.readFileSync(f, "utf8").includes("Table St"));
    expect(offenders).toEqual([]);
  });
});
